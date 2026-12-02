'use strict';

function lookupError(code, message, stage) {
  return Object.assign(new Error(message), { code, stage });
}

function parseRiotId(input) {
  if (typeof input === 'string' && input.length <= 128 && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(input)) {
    const parts = input.normalize('NFC').split(/[#＃]/u).map(part => part.trim());
    if (parts.length === 2 && parts.every(Boolean)) {
      return { gameName: parts[0], tagLine: parts[1] };
    }
  }
  throw lookupError('invalid-riot-id', '请输入完整的游戏名#编号，例如「疾风剑客#12345」。', 'input');
}

function sameName(actual, expected) {
  return typeof actual === 'string' && actual.normalize('NFC').toLowerCase() === expected.toLowerCase();
}

async function readPlayer(get, path, stage) {
  try {
    return await get(path);
  } catch (error) {
    if (error instanceof Error) error.stage = stage;
    throw error;
  }
}

async function resolvePlayer(get, riotId) {
  const requested = parseRiotId(riotId);
  const params = new URLSearchParams(requested);
  const lookup = await readPlayer(get, `/lol-summoner/v1/alias/lookup?${params}`, 'alias');
  const puuid = lookup?.puuid;
  if (typeof puuid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(puuid) || /^0[-0]*$/.test(puuid)) {
    throw lookupError('identity-not-visible', '当前客户端没有返回这个完整游戏 ID 对应的角色。', 'alias');
  }
  if (lookup.alias && (!sameName(lookup.alias.gameName, requested.gameName) || !sameName(lookup.alias.tagLine, requested.tagLine))) {
    throw lookupError('identity-mismatch', '客户端返回了不同的游戏名或编号，已停止查询。', 'alias');
  }

  const profile = await readPlayer(get, `/lol-summoner/v2/summoners/puuid/${puuid}`, 'profile');
  if (profile?.privacy === 'PRIVATE') {
    throw lookupError('profile-private', '该角色的生涯资料设为不公开。', 'profile');
  }
  if (!profile?.puuid || !profile.gameName || !profile.tagLine) {
    throw lookupError('identity-not-visible', '已找到这个游戏 ID，当前客户端未返回可核对的角色资料。', 'profile');
  }
  if (profile.puuid !== puuid || !sameName(profile.gameName, requested.gameName) || !sameName(profile.tagLine, requested.tagLine)) {
    throw lookupError('identity-mismatch', '角色资料与输入的游戏 ID 不符，已停止查询。', 'profile');
  }
  if (profile.privacy !== 'PUBLIC') {
    throw lookupError('privacy-unknown', '客户端未确认该角色的资料公开状态。', 'profile');
  }
  const id = profile.summonerId;
  const validId = (Number.isSafeInteger(id) && id > 0) || (typeof id === 'string' && /^[1-9]\d*$/.test(id));
  return {
    gameName: profile.gameName,
    tagLine: profile.tagLine,
    puuid,
    summonerId: validId ? id : null,
    // Neither LCU response identifies this player's home platform.
    region: null,
  };
}

module.exports = { parseRiotId, resolvePlayer };
