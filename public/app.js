import { BRACKET, COMPONENTS, DEFAULTS, GAME, computeBracket, computeRatings, mergeSettings, rateDay } from './formula.js';
import { ORDER_SOURCES, courtOrders } from './courtorders.js';
import { confKey, confLabel, dayStatus, filterLines, lineResult, performersText, resolveConfs } from './shared.js';

const $ = (sel, el = document) => el.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 1) => (v === null || v === undefined || !isFinite(v) ? '—' : Number(v).toFixed(d));
const signed = (v, d = 2) => (v === null || !isFinite(v) ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d));
const rawFmt = { off: 2, def: 1, sos: 1, ts: 3, ato: 2, reb: 1, stk: 1 };
const posName = { G: 'guards', F: 'forwards/centers' };

let dataset = null, result = null;
let orders = new Map();   // player id -> court order that let him play this season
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
  return { view: ['daily', 'players', 'teams', 'bracket', 'formula'].includes(view) ? view : home, id, query };
}
function setHash(view) {
  const q = encodeSettings(settings);
  history.replaceState(null, '', `#/${view}${q ? '?' + q : ''}`);
  try { localStorage.setItem('glassbox.settings', q); } catch {}
}
function recompute() { result = computeRatings(dataset, settings); orders = courtOrders(result.players); }
const orderTag = id => (orders.has(String(id)) ? ' · <span class="court" title="Granted a court order to play this season">⚖ court order</span>' : '');
const teamOrders = t => result.players.filter(p => p.teamId === t.id && orders.has(String(p.id)));
function teamOrderNote(t) {
  const ps = teamOrders(t); if (!ps.length) return '';
  const top = new Set(t.topIds);
  const each = ps.map(p => `${esc(p.name)} has played ${p.g} of ${t.games} games${top.has(p.id) ? '' : ' and is not yet among the roster inputs above'}`).join('; ');
  return `<p class="note"><span class="court">⚖ Court orders.</span> ${each}. A season rating counts every game, so games played before a player was cleared still weigh on it, and the roster half only counts the ${result.settings.teamTopN} players with the most minutes this season. Read this team's number with that in mind.</p>`;
}
function orderNote(id) {
  const o = orders.get(String(id)); if (!o) return '';
  const s = ORDER_SOURCES[o.src] || { label: 'Source', url: o.src };
  return `<p class="note"><span class="court">⚖ Court order.</span> He was granted a court order to play a fifth season in 2026–27: ${esc(o.order)}. Reported as of ${esc(o.asOf)} (<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label)}</a>). These orders are often appealed, stayed or reversed, so this is not a statement that he is eligible today.</p>`;
}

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
  if (hit && (date !== dailyDates()[0] || Date.now() - hit.at < 25e3)) return hit;
  let day = null;
  try { const res = await fetch(`./api/daily?raw=1&date=${encodeURIComponent(date)}`); if (res.ok) day = await res.json(); } catch {}
  if (!day && dataset.daily && dataset.daily.date === date) day = dataset.daily;
  if (!day) throw new Error('No games stored for that date.');
  const rows = rateDay(day, dataset.teams);
  // pct: season percentile (from the server); clock: where a game in progress stands.
  const clock = new Map((day.slate || []).map(g => [`e${g.id}`, g.detail]));
  for (const l of rows) { l.pct = day.pct ? day.pct[`${l.gameId}:${l.id}`] ?? null : null; if (l.live) l.clock = clock.get(l.gameId) || 'in progress'; }
  const entry = { day, rows, at: Date.now() };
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
const liveTag = l => (l.live ? `<span class="live">LIVE ${esc(l.clock)}</span> · ` : '');
const pctText = l => (l.pct === null || l.pct === undefined ? '—' : `${l.pct}%`);
let liveTimer = null;   // refreshes the list while games are being played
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
      <td class="who"><b>${esc(l.name)}</b><small>${liveTag(l)}${esc(l.team)}${l.pos ? ' · ' + esc(l.pos) : ''} · ${esc(lineResult(l))}${orderTag(l.id)}</small></td>
      <td class="num hide-s">${pctText(l)}</td>
      <td class="num">${l.pts}</td><td class="num">${l.reb}</td><td class="num">${l.ast}</td>
      <td class="num hide-s">${fmt(l.min, 0)}</td><td class="num hide-s">${l.fgm}-${l.fga}</td><td class="num hide-s">${l.tpm}-${l.tpa}</td>
      <td class="num hide-s">${l.ftm}-${l.fta}</td><td class="num hide-s">${l.stl}</td><td class="num hide-s">${l.blk}</td><td class="num hide-s">${l.tov}</td>
    </tr>`).join('');
  return `<p class="count">${list.length.toLocaleString()} player lines from ${new Set(list.map(l => l.gameId)).size} games</p>
  <table class="tbl"><thead><tr><th>Rk</th><th title="Game rating, 20–99">Game</th><th>Player</th>
    <th class="num hide-s" title="Share of his conference's performances this season (10+ minutes) that this one beats">Season %</th>
    <th class="num">PTS</th><th class="num">REB</th><th class="num">AST</th>
    <th class="num hide-s">MIN</th><th class="num hide-s">FG</th><th class="num hide-s">3P</th><th class="num hide-s">FT</th>
    <th class="num hide-s">STL</th><th class="num hide-s">BLK</th><th class="num hide-s">TO</th></tr></thead>
  <tbody>${body || '<tr style="cursor:default"><td colspan="14">No lines yet for this selection.</td></tr>'}</tbody></table>
  ${list.length > ui.limit ? '<button class="btn more" data-act="more">Show 100 more</button>' : ''}`;
}
async function renderDaily(root) {
  const dates = dailyDates();
  if (!dates.length) { root.innerHTML = '<h1>Top performers</h1><p class="lede">No game data has been loaded yet. Season ratings are under Players and Teams.</p>'; return; }
  root.innerHTML = '<p class="loading">Loading games…</p>';
  let entry, soFar = null;
  try {
    if (!ui.dateChosen) {
      // Default to the newest day once it has lines for the chosen conferences (games in progress
      // count); before the first of them tips off, show the last day that was played.
      const latest = await loadDay(dates[0]);
      const st = dayStatus(latest.day, dataset.teams, ui.confs, ui.cg);
      ui.date = dates[0];
      const started = filterLines(latest.rows, ui.confs, ui.cg).length > 0;
      if (st.known && !st.complete && !started && dates[1]) { ui.date = dates[1]; if (st.total) soFar = { date: dates[0], st }; }
    }
    entry = await loadDay(ui.date);
  } catch (err) { root.innerHTML = `<h1>Top performers</h1><p class="loading">${esc(err.message)}</p>`; return; }
  if (route().view !== 'daily') return;
  const date = ui.date, rel = relDay(date), confs = ui.confs;
  const st = dayStatus(entry.day, dataset.teams, confs, ui.cg);
  root.innerHTML = `
    <h1>${rel ? `${rel}'s top performers` : 'Top performers'}${confs.length ? ' · ' + esc(confs.join(' / ')) : ''} · ${esc(prettyDate(date))}</h1>
    <p class="lede">Every box-score line from ${confs.length ? esc(confLabel(confs)) : 'Division I'}, ranked by Game rating: Game Score, measured against what that opponent, in that building, was expected to cost, on the same 20–99 scale. Tap a line for the arithmetic.</p>
    ${soFar ? `<p class="status wait"><a href="#/daily?d=${soFar.date}${confs.length ? '&c=' + confs.map(encodeURIComponent).join(',') : ''}${ui.cg ? '&cg=1' : ''}">${esc(relDay(soFar.date) || prettyDate(soFar.date))} so far: ${esc(statusText(soFar.st))}</a> — showing the last day played until the first of them starts.</p>` : ''}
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
    <div id="st"></div>
    <div class="row share">
      <button class="btn" data-act="link">Copy link to this view</button>
      <button class="btn" data-act="text">Copy top 10 as text</button>
      <a class="btn" href="./feed/${confs.length ? confs.map(confKey).join('+') : 'all'}.xml" title="Feed that gets a new entry once these conferences' games are final">Subscribe (feed)</a>
    </div>
    <div id="list"></div>`;
  const list = () => dailyList(entry);
  const draw = () => {
    $('#list', root).innerHTML = dailyTable(list());
    const st = dayStatus(entry.day, dataset.teams, confs, ui.cg);
    const perConf = confs.length > 1 ? confs.map(c => { const s = dayStatus(entry.day, dataset.teams, [c], ui.cg); return `${esc(c)} ${s.final}/${s.total}`; }).join(' · ') : '';
    const when = entry.day.updatedAt ? new Date(entry.day.updatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    $('#st', root).innerHTML = st.known ? `<p class="status${st.complete ? ' done' : ' wait'}">${confs.length ? esc(confs.join(' / ')) : 'Division I'}: ${esc(statusText(st))}${perConf ? ` (${perConf})` : ''}${when ? ` · updated ${esc(when)}` : ''}${st.complete || !st.total ? '' : st.live ? ' · <span class="live">LIVE</span> ratings move with each game, this list refreshes every minute' : ' · ranking so far'}</p>` : '';
  };
  // While this is the newest day and it is not finished, keep the list current.
  clearInterval(liveTimer);
  if (date === dates[0] && st.known && !st.complete) liveTimer = setInterval(async () => {
    if (route().view !== 'daily' || ui.date !== date || !root.contains($('#st', root))) { clearInterval(liveTimer); return; }
    if (document.hidden || !$('#sheet').hidden) return;
    try {
      const next = await loadDay(date);
      if (next.day.updatedAt !== entry.day.updatedAt) { entry = next; draw(); }
      if (dayStatus(entry.day, dataset.teams, confs, ui.cg).complete) clearInterval(liveTimer);
    } catch {}
  }, 30e3);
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
      <p>#${l.rank} of the night${l.starter ? ' · started' : ' · off the bench'}${l.pct === null || l.pct === undefined ? '' : ` · better than ${l.pct}% of ${esc(l.conf)} performances this season`}</p>
      ${l.live ? `<p><span class="live">LIVE ${esc(l.clock)}</span> · the game is still being played, so every number here will move.</p>` : ''}</div></div>
    <table class="receipt">
      <thead><tr><th>Box score</th><th>Count</th><th>Worth</th><th>Adds</th></tr></thead>
      <tbody>${lines}</tbody>
      <tfoot>
        <tr><td colspan="3">Game Score (sum of “Adds”)</td><td>${signed(l.gameScore, 1)}</td></tr>
        <tr><td colspan="3">Matchup: ${esc(l.opp)} ${l.d1Opp ? `(adjusted net ${signed(l.oppNet, 1)})` : `(not Division I, counted as ${signed(l.oppNet, 1)})`} is worth ${signed(l.oppWorth, 1)} points to a team${l.siteWorth ? `, ${l.siteWorth > 0 ? 'on the road' : 'at home'} ${signed(l.siteWorth, 1)}` : ', neutral floor'}: ${signed(l.difficulty, 1)} × his share (${fmt(l.min, 0)} min ÷ 200)</td><td>${signed(l.oppAdj, 1)}</td></tr>
        <tr><td colspan="3">Adjusted Game Score</td><td>${signed(l.adjusted, 1)}</td></tr>
        <tr class="total"><td colspan="3">Game rating = ${GAME.scaleBase} + ${GAME.scalePer} × adjusted</td><td>${fmt(l.rating)}</td></tr>
      </tfoot>
    </table>
    ${season ? `<table class="receipt"><tbody><tr data-player="${esc(season.id)}" style="cursor:pointer"><td>Season OVR — tap for his season math</td><td>#${season.rank}</td><td>${fmt(season.ovr)}</td></tr></tbody></table>` : ''}
    <p class="note">Game Score is John Hollinger's box-score formula; every term is shown above. The matchup line is what an average team would be expected to lose to that opponent over ${GAME.possessions} possessions, plus or minus ${GAME.homeEdge} points for home court; he is credited one fifth of it for the minutes he played, so the same line counts for more against a better team or on the road. Game rating is limited to 20–99. One game does not change a season OVR by much; that number uses the whole season.</p>`;
  showSheet();
}

// ---------- players ----------
function playerRows() {
  const q = ui.q.trim().toLowerCase();
  let list = result.players.filter(p => (ui.court ? orders.has(String(p.id)) : (!ui.qualified || p.qualified)) && (!ui.conf || p.conf === ui.conf)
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
      <td class="who"><b>${esc(p.name)}</b><small>${esc(p.team)}${p.pos ? ' · ' + esc(p.pos) : ''}${orderTag(p.id)}</small></td>
      <td>${strip(p)}</td>
      <td class="num hide-s">${fmt(p.mpg)}</td><td class="num hide-s">${fmt(p.ppg)}</td>
      <td class="num hide-s">${fmt(p.rpg)}</td><td class="num hide-s">${fmt(p.apg)}</td>
    </tr>`).join('');
  return `<p class="count">${list.length.toLocaleString()} players${ui.court ? ' who were granted a court order to play this season (a hand-kept list, not complete)' : ui.qualified ? ` at ${settings.poolMpg}+ minutes per team game` : ''}</p>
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
      <label class="chk" title="Players granted an injunction or restraining order to play a fifth season"><input type="checkbox" id="court"${ui.court ? ' checked' : ''}> ⚖ court orders</label>
    </div>
    ${ui.panel ? weightsPanel(false) : ''}
    <div id="list">${playersTable()}</div>`;
  $('#q', root).addEventListener('input', e => { ui.q = e.target.value; ui.limit = 100; $('#list', root).innerHTML = playersTable(); });
  $('#conf', root).addEventListener('change', e => { ui.conf = e.target.value; ui.limit = 100; $('#list', root).innerHTML = playersTable(); });
  $('#sort', root).addEventListener('change', e => { ui.sort = e.target.value; $('#list', root).innerHTML = playersTable(); });
  $('#qual', root).addEventListener('change', e => { ui.qualified = e.target.checked; $('#list', root).innerHTML = playersTable(); });
  $('#court', root).addEventListener('change', e => { ui.court = e.target.checked; ui.limit = 100; $('#list', root).innerHTML = playersTable(); });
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
    ${orderNote(p.id)}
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
    ${teamOrderNote(t)}
    <p class="note">Roster score is the minutes-weighted average of these players' adjusted scores. Tap a player for his math.</p>`;
  showSheet();
}
// Opening a receipt adds a history entry, so the Back button closes it instead of leaving the site.
function showSheet() {
  const sheet = $('#sheet');
  if (sheet.hidden) history.pushState({ sheet: true }, '');
  sheet.hidden = false; $('#sheetClose').focus();
}
function hideSheet() {
  if ($('#sheet').hidden) return;
  $('#sheet').hidden = true;
  if (history.state && history.state.sheet) history.back();
}

// ---------- teams ----------
function teamsTable() {
  const q = ui.q.trim().toLowerCase();
  const list = result.teams.filter(t => (!ui.conf || t.conf === ui.conf) && (!q || t.name.toLowerCase().includes(q)));
  const rows = list.map(t => `
    <tr data-team="${esc(t.id)}"><td class="rk">${t.rank}</td><td>${ovrChip(t.ovr, t.ovr >= 86 ? 'Elite' : t.ovr >= 73 ? 'Standout' : '')}</td>
      <td class="who"><b>${esc(t.name)}</b><small>${esc(t.conf)}${t.wins !== null && t.wins !== undefined ? ` · ${t.wins}-${t.losses}` : ''}${teamOrders(t).length ? ` · <span class="court" title="Players here were granted a court order to play this season">⚖ ${teamOrders(t).length}</span>` : ''}</small></td>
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
    <h2>Bracket (Wins Above Bubble)</h2>
    <p class="lede">The bracket page answers one question: if the season ended today, who is in? It uses results only, never the player ratings above.</p>
    <ol class="steps">
      <li><b>Pick the bubble team.</b> A team rated like the one ranked ${BRACKET.bubbleRank}th by adjusted net rating.</li>
      <li><b>For every game, ask how often the bubble team would have won it.</b>
        <span class="eq">expected margin = (bubble net − opponent net) × ${GAME.possessions} ÷ 100, + ${GAME.homeEdge} at home, − ${GAME.homeEdge} on the road</span>
        <span class="eq">bubble win chance = normal curve of (expected margin ÷ ${BRACKET.marginSd})</span></li>
      <li><b>Wins Above Bubble.</b> A win adds 1 − that chance; a loss subtracts the chance. Only games between Division I teams count, and the score does not matter.</li>
      <li><b>Fill the field of ${BRACKET.field}.</b> One automatic bid per conference (fewest conference losses, ties to WAB), then the best remaining WAB. Seed lines run down the list four at a time; the last ${BRACKET.firstFour} at-large teams and the last ${BRACKET.firstFour} automatic bids play in the First Four.</li>
    </ol>
    <h2>Game rating (one player, one game)</h2>
    <p class="lede">The top-performers page rates a single box-score line. It is a separate, simpler calculation from season OVR and uses fixed constants, so a number means the same thing on any night.</p>
    <ol class="steps">
      <li><b>Game Score.</b> John Hollinger's public box-score formula:
        <span class="eq">${GAME.terms.map((t, i) => `${i ? (t.w < 0 ? '− ' : '+ ') : ''}${Math.abs(t.w) === 1 ? '' : Math.abs(t.w) + ' × '}${esc(t.label.toLowerCase())}`).join(' ')}</span></li>
      <li><b>Measure it against the matchup.</b> The question is not how big the line was but how much bigger than expected, the same idea as Wins Above Bubble. An average team is expected to lose this many points to the opponent:
        <span class="eq">matchup = opponent's adjusted net rating × ${GAME.possessions} possessions ÷ 100, + ${GAME.homeEdge} on the road, − ${GAME.homeEdge} at home</span>
        Five players share that at any moment, so he carries one fifth of it for the minutes he played:
        <span class="eq">adjusted = Game Score + matchup × minutes ÷ 200</span>
        An opponent outside Division I is counted as ${GAME.nonD1Net}. None of these numbers is fitted to the results; the backtest checks that a player's adjusted score no longer depends on who or where he played.</li>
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

// ---------- bracket ----------
let bracket;   // computed once per page load; it does not depend on the rating weights
const getBracket = () => (bracket === undefined ? (bracket = computeBracket(dataset)) : bracket);
const wabChip = t => `<span class="ovr${t.bid ? ' t-Elite' : ''}">${signed(t.wab, 2)}</span>`;
const rec = t => (t.wins !== null && t.wins !== undefined ? `${t.wins}-${t.losses}` : `${t.d1Wins}-${t.d1Losses}`);
const teamBtn = (t, extra = '') => `<button class="tm${t.bid === 'auto' ? ' aq' : ''}" data-resume="${esc(t.id)}"><b>${esc(t.name)}</b><small>${esc(rec(t))} · ${signed(t.wab, 2)}${t.bid === 'auto' ? ' · auto' : ''}${t.playIn ? ' · First Four' : ''}${extra}</small></button>`;
function bracketTable(b) {
  const q = ui.q.trim().toLowerCase();
  const list = b.teams.filter(t => (!ui.conf || t.conf === ui.conf) && (!q || t.name.toLowerCase().includes(q))).slice(0, ui.limit);
  const status = t => (t.seed ? `${t.seed} seed${t.bid === 'auto' ? ' (auto)' : ''}` : 'out');
  const rows = list.map(t => `<tr data-resume="${esc(t.id)}"><td class="rk">${t.rank}</td><td>${wabChip(t)}</td>
    <td class="who"><b>${esc(t.name)}</b><small>${esc(t.conf)} · ${esc(rec(t))}${t.confWins + t.confLosses ? ` · ${t.confWins}-${t.confLosses} conf` : ''}</small></td>
    <td class="num">${esc(status(t))}</td><td class="num hide-s">#${t.netRank}</td><td class="num hide-s">${signed(t.adjNet, 1)}</td></tr>`).join('');
  return `<table class="tbl"><thead><tr><th>Rk</th><th>WAB</th><th>Team</th><th class="num">Bracket</th><th class="num hide-s" title="Rank by adjusted net rating">Power rk</th><th class="num hide-s">Adj net</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6">No teams match.</td></tr>'}</tbody></table>
    ${list.length >= ui.limit ? '<button class="btn more" id="more">Show more</button>' : ''}`;
}
function renderBracket(root) {
  const b = getBracket();
  if (!b) { root.innerHTML = '<h1>Bracket</h1><p class="lede">The bracket is built from game results, and none are loaded yet. It appears after the next nightly refresh.</p>'; return; }
  const byId = new Map(b.teams.map(t => [t.id, t]));
  const group = (title, ids, note) => `<div class="bub"><h3>${title}</h3><p class="note">${note}</p><div class="tms">${ids.map(id => teamBtn(byId.get(id))).join('')}</div></div>`;
  const linesHtml = Array.from({ length: 16 }, (_, i) => i + 1).map(s => `<tr><td class="seed">${s}</td><td><div class="tms">${b.field.filter(t => t.seed === s).map(t => teamBtn(t)).join('')}</div></td></tr>`).join('');
  const confs = Object.entries(b.byConf).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
  const through = dataset.games.at(-1)[0];
  root.innerHTML = `
    <h1>Bracket, if the season ended today</h1>
    <p class="lede">The 68 teams and their seed lines, picked by one published rule: <b>Wins Above Bubble</b>. For every game, how often would a bubble team have won it, against that opponent, in that building? A win adds the rest; a loss takes the chance away. Tap a team for its game-by-game arithmetic.</p>
    <p class="status done">Through ${esc(prettyDate(through))}: ${b.games.toLocaleString()} games between Division I teams · ${b.autoBids} automatic bids, ${b.atLargeBids} at-large · bubble team rated like ${esc(b.bubble.team)} (adjusted net ${signed(b.bubble.adjNet, 1)})</p>
    <h2>Seed lines</h2>
    <table class="tbl lines"><tbody>${linesHtml}</tbody></table>
    <p class="note">“auto” is a conference's automatic bid: its team with the fewest conference losses, ties broken by WAB. The last four at-large teams and the last four automatic bids play in the First Four. Seed lines only: regions, and the committee's rules about rematches and travel, are not modelled.</p>
    <h2>The bubble</h2>
    <div class="bubs">
      ${group('Last four byes', b.lastFourByes, 'In, and not in the First Four.')}
      ${group('Last four in', b.lastFourIn, 'Playing in the First Four.')}
      ${group('First four out', b.firstFourOut, 'The next at-large teams.')}
      ${group('Next four out', b.nextFourOut, '')}
    </div>
    <h2>Bids by conference</h2>
    <p class="confbids">${confs.filter(([, n]) => n > 1).map(([c, n]) => `<span><b>${n}</b> ${esc(c)}</span>`).join('')}<span><b>${confs.filter(([, n]) => n === 1).length}</b> one-bid conferences</span></p>
    <h2>Every team by Wins Above Bubble</h2>
    <div class="controls">
      <input type="search" id="q" placeholder="Search team" value="${esc(ui.q)}" aria-label="Search team">
      <select id="conf" aria-label="Conference"><option value="">All conferences</option>${confOptions()}</select>
    </div>
    <div id="list">${bracketTable(b)}</div>`;
  const redraw = () => { $('#list', root).innerHTML = bracketTable(b); };
  $('#q', root).addEventListener('input', e => { ui.q = e.target.value; redraw(); });
  $('#conf', root).addEventListener('change', e => { ui.conf = e.target.value; redraw(); });
  root.onclick = e => {
    if (e.target.id === 'more') { ui.limit += 100; redraw(); return; }
    const el = e.target.closest('[data-resume]'); if (el) openResume(el.dataset.resume);
  };
}
function openResume(id) {
  const b = getBracket(); const t = b && b.teams.find(x => String(x.id) === String(id)); if (!t) return;
  const where = g => (g.site === 'h' ? 'vs' : g.site === 'a' ? 'at' : 'vs (N)');
  const rows = t.games.map(g => `<tr><td>${esc(where(g))} ${esc(g.opp)} <small>(${signed(g.oppNet, 1)})</small></td>
    <td>${g.won ? 'W' : 'L'} ${g.pts}-${g.oppPts}</td><td>${Math.round(g.p * 100)}%</td>
    <td class="${g.adds >= 0 ? 'pos' : 'neg'}">${signed(g.adds, 2)}</td></tr>`).join('');
  const other = (t.wins ?? 0) + (t.losses ?? 0) - t.games.length;
  $('#sheetBody').innerHTML = `
    <div class="head">${wabChip(t)}<div><h1>${esc(t.name)}</h1>
      <p>${esc(t.conf)} · ${esc(rec(t))}${t.confWins + t.confLosses ? ` · ${t.confWins}-${t.confLosses} in conference` : ''}</p>
      <p>WAB #${t.rank} of ${b.teams.length} · ${t.seed ? `${t.seed} seed, ${t.bid === 'auto' ? 'automatic bid' : 'at-large'}${t.playIn ? ', First Four' : ''}` : 'not in the field'} · power #${t.netRank} (adjusted net ${signed(t.adjNet, 1)})</p></div></div>
    <table class="receipt">
      <thead><tr><th>Game (opponent's adjusted net)</th><th>Result</th><th title="How often a bubble team wins this game">Bubble wins</th><th>Adds</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr class="total"><td colspan="3">Wins Above Bubble (sum of “Adds”)</td><td>${signed(t.wab, 2)}</td></tr></tfoot>
    </table>
    <p class="note">“Bubble wins” is how often a team rated like ${esc(b.bubble.team)} (adjusted net ${signed(b.bubble.adjNet, 1)}, ranked ${b.bubble.rank}th) would win that game: the rating gap over ${GAME.possessions} possessions, ${GAME.homeEdge} points for home court, and a ${BRACKET.marginSd}-point scatter. A win adds 100% minus that; a loss subtracts it. The score does not matter, only who won.${other > 0 ? ` ${other} game${other === 1 ? '' : 's'} against teams outside Division I ${other === 1 ? 'is' : 'are'} not counted.` : ''}</p>`;
  showSheet();
}

// ---------- boot ----------
function render() {
  const r = route(); const root = $('#app');
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.dataset.view === r.view));
  ui.limit = 100;
  clearInterval(liveTimer);
  if (r.view === 'daily') renderDaily(root); else if (r.view === 'teams') renderTeams(root); else if (r.view === 'bracket') renderBracket(root);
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
  if (!dataset.meta.demo && dataset.meta.updatedAt && Date.now() - Date.parse(dataset.meta.updatedAt) > 36 * 3600e3) {
    const b = $('#banner'); b.hidden = false; b.textContent = `Season ratings were last refreshed ${when}. The nightly update has not run since; it is being looked at.`;
  }
  $('#stamp').textContent = `${dataset.meta.seasonLabel || ''} season · updated ${when} · data: ${dataset.meta.demo ? 'demo' : dataset.meta.source}`;
  $('#sheetClose').addEventListener('click', hideSheet);
  $('#sheet').addEventListener('click', e => {
    if (e.target.id === 'sheet') hideSheet();
    const tr = e.target.closest('tr[data-player]'); if (tr) openPlayer(tr.dataset.player);
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hideSheet(); });
  window.addEventListener('popstate', () => { $('#sheet').hidden = true; });
  window.addEventListener('hashchange', () => {
    const r = route();
    if (r.view === 'daily') { if (r.query !== undefined) readDailyQuery(r.query); else ui.dateChosen = false; }
    else { settings = decodeSettings(r.query || encodeSettings(settings)); recompute(); }
    render();
  });
  render();
}
boot();

// A visit from a tagged link in a reply (?r=a1x9k3) is reported once, then the tag is dropped from the
// address so a reload or a shared link does not count again. No personal details are sent.
{
  const tag = new URLSearchParams(location.search).get('r');
  if (tag && /^[ab][0-9a-z]{5}$/.test(tag)) {
    const hit = '/api/hit?r=' + tag;
    if (!(navigator.sendBeacon && navigator.sendBeacon(hit))) fetch(hit, { method: 'POST', keepalive: true }).catch(() => {});
    history.replaceState(history.state, '', location.pathname + location.hash);
  }
}

// Header motto: real reviews from an Atlantic 10 message board, one per visit.
const MOTTOS = [
  'I am the man. You are a pretender to the throne.',
  'Nobody knows about or reads your site because it, like you, is useless. I, on the other hand, matter.',
  'You don\u2019t matter. I do. You are a clown. I am respected.',
];
const mottoEl = document.getElementById('motto');
if (mottoEl) mottoEl.textContent = '\u201C' + MOTTOS[Math.floor(Math.random() * MOTTOS.length)] + '\u201D';
