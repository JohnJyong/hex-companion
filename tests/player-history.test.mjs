import assert from 'node:assert/strict';
import test from 'node:test';
import { readPlayerHistory } from '../desktop/player-history.cjs';

const target = 'target-puuid';
const base = '/lol-match-history/v1/products/lol/' + target + '/matches';
const details = '/lol-match-history/v1/games/';
const choice = (a, b = 0, c = 0, d = 0) => ({
  playerAugment1: a, playerAugment2: b, playerAugment3: c, playerAugment4: d,
});
function game(id, extra = {}) {
  return { gameId: id, platformId: 'HN1', queueId: 2400, gameCreation: id * 1000, gameDuration: 602, ...extra };
}
function withPlayers(augments = {}, puuid = target) {
  return {
    participantIdentities: [{ participantId: 2, player: { puuid } }, { participantId: 1, player: { puuid: 'stranger' } }],
    participants: [
      { participantId: 1, championId: 22, stats: { win: false, kills: 22, deaths: 20, assists: 17, ...choice(999) } },
      { participantId: 2, championId: 157, stats: { win: true, kills: 5, deaths: 0, assists: 7, ...augments } },
    ],
  };
}
function respond(list, detail = {}) {
  const paths = [];
  const get = async path => {
    paths.push(path);
    if (path === base + '?begIndex=0&endIndex=19') return { games: { games: list } };
    if (path.startsWith(details) && Object.hasOwn(detail, path.slice(details.length))) return detail[path.slice(details.length)];
    throw Object.assign(new Error('missing detail'), { status: 404 });
  };
  return { get, paths };
}

test('reads queue 2400 and joins identities to the requested participant across reordered arrays', async () => {
  const mock = respond([game(4, { queueId: 450 }), game(3), game(2, withPlayers(choice(83, 0, 99)))],
    { 3: game(3, withPlayers(choice(71, 82))) });
  const out = await readPlayerHistory(mock.get, target);
  assert.deepEqual(mock.paths, [base + '?begIndex=0&endIndex=19', details + '3']);
  assert.equal(out.scanned, 3);
  assert.equal(out.incomplete, false);
  assert.deepEqual(out.matches[0], { gameId: '3', platformId: 'HN1', startedAt: 3000, duration: 602, championId: 157,
    win: true, kills: 5, deaths: 0, assists: 7, augments: [71, 82], augmentsPartial: false });
  assert.deepEqual(out.matches[1].augments, [83, 99]);
});

test('absent choices, partial choices, explicit empty slots and extra slots stay distinct', async () => {
  const mock = respond([game(5), game(4), game(3), game(2)], {
    2: game(2, withPlayers({ ...choice(0), playerAugment5: 200 })),
    3: game(3, withPlayers({ playerAugment1: 51 })),
    4: game(4, withPlayers()), 5: game(5, withPlayers(choice(0))),
  });
  const out = await readPlayerHistory(mock.get, target);
  assert.deepEqual(out.matches.map(({augments, augmentsPartial}) => [augments, augmentsPartial]),
    [[[], false], [null, true], [[51], true], [[200], false]]);
});

test('inaccessible detail retains positively identified list stats and flags its absence', async () => {
  const mock = respond([game(8, withPlayers())]);
  const out = await readPlayerHistory(mock.get, target);
  assert.equal(out.matches[0].championId, 157);
  assert.equal(out.matches[0].augments, null);
  assert.equal(out.incomplete, true);
  assert.equal(out.detailFailures, 1);
});

test('complements missing slots from the verified summary while taking detail corrections', async () => {
  const mock = respond([game(8, withPlayers({ playerAugment1: 44, playerAugment2: 70 }))], {
    8: game(8, withPlayers({ playerAugment2: 55, playerAugment3: 66, playerAugment4: 0 })),
  });
  const out = await readPlayerHistory(mock.get, target);
  assert.deepEqual(out.matches[0].augments, [44, 55, 66]);
  assert.equal(out.matches[0].augmentsPartial, false);
});

test('rejects mismatched game, queue, realm, ambiguous or contradictory identity and never guesses the first player', async () => {
  const conflict = withPlayers(choice(99));
  conflict.participants[1].puuid = 'someone-else';
  const ambiguous = withPlayers(choice(1));
  ambiguous.participantIdentities[1].player.puuid = target;
  const input = [11, 12, 13, 14, 15, 16, 17].map(id => game(id));
  const mock = respond(input, {
    11: game(11, withPlayers(choice(1), 'someone-else')),
    12: game(12, { ...withPlayers(choice(1)), queueId: 450 }),
    13: game(13, { ...withPlayers(choice(1)), platformId: 'WT1' }),
    14: game(924, withPlayers(choice(1))),
    15: game(15, conflict),
    16: game(16, ambiguous),
    17: game(17, { participants: [{ championId: 1, stats: { kills: 4 } }] }),
  });
  const out = await readPlayerHistory(mock.get, target);
  assert.deepEqual(out.matches, []);
  assert.equal(out.detailFailures, 7);
  assert.equal(out.incomplete, true);
});

test('reads subsequent pages, de-duplicates matches and caps the newest selections at ten', async () => {
  let calls = 0;
  const get = async path => {
    calls++;
    if (path === base + '?begIndex=0&endIndex=19') return { games: { games:
      Array.from({length:20}, (_, i) => game(100 - i, {queueId: i < 19 ? 450 : 2400, ...withPlayers(choice(71))})) } };
    assert.equal(path, base + '?begIndex=20&endIndex=39');
    return { games: { games: Array.from({length:20}, (_,i) => game(81 - i, withPlayers(choice(71)))) } };
  };
  const out = await readPlayerHistory(get, target);
  assert.equal(calls, 2);
  assert.equal(out.scanned, 29);
  assert.deepEqual(out.matches.map(m => m.gameId), Array.from({length:10}, (_,i)=>String(81-i)));
});

test('caps all-mode scanning and short-circuits when the client ignores pagination', async () => {
  let calls = 0;
  const noMayhem = offset => Array.from({length:20}, (_, i) => game(1000-offset-i, {queueId:450}));
  const out = await readPlayerHistory(async () => ({games:{games:noMayhem(20 * calls++)}}), target);
  assert.equal(out.scanned, 100);
  assert.equal(calls, 5);
  let repeats = 0;
  const stalled = await readPlayerHistory(async () => { repeats++; return {games:{games:noMayhem(0)}}; }, target);
  assert.equal(repeats, 2);
  assert.equal(stalled.scanned, 20);
  assert.equal(stalled.incomplete, true);
});

for (const inclusive of [true, false]) {
  test('covers the first 100 rows without gaps with an ' + (inclusive ? 'inclusive' : 'exclusive') + ' end index', async () => {
    const mayhem = [18, 19, 20, 37, 38, 39, 98, 99, 100];
    const rows = Array.from({length: 105}, (_, i) => game(1000 - i, {
      queueId: mayhem.includes(i) ? 2400 : 450, ...withPlayers(choice(71)),
    }));
    const offsets = [];
    const out = await readPlayerHistory(async path => {
      const params = new URLSearchParams(path.split('?')[1]);
      const start = Number(params.get('begIndex'));
      const end = Number(params.get('endIndex'));
      offsets.push(start);
      return { games: { games: rows.slice(start, end + Number(inclusive)) } };
    }, target);
    assert.deepEqual(offsets, inclusive ? [0, 20, 40, 60, 80] : [0, 19, 38, 57, 76, 95]);
    assert.deepEqual(out.matches.map(match => match.gameId), mayhem.filter(i => i < 100).map(i => String(1000 - i)));
    assert.equal(out.scanned, 100);
    assert.equal(out.incomplete, false);
  });
}

test('counts only distinct valid game identities even within one page', async () => {
  const {get} = respond([game(8), game(8), game(null), game(8, {platformId: 'WT1', queueId:450})], {
    8: game(8, withPlayers(choice(123))),
  });
  const out = await readPlayerHistory(get, target);
  assert.equal(out.scanned, 2);
  assert.equal(out.matches.length, 1);
  assert.equal(out.incomplete, true);
});

test('invalid identity, unusable lists and access denials have explicit errors', async () => {
  await assert.rejects(readPlayerHistory(() => assert.fail('unsafe path'), '../bad'), {code:'HISTORY_FORMAT'});
  await assert.rejects(readPlayerHistory(async () => ({}), target), {code:'HISTORY_FORMAT'});
  await assert.rejects(readPlayerHistory(async () => { throw Object.assign(new Error('access'), {status:403}); }, target), {status:403});
});

test('checks detail for all-zero placeholders and displays the real selected augments', async () => {
  const { get, paths } = respond([game(8, withPlayers(choice(0)))], {
    8: game(8, withPlayers(choice(14, 27))),
  });
  const out = await readPlayerHistory(get, target);
  assert.deepEqual(paths, [base + '?begIndex=0&endIndex=19', details + '8']);
  assert.deepEqual(out.matches[0].augments, [14, 27]);
  assert.equal(out.historyDetailStatus, null);
});

for (const error of [{statusCode:403}, {status:429}, {code:'ABORT_ERR'}]) {
  test('keeps verified summaries and stops all further requests after detail ' + JSON.stringify(error), async () => {
    const paths = [];
    const out = await readPlayerHistory(async path => {
      paths.push(path);
      if (path.startsWith(base)) return { games: { games: [
        game(5, withPlayers({})), game(4, withPlayers(choice(0))), game(3), game(2, withPlayers(choice(102))),
      ] } };
      throw Object.assign(new Error('unavailable'), error);
    }, target);
    assert.deepEqual(paths, [base + '?begIndex=0&endIndex=19', details + '5']);
    assert.deepEqual(out.matches.map(m => [m.gameId, m.augments]), [['5', null], ['4', []], ['2', [102]]]);
    assert.equal(out.detailFailures, 1);
    assert.equal(out.incomplete, true);
    assert.equal(out.historyDetailStatus, error.statusCode ?? error.status ?? null);
    assert.equal(out.historyPageStatus, null);
    assert.equal(out.timedOut, error.code === 'ABORT_ERR');
  });
}

test('keeps verified earlier summaries after a page denial and requests no details', async () => {
  const paths = [];
  const out = await readPlayerHistory(async path => {
    paths.push(path);
    if (paths.length === 1) return {games:{games:[
      game(30, withPlayers()), game(29), ...Array.from({length:18}, (_, i) => game(28-i, {queueId:450})),
    ]}};
    throw Object.assign(new Error('private'), {statusCode:403});
  }, target);
  assert.deepEqual(paths, [base + '?begIndex=0&endIndex=19', base + '?begIndex=20&endIndex=39']);
  assert.deepEqual(out.matches.map(m => m.gameId), ['30']);
  assert.equal(out.historyPageStatus, 403);
  assert.equal(out.historyDetailStatus, null);
  assert.equal(out.detailFailures, 0);
  assert.equal(out.incomplete, true);
});
