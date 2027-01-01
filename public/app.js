import { COMPONENTS, DEFAULTS, GAME, computeRatings, mergeSettings, rateDay } from './formula.js';
import { confKey, confLabel, dayStatus, filterLines, lineResult, performersText, resolveConfs } from './shared.js';

const $ = (sel, el = document) => el.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 1) => (v === null || v === undefined || !isFinite(v) ? '—' : Number(v).toFixed(d));
const signed = (v, d = 2) => (v === null || !isFinite(v) ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d));
const rawFmt = { off: 2, def: 1, sos: 1, ts: 3, ato: 2, reb: 1, stk: 1 };
const posName = { G: 'guards', F: 'forwards/centers' };

let dataset = null, result = null;
let settings = mergeSettings();
const ui = { q: '', conf: '', qualified: true, sort: 'ovr', limit: 100, panel: false, date: '', dateChosen: false, grp: '', confs: [], cg: false };
const dayCache = new Map();   // date -> { day, rows (rated lines), at }

// ---------- settings <-> URL (so a custom formula is a shareable link) ----------
function encodeSettings(s) {
  const parts = [];
  const w = COMPONENTS.map(c => s.weights[c.key]);
  if (COMPONENTS.some(c => s.weights[c.key] !== DEFAULTS.weights[c.key])) parts.push('w=' + w.join('.'));
  if (s.minutesK !== DEFAULTS.minutesK) parts.push('k=' + s.minutesK);
  if (s.teamRoster !== DEFAULTS.teamRoster) parts.push('t=' + s.teamRoster);
  if (!s.positionRelative.length) parts.push('p=0');
  return parts.join('&');
}
function decodeSettings(query) {
  const p = new URLSearchParams(query || '');
  const s = mergeSettings();
  const w = (p.get('w') || '').split('.').map(Number);
  if (w.length === COMPONENTS.length && w.every(v => isFinite(v) && v >= 0 && v <= 100)) {
    COMPONENTS.forEach((c, i) => { s.weights[c.key] = w[i]; });
  }
  const k = Number(p.get('k')); if (p.has('k') && isFinite(k) && k >= 0 && k <= 40) s.minutesK = k;
  const t = Number(p.get('t')); if (p.has('t') && isFinite(t) && t >= 0 && t <= 100) { s.teamRoster = t; s.teamResults = 100 - t; }
  if (p.get('p') === '0') s.positionRelative = [];
  return s;
}
const isCustom = () => encodeSettings(settings) !== '';
function route() {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  const [view, id] = path.split('/');
  const home = dataset && dataset.daily ? 'daily' : 'players';
  return { view: ['daily', 'players', 'teams', 'formula'].includes(view) ? view : home, id, query };
}
function setHash(view) {
  const q = encodeSettings(settings);
  history.replaceState(null, '', `#/${view}${q ? '?' + q : ''}`);
  try { localStorage.setItem('glassbox.settings', q); } catch {}
}
function recompute() { result = computeRatings(dataset, settings); }

// ---------- shared pieces ----------
const ovrChip = (ovr, tier) => `<span class="ovr t-${tier || ''}">${fmt(ovr)}</span>`;
function strip(p) {
  const max = 0.6;
  return `<span class="strip" title="Contribution of each component, in formula order">${COMPONENTS.map(c => {
    const v = p.contrib[c.key]; const h = Math.min(12, Math.round((Math.abs(v) / max) * 12));
    return `<i class="${v < 0 ? 'n' : ''}" style="--h:${h}px"></i>`;
  }).join('')}</span>`;
}
function weightsPanel(forTeams) {
  const total = COMPONENTS.reduce((a, c) => a + settings.weights[c.key], 0) || 1;
  const rows = COMPONENTS.map(c => `
    <div class="w">
      <label for="w-${c.key}">${esc(c.label)}<small>${esc(c.unit)}</small></label>
      <input type="range" id="w-${c.key}" data-w="${c.key}" min="0" max="50" step="1" value="${settings.weights[c.key]}">
      <output>${Math.round((settings.weights[c.key] / total) * 100)}%</output>
    </div>`).join('');
  return `<section class="panel" id="panel">
    <h3>Weights — drag and the rankings re-sort</h3>
    ${rows}
    <div class="w">
      <label for="w-k">Playing-time penalty<small>K in mpg ÷ (mpg + K)</small></label>
      <input type="range" id="w-k" data-k min="0" max="20" step="1" value="${settings.minutesK}">
      <output>K=${settings.minutesK}</output>
    </div>
    <div class="w">
      <label for="w-t">Team OVR: roster vs results<small>roster % · rest is adjusted net rating</small></label>
      <input type="range" id="w-t" data-t min="0" max="100" step="5" value="${settings.teamRoster}">
      <output>${settings.teamRoster}/${100 - settings.teamRoster}</output>
    </div>
    <label class="chk" style="padding:8px 0"><input type="checkbox" id="w-p" data-p${settings.positionRelative.length ? ' checked' : ''}> Judge defense, rebounding and stocks against a player's own position group</label>
    <div class="row">
      <button class="btn" data-act="reset">Reset to defaults</button>
      <button class="btn" data-act="share">Copy link to this formula</button>
      <button class="btn" data-act="csv">Download ${forTeams ? 'player ' : ''}CSV</button>
    </div>
    <p class="note">Percentages are each weight's share of the total. Defaults were checked against two full seasons of real games (see the Formula page) but are still a judgment call, which is why you can change them.</p>
  </section>`;
}
function bindPanel(root, rerender) {
  const panel = $('#panel', root); if (!panel) return;
  panel.addEventListener('input', e => {
    const t = e.target;
    if (t.dataset.w) settings.weights[t.dataset.w] = +t.value;
    else if ('k' in t.dataset) settings.minutesK = +t.value;
    else if ('t' in t.dataset) { settings.teamRoster = +t.value; settings.teamResults = 100 - +t.value; }
    else if ('p' in t.dataset) settings.positionRelative = t.checked ? [...DEFAULTS.positionRelative] : [];
    else return;
    recompute(); setHash(route().view); rerender(true);
  });
  panel.addEventListener('click', async e => {
    const act = e.target.dataset.act; if (!act) return;
    if (act === 'reset') { settings = mergeSettings(); recompute(); setHash(route().view); rerender(); }
    if (act === 'share') {
      try { await navigator.clipboard.writeText(location.href); e.target.textContent = 'Link copied'; }
      catch { e.target.textContent = 'Copy the address bar'; }
    }
    if (act === 'csv') downloadCsv();
  });
}
function downloadCsv() {
  const cell = v => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const f = v => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v);
  const head = ['rank', 'ovr', 'player', 'team', 'conf', 'pos', 'mpg', 'reliability', 'composite_z',
    ...COMPONENTS.flatMap(c => [`${c.key}_raw`, `${c.key}_z`, `${c.key}_contrib`])];
  const lines = result.players.map(p => [p.rank, p.ovr, p.name, p.team, p.conf, p.pos, p.mpg, f(p.reliability), f(p.composite),
    ...COMPONENTS.flatMap(c => [f(p.raw[c.key]), f(p.z[c.key]), f(p.contrib[c.key])])].map(cell).join(','));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv' }));
  a.download = 'glassbox-player-ratings.csv'; a.click(); URL.revokeObjectURL(a.href);
}
const confOptions = () => [...new Set(dataset.teams.map(t => t.conf).filter(Boolean))].sort()
  .map(c => `<option${c === ui.conf ? ' selected' : ''}>${esc(c)}</option>`).join('');

// ---------- daily top performers ----------
const isoLocal = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const prettyDate = iso => new Date(`${iso}T12:00:00`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
const relDay = iso => { const t = new Date(); if (iso === isoLocal(t)) return 'Today'; t.setDate(t.getDate() - 1); return iso === isoLocal(t) ? 'Yesterday' : ''; };
const dailyDates = () => (dataset.meta.dailyDates && dataset.meta.dailyDates.length ? dataset.meta.dailyDates : dataset.daily ? [dataset.daily.date] : []);
const allConfs = () => [...new Set(dataset.teams.map(t => t.conf).filter(Boolean))].sort();
// The newest day is re-fetched after a minute so "games final" keeps up during the evening.
async function loadDay(date) {
  const hit = dayCache.get(date);
  if (hit && (date !== dailyDates()[0] || Date.now() - hit.at < 60e3)) return hit;
  let day = null;
  try { const res = await fetch(`./api/daily?raw=1&date=${encodeURIComponent(date)}`); if (res.ok) day = await res.json(); } catch {}
  if (!day && dataset.daily && dataset.daily.date === date) day = dataset.daily;
  if (!day) throw new Error('No games stored for that date.');
  const entry = { day, rows: rateDay(day, dataset.teams), at: Date.now() };
  dayCache.set(date, entry);
  return entry;
}
// #/daily?d=2026-12-31&c=A-10,Mountain West&cg=1 — a conference view is a link you can share.
function readDailyQuery(query) {
  const p = new URLSearchParams(query || '');
  ui.dateChosen = p.has('d') && dailyDates().includes(p.get('d'));
  if (ui.dateChosen) ui.date = p.get('d');
  ui.confs = resolveConfs(p.get('c') || '', dataset.teams);
  ui.cg = p.get('cg') === '1';
}
function dailyHash() {
  const parts = [];
  if (ui.dateChosen) parts.push('d=' + ui.date);
  if (ui.confs.length) parts.push('c=' + ui.confs.map(encodeURIComponent).join(','));
  if (ui.cg) parts.push('cg=1');
  return `#/daily${parts.length ? '?' + parts.join('&') : ''}`;
}
const statusText = st => (!st.known ? '' : !st.total ? 'no games scheduled' : st.complete ? `all ${st.total} game${st.total === 1 ? '' : 's'} final`
  : `${st.final} of ${st.total} games final${st.live ? `, ${st.live} in progress` : ''}`);
function dailyList(entry) {
  const inConf = filterLines(entry.rows, ui.confs, ui.cg);
  inConf.forEach((l, i) => { l.crank = i + 1; });
  const q = ui.q.trim().toLowerCase();
  return inConf.filter(l => (!ui.grp || l.grp === ui.grp)
    && (!q || l.name.toLowerCase().includes(q) || l.team.toLowerCase().includes(q) || l.opp.toLowerCase().includes(q)));
}
function dailyTable(list) {
  const body = list.slice(0, ui.limit).map(l => `
    <tr data-line="${esc(l.gameId)}:${esc(l.id)}">
      <td class="rk">${l.crank}</td>
      <td>${ovrChip(l.rating, l.tier)}</td>
      <td class="who"><b>${esc(l.name)}</b><small>${esc(l.team)}${l.pos ? ' · ' + esc(l.pos) : ''} · ${esc(lineResult(l))}</small></td>
      <td class="num">${l.pts}</td><td class="num">${l.reb}</td><td class="num">${l.ast}</td>
      <td class="num hide-s">${fmt(l.min, 0)}</td><td class="num hide-s">${l.fgm}-${l.fga}</td><td class="num hide-s">${l.tpm}-${l.tpa}</td>
      <td class="num hide-s">${l.ftm}-${l.fta}</td><td class="num hide-s">${l.stl}</td><td class="num hide-s">${l.blk}</td><td class="num hide-s">${l.tov}</td>
    </tr>`).join('');
  return `<p class="count">${list.length.toLocaleString()} player lines from ${new Set(list.map(l => l.gameId)).size} games</p>
  <table class="tbl"><thead><tr><th>Rk</th><th title="Game rating, 20–99">Game</th><th>Player</th>
    <th class="num">PTS</th><th class="num">REB</th><th class="num">AST</th>
    <th class="num hide-s">MIN</th><th class="num hide-s">FG</th><th class="num hide-s">3P</th><th class="num hide-s">FT</th>
    <th class="num hide-s">STL</th><th class="num hide-s">BLK</th><th class="num hide-s">TO</th></tr></thead>
  <tbody>${body || '<tr style="cursor:default"><td colspan="13">No lines yet for this selection.</td></tr>'}</tbody></table>
  ${list.length > ui.limit ? '<button class="btn more" data-act="more">Show 100 more</button>' : ''}`;
}
async function renderDaily(root) {
  const dates = dailyDates();
  if (!dates.length) { root.innerHTML = '<h1>Top performers</h1><p class="lede">No game data has been loaded yet. Season ratings are under Players and Teams.</p>'; return; }
  root.innerHTML = '<p class="loading">Loading games…</p>';
  let entry, soFar = null;
  try {
    if (!ui.dateChosen) {
      // Default to the newest day whose games (for the chosen conferences) are all final.
      const latest = await loadDay(dates[0]);
      const st = dayStatus(latest.day, dataset.teams, ui.confs, ui.cg);
      ui.date = dates[0];
      if (st.known && !st.complete && dates[1]) { ui.date = dates[1]; if (st.total) soFar = { date: dates[0], st }; }
    }
    entry = await loadDay(ui.date);
  } catch (err) { root.innerHTML = `<h1>Top performers</h1><p class="loading">${esc(err.message)}</p>`; return; }
  if (route().view !== 'daily') return;
  const date = ui.date, rel = relDay(date), confs = ui.confs;
  const st = dayStatus(entry.day, dataset.teams, confs, ui.cg);
  const perConf = confs.length > 1 ? confs.map(c => { const s = dayStatus(entry.day, dataset.teams, [c], ui.cg); return `${esc(c)} ${s.final}/${s.total}`; }).join(' · ') : '';
  const when = entry.day.updatedAt ? new Date(entry.day.updatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  root.innerHTML = `
    <h1>${rel ? `${rel}'s top performers` : 'Top performers'}${confs.length ? ' · ' + esc(confs.join(' / ')) : ''} · ${esc(prettyDate(date))}</h1>
    <p class="lede">Every box-score line from ${confs.length ? esc(confLabel(confs)) : 'Division I'}, ranked by Game rating: Game Score plus an adjustment for how good the opponent is, on the same 20–99 scale. Tap a line for the arithmetic.</p>
    ${soFar ? `<p class="status wait"><a href="#/daily?d=${soFar.date}${confs.length ? '&c=' + confs.map(encodeURIComponent).join(',') : ''}${ui.cg ? '&cg=1' : ''}">${esc(relDay(soFar.date) || prettyDate(soFar.date))} so far: ${esc(statusText(soFar.st))}</a> — showing the last finished day until then.</p>` : ''}
    <div class="chips" id="chips" role="group" aria-label="Conferences">
      <button class="chip${confs.length ? '' : ' on'}" data-conf="">All</button>
      ${allConfs().map(c => `<button class="chip${confs.includes(c) ? ' on' : ''}" data-conf="${esc(c)}" aria-pressed="${confs.includes(c)}">${esc(c)}</button>`).join('')}
    </div>
    <div class="controls">
      <select id="day" aria-label="Game day">${dates.map(d => `<option value="${d}"${d === date ? ' selected' : ''}>${esc(prettyDate(d))}${relDay(d) ? ` (${relDay(d).toLowerCase()})` : ''}</option>`).join('')}</select>
      <input type="search" id="q" placeholder="Search player, team or opponent" value="${esc(ui.q)}" aria-label="Search player, team or opponent">
      <select id="grp" aria-label="Position"><option value="">All positions</option><option value="G"${ui.grp === 'G' ? ' selected' : ''}>Guards</option><option value="F"${ui.grp === 'F' ? ' selected' : ''}>Forwards / centers</option></select>
      <label class="chk"><input type="checkbox" id="cg"${ui.cg ? ' checked' : ''}> conference games only</label>
    </div>
    ${st.known ? `<p class="status${st.complete ? ' done' : ' wait'}">${confs.length ? esc(confs.join(' / ')) : 'Division I'}: ${esc(statusText(st))}${perConf ? ` (${perConf})` : ''}${when ? ` · checked ${esc(when)}` : ''}${st.complete || !st.total ? '' : ' · ranking so far, more lines arrive as games finish'}</p>` : ''}
    <div class="row share">
      <button class="btn" data-act="link">Copy link to this view</button>
      <button class="btn" data-act="text">Copy top 10 as text</button>
      <a class="btn" href="./feed/${confs.length ? confs.map(confKey).join('+') : 'all'}.xml" title="Feed that gets a new entry once these conferences' games are final">Subscribe (feed)</a>
    </div>
    <div id="list"></div>`;
  const list = () => dailyList(entry);
  const draw = () => { $('#list', root).innerHTML = dailyTable(list()); };
  const go = () => { history.replaceState(null, '', dailyHash()); ui.limit = 100; renderDaily(root); };
  draw();
  $('#chips', root).addEventListener('click', e => {
    const b = e.target.closest('[data-conf]'); if (!b) return;
    const c = b.dataset.conf;
    ui.confs = !c ? [] : ui.confs.includes(c) ? ui.confs.filter(x => x !== c) : [...ui.confs, c];
    go();
  });
  $('#day', root).addEventListener('change', e => { ui.date = e.target.value; ui.dateChosen = true; go(); });
  $('#cg', root).addEventListener('change', e => { ui.cg = e.target.checked; go(); });
  $('#q', root).addEventListener('input', e => { ui.q = e.target.value; ui.limit = 100; draw(); });
  $('#grp', root).addEventListener('change', e => { ui.grp = e.target.value; ui.limit = 100; draw(); });
  $('.share', root).addEventListener('click', async e => {
    const act = e.target.dataset.act; if (!act) return;
    const url = location.origin + location.pathname + `#/daily?d=${date}${confs.length ? '&c=' + confs.map(encodeURIComponent).join(',') : ''}${ui.cg ? '&cg=1' : ''}`;
    const text = act === 'link' ? url : performersText(list(), { date, confs, n: 10, url, relative: rel });
    try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied'; } catch { e.target.textContent = 'Copy failed'; }
  });
  $('#list', root).addEventListener('click', e => {
    if (e.target.dataset.act === 'more') { ui.limit += 100; draw(); return; }
    const tr = e.target.closest('tr[data-line]'); if (tr) openLine(entry.rows.find(l => `${l.gameId}:${l.id}` === tr.dataset.line), date);
  });
}
function openLine(l, date) {
  if (!l) return;
  const season = result.players.find(p => p.id === l.id);
  const lines = l.terms.map(t => `<tr><td>${esc(t.label)}</td><td>${t.count}</td><td>× ${t.w > 0 ? '+' : '−'}${Math.abs(t.w)}</td>
    <td class="${t.adds >= 0 ? 'pos' : 'neg'}">${signed(t.adds, 1)}</td></tr>`).join('');
  $('#sheetBody').innerHTML = `
    <div class="head">${ovrChip(l.rating, l.tier)}<div><h1>${esc(l.name)}</h1>
      <p>${esc(l.team)}${l.pos ? ' · ' + esc(l.pos) : ''} · ${esc(prettyDate(date))} · ${esc(lineResult(l))}</p>
      <p>${fmt(l.min, 0)} min · ${l.pts} pts · ${l.reb} reb · ${l.ast} ast · FG ${l.fgm}-${l.fga} · 3P ${l.tpm}-${l.tpa} · FT ${l.ftm}-${l.fta}</p>
      <p>#${l.rank} of the night${l.starter ? ' · started' : ' · off the bench'}</p></div></div>
    <table class="receipt">
      <thead><tr><th>Box score</th><th>Count</th><th>Worth</th><th>Adds</th></tr></thead>
      <tbody>${lines}</tbody>
      <tfoot>
        <tr><td colspan="3">Game Score (sum of “Adds”)</td><td>${signed(l.gameScore, 1)}</td></tr>
        <tr><td colspan="3">Opponent: ${esc(l.opp)}, ${l.d1Opp ? `adjusted net ${signed(l.oppNet, 1)}` : `not Division I, counted as ${signed(l.oppNet, 1)}`} × ${GAME.oppWeight}</td><td>${signed(l.oppAdj, 1)}</td></tr>
        <tr><td colspan="3">Adjusted Game Score</td><td>${signed(l.adjusted, 1)}</td></tr>
        <tr class="total"><td colspan="3">Game rating = ${GAME.scaleBase} + ${GAME.scalePer} × adjusted</td><td>${fmt(l.rating)}</td></tr>
      </tfoot>
    </table>
    ${season ? `<table class="receipt"><tbody><tr data-player="${esc(season.id)}" style="cursor:pointer"><td>Season OVR — tap for his season math</td><td>#${season.rank}</td><td>${fmt(season.ovr)}</td></tr></tbody></table>` : ''}
    <p class="note">Game Score is John Hollinger's box-score formula; every term is shown above. The opponent line adds ${GAME.oppWeight} per point of the opponent's adjusted net rating, so the same line counts for more against a better team. Game rating is limited to 20–99. One game does not change a season OVR by much; that number uses the whole season.</p>`;
  showSheet();
}

// ---------- players ----------
function playerRows() {
  const q = ui.q.trim().toLowerCase();
  let list = result.players.filter(p => (!ui.qualified || p.qualified) && (!ui.conf || p.conf === ui.conf)
    && (!q || p.name.toLowerCase().includes(q) || p.team.toLowerCase().includes(q)));
  if (ui.sort !== 'ovr') list = [...list].sort((a, b) => b.z[ui.sort] - a.z[ui.sort]);
  return list;
}
function playersTable() {
  const list = playerRows();
  const rows = list.slice(0, ui.limit).map(p => `
    <tr data-player="${esc(p.id)}">
      <td class="rk">${p.rank}</td>
      <td>${ovrChip(p.ovr, p.tier)}</td>
      <td class="who"><b>${esc(p.name)}</b><small>${esc(p.team)}${p.pos ? ' · ' + esc(p.pos) : ''}</small></td>
      <td>${strip(p)}</td>
      <td class="num hide-s">${fmt(p.mpg)}</td><td class="num hide-s">${fmt(p.ppg)}</td>
      <td class="num hide-s">${fmt(p.rpg)}</td><td class="num hide-s">${fmt(p.apg)}</td>
    </tr>`).join('');
  return `<p class="count">${list.length.toLocaleString()} players${ui.qualified ? ` at ${settings.poolMpg}+ minutes per team game` : ''}</p>
  <table class="tbl"><thead><tr><th>Rk</th><th>OVR</th><th>Player</th><th title="${COMPONENTS.map(c => c.label).join(' · ')}">Why</th>
    <th class="num hide-s">MPG</th><th class="num hide-s">PTS</th><th class="num hide-s">REB</th><th class="num hide-s">AST</th></tr></thead>
  <tbody>${rows || '<tr><td colspan="8">No players match.</td></tr>'}</tbody></table>
  ${list.length > ui.limit ? '<button class="btn more" data-act="more">Show 100 more</button>' : ''}`;
}
function renderPlayers(root, keepPanel) {
  if (keepPanel) { $('#list', root).innerHTML = playersTable(); syncPanelOutputs(root); return; }
  root.innerHTML = `
    <h1>Player ratings</h1>
    <p class="lede">Every Division I player on one 20–99 scale. Tap a player for the line-by-line math behind the number.</p>
    <div class="controls">
      <input type="search" id="q" placeholder="Search player or team" value="${esc(ui.q)}" aria-label="Search player or team">
      <select id="conf" aria-label="Conference"><option value="">All conferences</option>${confOptions()}</select>
      <select id="sort" aria-label="Sort by"><option value="ovr">Sort: OVR</option>${COMPONENTS.map(c => `<option value="${c.key}"${ui.sort === c.key ? ' selected' : ''}>Sort: ${esc(c.label)}</option>`).join('')}</select>
      <button class="btn${isCustom() ? ' changed' : ''}" id="toggle">${ui.panel ? 'Hide weights' : isCustom() ? 'Weights (custom)' : 'Change weights'}</button>
      <label class="chk"><input type="checkbox" id="qual"${ui.qualified ? ' checked' : ''}> regulars only</label>
    </div>
    ${ui.panel ? weightsPanel(false) : ''}
    <div id="list">${playersTable()}</div>`;
  $('#q', root).addEventListener('input', e => { ui.q = e.target.value; ui.limit = 100; $('#list', root).innerHTML = playersTable(); });
  $('#conf', root).addEventListener('change', e => { ui.conf = e.target.value; ui.limit = 100; $('#list', root).innerHTML = playersTable(); });
  $('#sort', root).addEventListener('change', e => { ui.sort = e.target.value; $('#list', root).innerHTML = playersTable(); });
  $('#qual', root).addEventListener('change', e => { ui.qualified = e.target.checked; $('#list', root).innerHTML = playersTable(); });
  $('#toggle', root).addEventListener('click', () => { ui.panel = !ui.panel; renderPlayers(root); });
  $('#list', root).addEventListener('click', e => {
    if (e.target.dataset.act === 'more') { ui.limit += 100; $('#list', root).innerHTML = playersTable(); return; }
    const tr = e.target.closest('tr[data-player]'); if (tr) openPlayer(tr.dataset.player);
  });
  bindPanel(root, keep => renderPlayers(root, keep));
}
function syncPanelOutputs(root) {
  const total = COMPONENTS.reduce((a, c) => a + settings.weights[c.key], 0) || 1;
  for (const c of COMPONENTS) {
    const inp = $(`#w-${c.key}`, root); if (inp) inp.nextElementSibling.textContent = Math.round((settings.weights[c.key] / total) * 100) + '%';
  }
  const k = $('#w-k', root); if (k) k.nextElementSibling.textContent = 'K=' + settings.minutesK;
  const t = $('#w-t', root); if (t) t.nextElementSibling.textContent = `${settings.teamRoster}/${100 - settings.teamRoster}`;
  const tg = $('#toggle', root); if (tg) tg.classList.toggle('changed', isCustom());
}

// ---------- the receipt ----------
function openPlayer(id) {
  const p = result.players.find(x => String(x.id) === String(id)); if (!p) return;
  const S = result.settings, total = result.weightSum;
  const lines = COMPONENTS.map(c => {
    const v = p.contrib[c.key], rel = S.positionRelative.includes(c.key) && p.grp;
    return `<tr><td>${esc(c.label)}${rel ? ' *' : ''}</td><td>${fmt(p.raw[c.key], rawFmt[c.key])}</td><td>${fmt(p.base[c.key], rawFmt[c.key])}</td>
      <td>${signed(p.z[c.key])}</td><td>${Math.round((S.weights[c.key] / total) * 100)}%</td>
      <td class="${v >= 0 ? 'pos' : 'neg'}">${signed(v, 3)}</td></tr>`;
  }).join('');
  $('#sheetBody').innerHTML = `
    <div class="head">${ovrChip(p.ovr, p.tier)}<div><h1>${esc(p.name)}</h1>
      <p>${esc(p.team)}${p.pos ? ' · ' + esc(p.pos) : ''} · #${p.rank} of ${result.players.length.toLocaleString()} · ${esc(p.tier)}</p>
      <p>${fmt(p.ppg)} pts · ${fmt(p.rpg)} reb · ${fmt(p.apg)} ast · ${fmt(p.mpg)} min per team game</p>
      <p>ORtg ${fmt(p.ortg)} · usage ${fmt(p.usg)}% → offensive load ${fmt(p.usg)} × (${fmt(p.ortg)} − ${S.replacementORtg}) ÷ 100 = ${fmt(p.raw.off, 2)}</p></div></div>
    <table class="receipt">
      <thead><tr><th>Component</th><th>His</th><th>Avg</th><th>z</th><th>Weight</th><th>Adds</th></tr></thead>
      <tbody>${lines}</tbody>
      <tfoot>
        <tr><td colspan="5">Composite (sum of “Adds”)</td><td>${signed(p.composite, 3)}</td></tr>
        <tr><td colspan="5">Reliability = ${fmt(p.mpg)} ÷ (${fmt(p.mpg)} + ${S.minutesK})</td><td>${fmt(p.reliability, 3)}</td></tr>
        <tr><td colspan="5">Adjusted = rel × composite + (1 − rel) × ${S.replacement}</td><td>${signed(p.adjusted, 3)}</td></tr>
        <tr><td colspan="5">Z vs D-I regulars (mean ${signed(result.adjDist.mean, 3)}, SD ${fmt(result.adjDist.sd, 3)})</td><td>${signed(p.Z, 3)}</td></tr>
        <tr class="total"><td colspan="5">OVR = ${S.scaleMean} + ${S.scaleSd} × Z</td><td>${fmt(p.ovr)}</td></tr>
      </tfoot>
    </table>
    <p class="note">z is how many standard deviations he sits from the average D-I regular (clipped to ±${S.zClip}; defense is flipped so lower DRtg is positive).${S.positionRelative.length && p.grp ? ` * compared with ${posName[p.grp]} only.` : ''} “Adds” is z × weight. ${isCustom() ? 'Using your custom weights.' : 'Using default weights.'}</p>`;
  showSheet();
}
function openTeam(id) {
  const t = result.teams.find(x => String(x.id) === String(id)); if (!t) return;
  const S = result.settings, used = result.teamDist.resultsUsed;
  const wr = S.teamRoster, wn = used ? S.teamResults : 0, tw = wr + wn || 1;
  const roster = t.topIds.map(pid => result.players.find(p => p.id === pid)).filter(Boolean).map(p => `
    <tr data-player="${esc(p.id)}"><td>${esc(p.name)}</td><td>${fmt(p.mpg)}</td><td>${signed(p.adjusted, 2)}</td><td>${fmt(p.ovr)}</td></tr>`).join('');
  $('#sheetBody').innerHTML = `
    <div class="head">${ovrChip(t.ovr, '')}<div><h1>${esc(t.name)}</h1>
      <p>${esc(t.conf)} · #${t.rank} of ${result.teams.length}${t.wins !== null && t.wins !== undefined ? ` · ${t.wins}-${t.losses}` : ''}</p>
      <p>Adj. offense ${fmt(t.adjO)} · defense ${fmt(t.adjD)} · net ${signed(t.adjNet, 1)} · schedule ${signed(t.sos, 1)}</p></div></div>
    <table class="receipt">
      <thead><tr><th>Part</th><th>z</th><th>Weight</th><th>Adds</th></tr></thead>
      <tbody>
        <tr><td>Roster (top ${S.teamTopN} by minutes)</td><td>${signed(t.rosterZ)}</td><td>${Math.round((wr / tw) * 100)}%</td><td>${signed((wr / tw) * t.rosterZ, 3)}</td></tr>
        <tr><td>Results (adjusted net rating)</td><td>${signed(t.netZ)}</td><td>${Math.round((wn / tw) * 100)}%</td><td>${signed((wn / tw) * t.netZ, 3)}</td></tr>
      </tbody>
      <tfoot>
        <tr><td colspan="3">Blend</td><td>${signed(t.blend, 3)}</td></tr>
        <tr><td colspan="3">Z vs all D-I teams</td><td>${signed(t.Z, 3)}</td></tr>
        <tr class="total"><td colspan="3">OVR = ${S.scaleMean} + ${S.scaleSd} × Z</td><td>${fmt(t.ovr)}</td></tr>
      </tfoot>
    </table>
    <table class="receipt"><thead><tr><th>Roster score inputs</th><th>MPG</th><th>Adjusted</th><th>OVR</th></tr></thead><tbody>${roster}</tbody></table>
    <p class="note">Roster score is the minutes-weighted average of these players' adjusted scores. Tap a player for his math.</p>`;
  showSheet();
}
function showSheet() { $('#sheet').hidden = false; $('#sheetClose').focus(); }
function hideSheet() { $('#sheet').hidden = true; }

// ---------- teams ----------
function teamsTable() {
  const q = ui.q.trim().toLowerCase();
  const list = result.teams.filter(t => (!ui.conf || t.conf === ui.conf) && (!q || t.name.toLowerCase().includes(q)));
  const rows = list.map(t => `
    <tr data-team="${esc(t.id)}"><td class="rk">${t.rank}</td><td>${ovrChip(t.ovr, t.ovr >= 86 ? 'Elite' : t.ovr >= 73 ? 'Standout' : '')}</td>
      <td class="who"><b>${esc(t.name)}</b><small>${esc(t.conf)}${t.wins !== null && t.wins !== undefined ? ` · ${t.wins}-${t.losses}` : ''}</small></td>
      <td class="num">${signed(t.rosterZ)}</td><td class="num">${signed(t.netZ)}</td>
      <td class="num hide-s">${signed(t.adjNet, 1)}</td><td class="num hide-s">${signed(t.sos, 1)}</td></tr>`).join('');
  return `<p class="count">${list.length} teams</p><table class="tbl"><thead><tr><th>Rk</th><th>OVR</th><th>Team</th>
    <th class="num" title="Roster score, z">Roster z</th><th class="num" title="Adjusted net rating, z">Results z</th>
    <th class="num hide-s">Adj net</th><th class="num hide-s">Sched</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7">No teams match.</td></tr>'}</tbody></table>`;
}
function renderTeams(root, keepPanel) {
  if (keepPanel) { $('#list', root).innerHTML = teamsTable(); syncPanelOutputs(root); return; }
  root.innerHTML = `
    <h1>Team ratings</h1>
    <p class="lede">Team OVR blends who is on the floor (roster score) with what has happened on it (opponent-adjusted net rating). The split is a slider.</p>
    <div class="controls">
      <input type="search" id="q" placeholder="Search team" value="${esc(ui.q)}" aria-label="Search team">
      <select id="conf" aria-label="Conference"><option value="">All conferences</option>${confOptions()}</select>
      <button class="btn${isCustom() ? ' changed' : ''}" id="toggle">${ui.panel ? 'Hide weights' : isCustom() ? 'Weights (custom)' : 'Change weights'}</button>
    </div>
    ${ui.panel ? weightsPanel(true) : ''}
    <div id="list">${teamsTable()}</div>`;
  $('#q', root).addEventListener('input', e => { ui.q = e.target.value; $('#list', root).innerHTML = teamsTable(); });
  $('#conf', root).addEventListener('change', e => { ui.conf = e.target.value; $('#list', root).innerHTML = teamsTable(); });
  $('#toggle', root).addEventListener('click', () => { ui.panel = !ui.panel; renderTeams(root); });
  $('#list', root).addEventListener('click', e => { const tr = e.target.closest('tr[data-team]'); if (tr) openTeam(tr.dataset.team); });
  bindPanel(root, keep => renderTeams(root, keep));
}

// ---------- formula page ----------
// The formula is meant to be argued with: every link below goes to the public repo.
const REPO = 'https://github.com/dnewman0110/glassbox-hoops';
const FORMULA_PATH = 'public/formula.js';
function sourceLinks() {
  return `<div class="source-links">
      <a class="btn primary" href="${REPO}/blob/main/${FORMULA_PATH}">Read formula.js on GitHub</a>
      <a class="btn" href="${REPO}/blame/main/${FORMULA_PATH}" title="Who changed each line, when, and why">Line-by-line history (blame)</a>
      <a class="btn" href="${REPO}/edit/main/${FORMULA_PATH}" title="Opens an editor on GitHub; saving creates a pull request">Suggest a change (pull request)</a>
      <a class="btn" href="${REPO}/issues/new?title=Formula%3A%20&labels=formula">Comment or question</a>
    </div>
    <p class="note">Anyone can propose a change to the formula. Pull requests that change <code>formula.js</code> need a test and a rerun of the backtest (see <a href="${REPO}/blob/main/CONTRIBUTING.md">CONTRIBUTING.md</a>), so every change comes with evidence.</p>`;
}
function renderFormula(root, keepPanel) {
  if (keepPanel) { syncPanelOutputs(root); $('#dist', root).innerHTML = distTable(); return; }
  const S = settings;
  root.innerHTML = `
    <h1>The formula</h1>
    <p class="lede">All of it. No hidden adjustments, no hand edits. The code that runs these steps is <a href="${REPO}/blob/main/${FORMULA_PATH}">formula.js</a>, the same file your browser is running right now. Think a weight is wrong? Blame it, comment on it, or send a pull request.</p>
    ${sourceLinks()}
    <ol class="steps">
      <li><b>${COMPONENTS.length} box-score inputs per player.</b> ${COMPONENTS.map(c => `${esc(c.label)} (${esc(c.unit)})`).join(', ')}. Definitions are next to each slider below.</li>
      <li><b>Compare each to the average D-I regular.</b> “Regular” means ${S.poolMpg}+ minutes per team game. ${S.positionRelative.length ? `${S.positionRelative.map(k => COMPONENTS.find(c => c.key === k).label).join(', ')} are compared within position group (guards, or forwards and centers), because raw rebounds and blocks mostly measure height. ` : ''}Each input becomes a z-score, clipped to ±${S.zClip}:
        <span class="eq">z = (player value − D-I mean) ÷ D-I standard deviation</span></li>
      <li><b>Weighted sum.</b> Multiply each z by its weight share and add them up:
        <span class="eq">composite = Σ (weightᵢ ÷ total weight) × zᵢ</span></li>
      <li><b>Discount thin playing time.</b> Fewer minutes pulls a player toward a replacement-level score of ${S.replacement}:
        <span class="eq">reliability = mpg ÷ (mpg + ${S.minutesK}) &nbsp;·&nbsp; adjusted = reliability × composite + (1 − reliability) × ${S.replacement}</span></li>
      <li><b>Put it on the 20–99 scale.</b> Standardize “adjusted” against D-I regulars, then:
        <span class="eq">OVR = ${S.scaleMean} + ${S.scaleSd} × Z, limited to 20–99</span>
        So ${S.scaleMean} is an average regular, ${S.scaleMean + S.scaleSd} is one standard deviation better, and 99 takes about +${fmt((99 - S.scaleMean) / S.scaleSd, 1)}.</li>
      <li><b>Teams.</b> Roster score is the minutes-weighted average “adjusted” score of the top ${S.teamTopN} players by minutes. Results is the team's opponent-adjusted net rating. Both become z-scores across D-I:
        <span class="eq">team blend = ${S.teamRoster}% × roster z + ${100 - S.teamRoster}% × results z &nbsp;→&nbsp; OVR = ${S.scaleMean} + ${S.scaleSd} × Z</span></li>
    </ol>
    <h2>Game rating (one player, one game)</h2>
    <p class="lede">The top-performers page rates a single box-score line. It is a separate, simpler calculation from season OVR and uses fixed constants, so a number means the same thing on any night.</p>
    <ol class="steps">
      <li><b>Game Score.</b> John Hollinger's public box-score formula:
        <span class="eq">${GAME.terms.map((t, i) => `${i ? (t.w < 0 ? '− ' : '+ ') : ''}${Math.abs(t.w) === 1 ? '' : Math.abs(t.w) + ' × '}${esc(t.label.toLowerCase())}`).join(' ')}</span></li>
      <li><b>Adjust for the opponent.</b> The same line counts for more against a better team:
        <span class="eq">adjusted = Game Score + ${GAME.oppWeight} × opponent's adjusted net rating</span>
        An opponent outside Division I is counted as ${GAME.nonD1Net}.</li>
      <li><b>Put it on the 20–99 scale.</b>
        <span class="eq">Game rating = ${GAME.scaleBase} + ${GAME.scalePer} × adjusted, limited to 20–99</span>
        So an adjusted Game Score of 10 is a ${GAME.scaleBase + GAME.scalePer * 10}, 20 is a ${GAME.scaleBase + GAME.scalePer * 20}, and 99 takes about ${fmt((99 - GAME.scaleBase) / GAME.scalePer, 1)}.</li>
    </ol>
    <h2>Weights</h2>
    ${weightsPanel(false)}
    <h2>Component definitions</h2>
    <table class="tbl"><thead><tr><th>Component</th><th>Definition</th></tr></thead><tbody>
      ${COMPONENTS.map(c => `<tr style="cursor:default"><td><b>${esc(c.label)}</b><br><small class="num">${esc(c.unit)}</small></td><td>${esc(c.help)}</td></tr>`).join('')}
    </tbody></table>
    <h2>Today's D-I baselines</h2>
    <div id="dist">${distTable()}</div>
    <h2>Backtest</h2>
    <p class="lede">Checked against two full seasons of real box scores (2024-25 and 2025-26). Team ratings built only from games before Feb 1 picked the winner in 69.3% of the 4,152 Division I games played after, against 67.0% for win-loss record and 60.1% for always taking the home team. The first version of this formula over-rated big men; the backtest caught it, and offensive load plus position-relative comparisons are the fix. Full results and scripts: <a href="${REPO}/blob/main/BACKTEST.md">BACKTEST.md</a>.</p>
    <h2>What this does not do</h2>
    <p class="lede">It uses box-score stats only: no play-by-play, no tracking data, no scouting. Individual defensive rating is a weak measure of individual defense. The default weights are a judgment call checked by backtest, not a regression fit. If you think they're wrong, move the sliders and send someone the link, or propose new defaults with a pull request.</p>
    ${sourceLinks()}
    <h2>Data</h2>
    <p class="lede">${esc(dataset.meta.source || '')} · season ${esc(dataset.meta.seasonLabel || dataset.meta.season)} · refreshed nightly.</p>`;
  bindPanel(root, keep => renderFormula(root, keep));
}
function distTable() {
  return `<table class="tbl"><thead><tr><th>Component</th><th class="num">Mean</th><th class="num">SD</th></tr></thead><tbody>
    ${COMPONENTS.map(c => `<tr style="cursor:default"><td>${esc(c.label)} <small class="num">${esc(c.unit)}</small></td>
      <td class="num">${fmt(result.dist[c.key].mean, rawFmt[c.key])}</td><td class="num">${fmt(result.dist[c.key].sd, rawFmt[c.key])}</td></tr>`).join('')}
  </tbody></table><p class="count">Computed from ${result.poolSize.toLocaleString()} regulars.</p>`;
}

// ---------- boot ----------
function render() {
  const r = route(); const root = $('#app');
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.view === r.view));
  ui.limit = 100;
  if (r.view === 'daily') renderDaily(root); else if (r.view === 'teams') renderTeams(root);
  else if (r.view === 'formula') renderFormula(root); else renderPlayers(root);
}
async function loadDataset() {
  if (window.__DATASET__) return window.__DATASET__;
  for (const url of ['./api/dataset', './demo-dataset.json']) {
    try { const res = await fetch(url); if (res.ok) return await res.json(); } catch {}
  }
  throw new Error('Could not load ratings data.');
}
async function boot() {
  try { dataset = await loadDataset(); } catch (e) { $('#app').innerHTML = `<p class="loading">${esc(e.message)}</p>`; return; }
  const r = route();
  let saved = ''; try { saved = localStorage.getItem('glassbox.settings') || ''; } catch {}
  settings = decodeSettings(r.view === 'daily' ? saved : r.query || saved);
  if (r.view === 'daily') readDailyQuery(r.query);
  recompute();
  if (dataset.meta.demo) { const b = $('#banner'); b.hidden = false; b.textContent = 'DEMO DATA — synthetic players and teams. Real stats load once the data key is configured.'; }
  const when = dataset.meta.updatedAt ? new Date(dataset.meta.updatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
  $('#stamp').textContent = `${dataset.meta.seasonLabel || ''} season · updated ${when} · data: ${dataset.meta.demo ? 'demo' : dataset.meta.source}`;
  $('#sheetClose').addEventListener('click', hideSheet);
  $('#sheet').addEventListener('click', e => {
    if (e.target.id === 'sheet') hideSheet();
    const tr = e.target.closest('tr[data-player]'); if (tr) openPlayer(tr.dataset.player);
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hideSheet(); });
  window.addEventListener('hashchange', () => {
    const r = route();
    if (r.view === 'daily') { if (r.query !== undefined) readDailyQuery(r.query); else ui.dateChosen = false; }
    else { settings = decodeSettings(r.query || encodeSettings(settings)); recompute(); }
    render();
  });
  render();
}
boot();
