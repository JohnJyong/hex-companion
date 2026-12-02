const MAYHEM_QUEUE = 2400;
const PAGE_SIZE = 20;
const SCAN_LIMIT = 100;
const MATCH_LIMIT = 10;

function integer(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function gameId(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  return /^[1-9]\d{0,19}$/.test(String(value)) ? String(value) : null;
}

function platform(value) {
  return typeof value === 'string' && value.trim() ? value.trim().toUpperCase() : null;
}

function findParticipant(game, puuid) {
  const participants = Array.isArray(game.participants) ? game.participants : [];
  const identities = Array.isArray(game.participantIdentities) ? game.participantIdentities : [];
  const matches = participants.filter(player => {
    if (!player) return false;
    const id = integer(player.participantId);
    const mapped = id === null ? [] : identities
      .filter(identity => integer(identity?.participantId) === id)
      .map(identity => identity.player?.puuid);
    const known = [player.puuid, ...mapped].filter(value => typeof value === 'string' && value.length);
    return known.length > 0 && known.every(value => value === puuid);
  });
  return matches.length === 1 ? matches[0] : null;
}

function choices(stats, fallback) {
  // The first four slots are standard. Certain clients additionally expose slots 5 and 6.
  const ids = [];
  let known = 0;
  let slots = 4;
  for (let slot = 1; slot <= 6; slot++) {
    const key = 'playerAugment' + slot;
    if (slot > 4 && !Object.hasOwn(stats, key) && !Object.hasOwn(fallback, key)) continue;
    if (slot > 4) slots++;
    const id = integer(stats[key]) ?? integer(fallback[key]);
    if (id === null) continue;
    known++;
    if (id > 0) ids.push(id);
  }
  return { augments: ids.length > 0 || known === slots ? ids : null, augmentsPartial: known < slots };
}

function playerStats(participant, summary) {
  const stats = participant.stats ?? participant;
  const fallback = summary?.stats ?? summary ?? {};
  const win = typeof stats.win === 'boolean' ? stats.win : fallback.win;
  return {
    championId: integer(participant.championId) || integer(summary?.championId) || null,
    win: typeof win === 'boolean' ? win : null,
    kills: integer(stats.kills) ?? integer(fallback.kills),
    deaths: integer(stats.deaths) ?? integer(fallback.deaths),
    assists: integer(stats.assists) ?? integer(fallback.assists),
    ...choices(stats, fallback),
  };
}

function listedGames(body) {
  const games = body?.games?.games ?? body?.games;
  if (!Array.isArray(games)) {
    throw Object.assign(new Error('客户端返回了无法识别的战绩列表'), { code: 'HISTORY_FORMAT' });
  }
  return games;
}

function shouldStop(error, status) {
  return [401, 403, 429].includes(status) || error?.code === 'ABORT_ERR';
}

async function readPlayerHistory(get, puuid, { platformId } = {}) {
  if (typeof puuid !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(puuid)) {
    throw Object.assign(new Error('客户端返回的玩家标识无效'), { code: 'HISTORY_FORMAT' });
  }
  const realm = platform(platformId);
  const selected = [];
  const seen = new Set();
  let offset = 0;
  let incomplete = false;
  let detailFailures = 0;
  let stopDetails = false;
  let historyPageStatus = null;
  let historyDetailStatus = null;
  let timedOut = false;

  while (offset < SCAN_LIMIT && selected.length < MATCH_LIMIT) {
    // LCU normally includes endIndex. An exclusive-end client may return one fewer row.
    const end = Math.min(offset + PAGE_SIZE - 1, SCAN_LIMIT);
    const possiblyFull = end - offset;
    const path = '/lol-match-history/v1/products/lol/' + puuid + '/matches?begIndex=' + offset + '&endIndex=' + end;
    let rows;
    try {
      rows = listedGames(await get(path));
    } catch (error) {
      if (!offset) throw error;
      historyPageStatus = integer(error?.statusCode ?? error?.status);
      timedOut = error?.code === 'ABORT_ERR';
      stopDetails = shouldStop(error, historyPageStatus);
      incomplete = true;
      break;
    }
    if (!rows.length) break;
    const previousCount = seen.size;
    for (const row of rows) {
      if (offset >= SCAN_LIMIT || selected.length >= MATCH_LIMIT) break;
      offset++;
      const id = gameId(row?.gameId);
      if (!id) { incomplete = true; continue; }
      const rowRealm = platform(row.platformId);
      const key = (rowRealm || '') + '/' + id;
      if (seen.has(key)) continue;
      seen.add(key);
      if (integer(row.queueId) !== MAYHEM_QUEUE || (realm && rowRealm && rowRealm !== realm)) continue;
      selected.push(row);
    }
    if (seen.size === previousCount) { incomplete = true; break; }
    if (rows.length < possiblyFull) break;
  }

  async function resolveMatch(row) {
    const id = gameId(row.gameId);
    const summaryPlayer = findParticipant(row, puuid);
    const summary = summaryPlayer && playerStats(summaryPlayer);
    let detail;
    let stats = summary;
    const needsDetail = !summary?.augments?.length || summary.augmentsPartial || Object.values(summary).includes(null);
    if (!stopDetails && needsDetail) {
      try {
        const game = await get('/lol-match-history/v1/games/' + id);
        const expectedRealm = platform(row.platformId) || realm;
        const detailRealm = platform(game?.platformId);
        const correctGame = gameId(game?.gameId) === id && integer(game.queueId) === MAYHEM_QUEUE &&
          !(expectedRealm && detailRealm && expectedRealm !== detailRealm);
        const player = correctGame && findParticipant(game, puuid);
        if (player) {
          detail = game;
          stats = playerStats(player, summaryPlayer);
        } else {
          detailFailures++;
        }
      } catch (error) {
        const status = integer(error?.statusCode ?? error?.status);
        if (status !== null) historyDetailStatus = status;
        timedOut = error?.code === 'ABORT_ERR';
        stopDetails = shouldStop(error, status);
        detailFailures++;
      }
    }
    if (!stats) return null;
    return {
      gameId: id, platformId: platform(row.platformId) || platform(detail?.platformId),
      startedAt: integer(row.gameCreation) ?? integer(detail?.gameCreation),
      duration: integer(row.gameDuration) ?? integer(detail?.gameDuration),
      ...stats,
    };
  }

  const matches = [];
  // After denial, rate-limiting or query timeout, retain verified summaries without further requests.
  for (const row of selected) {
    const match = await resolveMatch(row);
    if (match) matches.push(match);
  }
  matches.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  return { matches, scanned: seen.size, incomplete: incomplete || detailFailures > 0, detailFailures,
    historyPageStatus, historyDetailStatus, timedOut };
}

module.exports = { readPlayerHistory };
