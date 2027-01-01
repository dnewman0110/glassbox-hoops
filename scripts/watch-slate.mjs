// Watches one game day from outside: ESPN's scoreboard against what the live site is serving.
// For every game it records when ESPN called it final, when the site's schedule showed it final,
// and when the site had box-score lines for it. When a conference's games are all final and all
// have lines, it prints a paste-ready list (trimmed to fit a 280-character post).
//
//   node scripts/watch-slate.mjs                     today's game day, until everything is in
//   node scripts/watch-slate.mjs --until event       stop at the next conference that becomes ready (or a problem)
//   node scripts/watch-slate.mjs --day 2027-01-01 --interval 60 --hours 9 --dir some/folder
//
// State is kept in <dir>/watch-<day>.json so a restarted watcher carries on; the log is <dir>/watch-<day>.log.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fetchSlate, gameDay } from '../src/ingest.js';
import { rateDay } from '../public/formula.js';
import { confLabel, dayStatus, filterLines, lineResult, prettyDay } from '../public/shared.js';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const SITE = arg('site', 'https://glassboxhoops.com');
const day = arg('day', gameDay(new Date()));
const interval = +arg('interval', 60) * 1000;
const until = arg('until', 'done');
const deadline = Date.now() + +arg('hours', 10) * 3600e3;
const LAG_MIN = +arg('lag', 50);                    // minutes after ESPN's final before missing lines count as a problem
const dir = arg('dir', '.');
if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
const stateFile = join(dir, `watch-${day}.json`), logFile = join(dir, `watch-${day}.log`);
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { games: {}, ready: {}, flagged: {}, polls: 0 };

const hhmm = t => new Date(t).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
const log = msg => { const line = `${hhmm(Date.now())}  ${msg}`; console.log(line); appendFileSync(logFile, line + '\n'); };
const mins = (a, b) => (a && b ? Math.round((b - a) / 60e3) : null);

// As many numbered lines as fit in one post. A link counts as 23 characters on X.
export function postText(rows, { date, confs = [], url = '', limit = 280 } = {}) {
  const head = `Top performers in ${confLabel(confs)} (${prettyDay(date)})`;
  const stat = l => [`${l.pts} pts`, `${l.reb} reb`, `${l.ast} ast`].join(', ');
  let text = head, n = 0;
  for (const l of rows) {
    const next = `${text}\n${n + 1}. ${l.name}, ${l.team} - ${stat(l)} (${l.rating})`;
    if (next.length + (url ? 24 : 0) > limit) break;
    text = next; n++;
  }
  return url ? `${text}\n${url}` : text;
}

async function getJson(url) {
  try { const r = await fetch(url, { headers: { Accept: 'application/json' } }); return r.ok ? await r.json() : null; } catch { return null; }
}

const dataset = await getJson(`${SITE}/api/dataset`);
if (!dataset) { console.error('could not load the dataset from the site'); process.exit(2); }
const teams = dataset.teams, teamById = new Map(teams.map(t => [t.id, t]));
const confOf = id => (teamById.get(id) || {}).conf || '';
log(`watching ${day} on ${SITE} every ${interval / 1000}s (stop: ${until})`);

let events = 0;
for (;;) {
  const now = Date.now();
  const [espn, site] = await Promise.all([fetchSlate(day, teams), getJson(`${SITE}/api/daily?raw=1&date=${day}&t=${now}`)]);
  state.polls++;
  const siteSlate = new Map(((site && site.slate) || []).map(g => [g.id, g]));
  const haveLines = new Set(((site && site.lines) || []).map(l => `${l.teamId}:${l.oppId}`));
  // A game has lines when either Division I side has a line against the other (or, for a non-D-I opponent, against a team we do not carry).
  const linesFor = g => [[g.home.id, g.away.id], [g.away.id, g.home.id]].some(([a, b]) => a !== null && (b !== null ? haveLines.has(`${a}:${b}`) : [...haveLines].some(k => k.startsWith(`${a}:`) && !teamById.has(+k.split(':')[1]))));

  if (!espn.length) log('ESPN scoreboard returned nothing this poll');
  for (const g of espn) {
    const name = `${g.away.name} @ ${g.home.name}`;
    const s = (state.games[g.id] ||= { name, confs: [...new Set([confOf(g.home.id), confOf(g.away.id)].filter(Boolean))] });
    if (g.state !== s.espn) {
      if (g.state === 'in' && !s.tip) { s.tip = now; log(`TIP     ${name}`); }
      if (g.state === 'post' && !s.espnFinal) { s.espnFinal = now; s.score = `${g.away.pts}-${g.home.pts}`; log(`FINAL   ${name} ${s.score} (ESPN)`); }
      if (g.state === 'off') log(`OFF     ${name} (${g.detail})`);
      s.espn = g.state;
    }
    const sg = siteSlate.get(g.id);
    if (sg && sg.state === 'post' && !s.siteFinal) { s.siteFinal = now; log(`SITE    ${name} shown final on the site${s.espnFinal ? `, ${mins(s.espnFinal, now)} min after ESPN` : ''}`); }
    if (g.state === 'post' && !s.siteLines && linesFor(g)) { s.siteLines = now; log(`LINES   ${name} box score on the site${s.espnFinal ? `, ${mins(s.espnFinal, now)} min after ESPN` : ''}`); }
    if (s.espnFinal && !s.siteLines && !state.flagged[g.id] && now - s.espnFinal > LAG_MIN * 60e3) {
      state.flagged[g.id] = now; events++; log(`PROBLEM ${name}: final on ESPN ${mins(s.espnFinal, now)} min ago, still no lines on the site`);
    }
  }

  // A conference (or all of Division I) is ready when every one of its games is final on the site and has lines.
  const played = Object.values(state.games).filter(s => s.espn !== 'off');
  const groups = [...new Set(played.flatMap(s => s.confs))].map(c => [c, [c]]).concat([['Division I', []]]);
  for (const [label, confs] of groups) {
    if (state.ready[label] || !site || !site.slate) continue;
    const mine = played.filter(s => !confs.length || s.confs.includes(confs[0]));
    const st = dayStatus(site, teams, confs);
    if (!mine.length || !st.complete || !mine.every(s => s.siteLines)) continue;
    state.ready[label] = now; events++;
    const rows = filterLines(rateDay(site, teams), confs);
    const url = `${SITE}/#/daily?d=${day}${confs.length ? '&c=' + encodeURIComponent(confs.join(',')) : ''}`;
    const lastFinal = Math.max(...mine.map(s => s.espnFinal || 0));
    log(`READY   ${label}: ${mine.length} game${mine.length === 1 ? '' : 's'} final with lines${lastFinal ? `, ${mins(lastFinal, now)} min after the last one ended on ESPN` : ''}`);
    const block = `\n----- ${label} (${postText(rows, { date: day, confs }).length + 24} characters as X counts them) -----\n${postText(rows, { date: day, confs, url })}\n-----\n`
      + rows.slice(0, 10).map((l, i) => `   ${i + 1}. ${l.name}, ${l.team} (${l.conf}) ${l.min} min, ${l.pts} pts, ${l.reb} reb, ${l.ast} ast, ${lineResult(l)} - Game rating ${l.rating}`).join('\n') + '\n';
    console.log(block); appendFileSync(logFile, block);
  }
  writeFileSync(stateFile, JSON.stringify(state, null, 1));

  const allIn = played.length > 0 && state.ready['Division I'];
  if (allIn || now > deadline || (until === 'event' && events > 0)) {
    if (allIn || now > deadline) {
      log(allIn ? 'everything is final and on the site' : 'stopping: time limit reached');
      const rowsOut = played.map(s => `   ${s.name.padEnd(44)} ${s.score || ''}`.padEnd(58) + `ESPN final ${s.espnFinal ? hhmm(s.espnFinal) : '  -  '}  site final ${s.siteFinal ? `+${mins(s.espnFinal, s.siteFinal)}` : '-'}  lines ${s.siteLines ? `+${mins(s.espnFinal, s.siteLines)}` : '-'} min`);
      const lags = played.map(s => mins(s.espnFinal, s.siteLines)).filter(v => v !== null).sort((a, b) => a - b);
      const summary = `\nSummary for ${day}: ${played.length} games, ${state.polls} polls.\n${rowsOut.join('\n')}\n`
        + (lags.length ? `   ESPN final -> lines on the site: median ${lags[lags.length >> 1]} min, fastest ${lags[0]}, slowest ${lags.at(-1)}\n` : '');
      console.log(summary); appendFileSync(logFile, summary);
    }
    break;
  }
  await new Promise(r => setTimeout(r, interval));
}
