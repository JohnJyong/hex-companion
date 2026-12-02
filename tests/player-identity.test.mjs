import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRiotId, resolvePlayer } from '../desktop/player-identity.cjs';

const alias = { gameName: '河道 & 剑客', tagLine: 'CN007' };
const puuid = '64b71af1-e1a9-449c-92fd-745a502e5917';
const lookup = { alias, puuid };
const profile = { ...alias, puuid, summonerId: 47291, privacy: 'PUBLIC' };

function client(...responses) {
  const paths = [];
  const get = async path => {
    paths.push(path);
    assert.ok(responses.length, 'unexpected client request');
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { paths, get };
}

test('looks up both parts of the input, verifies the returned role and never infers a region from the tag', async () => {
  const { get, paths } = client(lookup, profile);
  const result = await resolvePlayer(get, '  河道 & 剑客 ＃ cn007  ');
  const lookupUrl = new URL(paths[0], 'https://localhost');
  assert.equal(lookupUrl.pathname, '/lol-summoner/v1/alias/lookup');
  assert.deepEqual(Object.fromEntries(lookupUrl.searchParams), { gameName: alias.gameName, tagLine: 'cn007' });
  assert.deepEqual(paths.slice(1), [`/lol-summoner/v2/summoners/puuid/${puuid}`]);
  assert.deepEqual(result, { ...alias, puuid, summonerId: 47291, region: null });
});

test('only a complete, single Riot ID may initiate a local client request', async () => {
  const { get, paths } = client();
  for (const input of [null, 7, '游戏名', '游戏名＃ ', ' #123', '#', '名字#11＃22', '名字\n#123', '名字#12\u00003', 'x'.repeat(129)]) {
    await assert.rejects(resolvePlayer(get, input), { code: 'invalid-riot-id', stage: 'input' });
  }
  assert.deepEqual(paths, []);
  assert.deepEqual(parseRiotId('Cafe\u0301#001'), { gameName: 'Café', tagLine: '001' });
});

test('incomplete or conflicting alias results do not start a profile request', async () => {
  for (const malformed of [{}, null, { puuid: '00000000-0000-0000-0000-000000000000' }, { puuid: '../another/path' }]) {
    const { get, paths } = client(malformed);
    await assert.rejects(resolvePlayer(get, '河道 & 剑客#CN007'), { code: 'identity-not-visible', stage: 'alias' });
    assert.equal(paths.length, 1);
  }
  const { get, paths } = client({ ...lookup, alias: { ...alias, tagLine: 'OTHER' } });
  await assert.rejects(resolvePlayer(get, '河道 & 剑客#CN007'), { code: 'identity-mismatch', stage: 'alias' });
  assert.equal(paths.length, 1);
});

test('private, unknown, stale or incomplete profiles never resolve into queryable players', async () => {
  for (const [changes, code] of [
    [{ privacy: 'PRIVATE' }, 'profile-private'],
    [{ privacy: undefined }, 'privacy-unknown'],
    [{ puuid: 'different-player' }, 'identity-mismatch'],
    [{ gameName: '河道&剑客' }, 'identity-mismatch'],
    [{ tagLine: '001' }, 'identity-mismatch'],
    [{ tagLine: '' }, 'identity-not-visible'],
  ]) {
    const { get } = client(lookup, { ...profile, ...changes });
    await assert.rejects(resolvePlayer(get, '河道 & 剑客#CN007'), { code, stage: 'profile' });
  }
});

test('reports which client request was rejected without consuming a substitute identity', async () => {
  for (const [statusCode, stage] of [[403, 'alias'], [404, 'profile'], [429, 'profile']]) {
    const error = Object.assign(new Error('client request failed'), { statusCode });
    const { get, paths } = stage === 'alias' ? client(error) : client(lookup, error);
    await assert.rejects(resolvePlayer(get, '河道 & 剑客#CN007'), { statusCode, stage });
    assert.equal(paths.length, stage === 'alias' ? 1 : 2);
  }
});
