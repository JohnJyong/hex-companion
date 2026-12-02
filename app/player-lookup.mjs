const normalizeRiotId = value => value.trim().replace(/＃/g, '#').split('#').map(part => part.trim()).join('#');
const localDate = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function matchTime(match) {
  const date = new Date(match.startedAt);
  const started = Number.isFinite(match.startedAt) && match.startedAt > 0 && Number.isFinite(date.getTime())
    ? localDate.format(date) : '时间未返回';
  if (!Number.isFinite(match.duration) || match.duration <= 0) return started;
  const seconds = Math.floor(match.duration);
  return `${started} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function createPlayerLookup({ desktop, getCatalog, esc, icon, img, toast }) {
  let riotId = '';
  let result = null, lastTarget = '', busy = false, choosing = false;

  function matchRow(match) {
    const catalog = getCatalog();
    const champion = catalog.champions.find(entry => entry.gameId === match.championId);
    const championName = champion?.name || (match.championId ? `英雄 #${match.championId}` : '英雄未返回');
    const outcome = match.win === true ? ['win', '胜利'] : match.win === false ? ['loss', '失败'] : ['', '胜负未知'];
    const kda = [match.kills, match.deaths, match.assists].map(value => Number.isInteger(value) ? value : '—').join(' / ');
    const augments = match.augments?.map(id => {
      const augment = catalog.augments.find(entry => entry.gameId === id);
      return `<span class="lookup-augment">${augment?.icon ? img(augment.icon, '') : ''}${esc(augment?.name || `海克斯 #${id}`)}</span>`;
    }).join('');
    return `<li class="lookup-match">
      <div class="lookup-hero">${champion?.icon ? img(champion.icon, '', 'lookup-portrait') : ''}
        <div><div class="lookup-summary"><strong>${esc(championName)}</strong><span class="lookup-outcome ${outcome[0]}">${outcome[1]}</span></div>
          <span class="lookup-subtle">${esc(matchTime(match))}</span>${match.platformId ? `<span class="lookup-platform">对局平台 ${esc(match.platformId)}</span>` : ''}</div></div>
      <div class="lookup-kda"><span class="lookup-subtle">击杀 / 死亡 / 助攻</span><strong>${kda}</strong></div>
      <div class="lookup-picks"><span class="lookup-subtle">所选海克斯${augments && match.augmentsPartial ? ' · 仅返回部分栏位' : ''}</span><div class="lookup-chips">${augments || `<span class="lookup-unavailable">${Array.isArray(match.augments) ? '客户端返回的海克斯栏位均为空' : '此局海克斯数据不足，无法确认选择'}</span>`}</div></div>
    </li>`;
  }

  function report() {
    if (!result) return '';
    const { player, matches = [], diagnostics = [] } = result;
    const name = player?.gameName && player?.tagLine ? `${player.gameName}#${player.tagLine}` : lastTarget;
    return `<section class="lookup-report" aria-label="查询结果">
      <div class="lookup-report-heading"><h2>${esc(name)}</h2>
        ${matches.length ? `<span class="lookup-count">${matches.length} 场海克斯大乱斗</span>` : ''}</div>
      <p class="lookup-message" role="status">${esc(result.message || '客户端查询已结束。')}</p>
      ${matches.length ? `<ol class="lookup-matches">${matches.map(matchRow).join('')}</ol>` : ''}
      ${diagnostics.length ? `<details class="lookup-diagnostics"><summary>查询诊断</summary>
        <pre>${esc(diagnostics.join('\n'))}</pre><button type="button" class="btn small" data-action="lookup-copy">复制诊断</button></details>` : ''}
    </section>`;
  }

  function view() {
    const supported = typeof desktop?.lookupPlayer === 'function';
    const locked = busy || choosing || !supported ? 'disabled' : '';
    return `<div id="player-lookup">
      <header class="header"><div><h1>跨区战绩</h1><p>登录国服客户端后，输入玩家的完整游戏名与编号，查看近期海克斯大乱斗对局和每局所选海克斯。</p></div></header>
      <section class="panel lookup-query">
        <form id="lookup-form">
          <div class="lookup-fields"><label class="lookup-id-field" for="lookup-id">玩家 Riot ID<input type="text" id="lookup-id" placeholder="游戏名#编号" value="${esc(riotId)}" maxlength="128" required autocomplete="off" spellcheck="false" ${locked}></label>
          <button class="btn primary" type="submit" ${locked}>${icon('search', 15)}${busy ? '正在查询…' : '查询战绩'}</button></div>
        </form>
        <div class="lookup-connection"><span>${supported ? '通过本机登录的英雄联盟客户端查询。' : '请在 Windows 桌面测试版中连接英雄联盟客户端。'}</span>
          ${desktop?.chooseLeagueDirectory ? `<button type="button" class="text-btn" data-action="lookup-directory" ${locked}>${choosing ? '正在选择…' : '手动选择客户端目录'}</button>` : ''}</div>
      </section>
      ${busy ? `<p class="lookup-progress" role="status">正在向客户端查询 ${esc(lastTarget)} 的近期战绩…</p>` : report()}
    </div>`;
  }

  function refresh() {
    const root = document.getElementById('player-lookup');
    if (root) root.outerHTML = view();
  }

  async function submit() {
    if (busy || choosing || !desktop?.lookupPlayer) return;
    const field = document.getElementById('lookup-id');
    riotId = normalizeRiotId(field.value);
    if (!/^[^#\r\n]+#[^#\r\n]+$/u.test(riotId)) {
      field.setCustomValidity('请输入完整的游戏名和编号，例如「游戏名#12345」。');
      field.reportValidity();
      return;
    }
    busy = true;
    lastTarget = riotId;
    refresh();
    try {
      result = await desktop.lookupPlayer({ riotId });
      if (!result || typeof result.message !== 'string') throw new Error();
    } catch {
      result = { message: '桌面应用未收到查询结果。请确认客户端已登录，再点击「查询战绩」重试。' };
    } finally {
      busy = false;
      refresh();
    }
  }

  async function handleAction(action) {
    if (action === 'lookup-copy') {
      try {
        await navigator.clipboard.writeText(result.diagnostics.join('\n'));
        toast('查询诊断已复制');
      } catch {
        toast('无法写入剪贴板，请选中诊断文本并复制');
      }
    }
    if (action !== 'lookup-directory' || choosing || busy) return;
    choosing = true;
    refresh();
    try {
      if (await desktop.chooseLeagueDirectory()) toast('已选择客户端目录，可以查询战绩');
    } catch {
      toast('无法选择客户端目录，请重试');
    } finally {
      choosing = false;
      refresh();
    }
  }

  function editId(field) {
    riotId = field.value;
    field.setCustomValidity('');
  }

  return { view, submit, handleAction, editId };
}
