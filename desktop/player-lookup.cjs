const {parseRiotId, resolvePlayer} = require('./player-identity.cjs');
const {readPlayerHistory} = require('./player-history.cjs');

const stages = {input:'输入', connection:'本机客户端连接', alias:'游戏名与编号', profile:'角色资料', history:'近期战绩'};
const knownErrors = {
  'client-not-found':'未找到客户端连接文件。请先登录国服客户端并进入大厅，再点「手动选择客户端目录」选择英雄联盟安装目录或其中的 LeagueClient 文件夹。如果客户端没有生成 lockfile，此测试版无法连接。',
  'empty-session':'已找到客户端，但它提供的连接文件为空。若已进入大厅且选对了目录，这个客户端版本暂时无法通过此方式连接，尚未开始查人。',
  'HISTORY_FORMAT':'客户端返回的战绩列表格式暂时无法识别。',
  'invalid-session':'客户端连接文件尚未就绪。请确认已进入游戏大厅并选中了当前运行的客户端目录。',
  'unreadable-session':'无法读取客户端连接文件。请检查所选目录及当前 Windows 用户的读取权限。',
  'ECONNREFUSED':'本机客户端未接受连接。请确认客户端仍在运行，重新进入大厅后重试。',
  'ETIMEDOUT':'客户端响应超时，请稍后重新查询。',
  'ABORT_ERR':'本次查询已超时，请稍后重新查询。',
  'invalid-response':'客户端返回的内容无法解析，此版本可能已更改数据格式。',
  'response-too-large':'客户端返回的战绩超出单次读取上限。',
};

function reportError(error, stage, diagnostics, player) {
  stage = Object.hasOwn(stages, error?.stage) ? error.stage : stage;
  const http = error?.statusCode ?? error?.status;
  let message = knownErrors[error?.code];
  if (['invalid-riot-id','identity-not-visible','identity-mismatch','profile-private','privacy-unknown'].includes(error?.code))
    message = error.message;
  else if (http === 401) message = '客户端会话未获授权。请确认已登录，并选择正在运行的客户端目录后重试。';
  else if (http === 403) message = '当前客户端未开放这项查询，无法读取该玩家的相应资料。';
  else if (http === 404) message = stage === 'alias' ? '当前客户端未找到这个完整 ID，或当前版本未提供角色查询。请核对编号。'
    : stage === 'profile' ? '已找到游戏 ID，但当前客户端没有返回可核实的角色资料。'
    : '已确认角色，但当前客户端未提供可读取的战绩列表。';
  else if (http === 429) message = '客户端暂时限制查询频率，请稍后重试。';
  else if (String(error?.code).match(/CERT|VERIFY|SELF_SIGNED/)) message = '无法验证本机客户端的 TLS 证书，请核对所选安装目录和客户端版本。';
  // Diagnostics are deliberately assembled from fixed labels. Errors can include local IDs or paths.
  let reason = '未完成';
  if (Number.isInteger(http)) reason = 'HTTP ' + http;
  else if (message) reason = error.code;
  return {status:'failed', player, message:message || '客户端未能完成查询。可展开查询诊断查看停止的位置。',
    diagnostics:[...diagnostics, stages[stage] + ' · ' + reason]};
}

function createPlayerLookup(connect) {
  let busy = false;
  return async function lookup(request) {
    if (busy) return {status:'busy',message:'已有查询正在进行，请等待本次结果。'};
    busy = true;
    let stage = 'input', player;
    const diagnostics = [];
    try {
      const id = request?.riotId;
      parseRiotId(id);
      stage = 'connection';
      const get = await connect();
      stage = 'alias';
      const identity = await resolvePlayer(get, id);
      player = {gameName:identity.gameName, tagLine:identity.tagLine, region:identity.region};
      diagnostics.push('角色资料 · 已按完整 ID 核对公开角色');
      stage = 'history';
      const result = await readPlayerHistory(get, identity.puuid);
      const {matches, scanned, incomplete, detailFailures} = result;
      const withPicks = matches.filter(game => game.augments?.length).length;
      diagnostics.push('近期战绩 · 已查看 ' + scanned + ' 条，确认海斗 ' + matches.length + ' 场',
        '海克斯 · 有选择记录 ' + withPicks + ' 场');
      if (result.historyPageStatus) diagnostics.push('后续战绩页 · HTTP ' + result.historyPageStatus);
      if (result.historyDetailStatus) diagnostics.push('对局详情 · HTTP ' + result.historyDetailStatus);
      if (detailFailures) diagnostics.push('无法核实的详情 · ' + detailFailures + ' 场');
      if (result.timedOut) diagnostics.push('读取时限 · 已停止请求并保留本次结果');
      if (incomplete) diagnostics.push('覆盖范围 · 部分记录未能核实');
      const partial = incomplete || matches.some(game => game.augmentsPartial);
      const status = partial ? 'partial' : matches.length ? 'ok' : 'no_matches';
      let message = matches.length
        ? '已找到 ' + matches.length + ' 场海克斯大乱斗，其中 ' + withPicks + ' 场返回了该玩家所选的海克斯。'
        : '在客户端返回的 ' + scanned + ' 条近期记录中，未找到可核实的海克斯大乱斗。';
      if ([401,403].includes(result.historyDetailStatus)) message += ' 客户端限制读取对局详情，已保留能从战绩摘要核实的记录。';
      else if (incomplete) message += ' 部分记录未能读取，实际场数可能更多。';
      return {status, player, matches, message, diagnostics};
    } catch (error) {
      return reportError(error,stage,diagnostics,player);
    } finally { busy = false; }
  };
}

module.exports = {createPlayerLookup};
