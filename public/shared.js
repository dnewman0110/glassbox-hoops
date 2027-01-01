// Small helpers used by both the site and the Worker. No rating math here (that is formula.js).

// "A-10", "a10", "Atlantic 10" -> one key, so links and API queries can be typed loosely.
export const confKey = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIASES = {
  mwc: 'mountainwest', mw: 'mountainwest', mtnwest: 'mountainwest', atlantic10: 'a10', atlanticten: 'a10',
  b1g: 'bigten', big10: 'bigten', b10: 'bigten', b12: 'big12', bigxii: 'big12', be: 'bigeast',
  aac: 'american', theamerican: 'american', americaeast: 'ameast', ae: 'ameast', sbc: 'sunbelt',
  conferenceusa: 'cusa', missourivalley: 'mvc', valley: 'mvc', westcoast: 'wcc', southern: 'socon',
  northeast: 'nec', ohiovalley: 'ovc', coastal: 'caa', colonial: 'caa', midamerican: 'mac',
  atlanticsun: 'asun', ivyleague: 'ivy', patriotleague: 'patriot', horizonleague: 'horizon',
  summitleague: 'summit', unitedathletic: 'uac', pac12conference: 'pac12',
  metro: 'maac', metroatlantic: 'maac', metroatlanticathletic: 'maac',   // the stats API calls the MAAC "Metro"; old links still work
};
// input: "a10,mwc,big east" or an array. Returns the matching conference names as the data spells them.
export function resolveConfs(input, teams) {
  const names = [...new Set(teams.map(t => t.conf).filter(Boolean))];
  const byKey = new Map(names.map(n => [confKey(n), n]));
  const parts = (Array.isArray(input) ? input : String(input || '').split(/[,+|]/)).map(confKey).filter(Boolean);
  return [...new Set(parts.map(k => byKey.get(ALIASES[k] || k)).filter(Boolean))];
}

// How much of a day's schedule is finished, for all of Division I or for some conferences.
// day.slate is the schedule with live status; days stored before that existed count as complete.
export function dayStatus(day, teams, confs = [], confGamesOnly = false) {
  if (!day || !day.slate) return { known: false, total: day ? day.games : 0, final: day ? day.games : 0, live: 0, complete: true, games: [] };
  const conf = new Map(teams.map(t => [t.id, t.conf]));
  const want = new Set(confs);
  const games = day.slate.filter(g => g.state !== 'off' && (!confGamesOnly || g.cg)
    && (!want.size || want.has(conf.get(g.home.id)) || want.has(conf.get(g.away.id))));
  const final = games.filter(g => g.state === 'post').length, live = games.filter(g => g.state === 'in').length;
  return { known: true, total: games.length, final, live, complete: games.length > 0 && final === games.length, games };
}

// When each game was first seen final and first had box-score lines, so the delay between the two
// is on record. `timing` is { [game id]: { final, lines } } (ISO times) and is updated in place.
// Times are when a check noticed, so they are only as fine as the gap between checks.
export function trackTiming(timing, slate, lines, teams, nowIso) {
  const ours = new Set(teams.map(t => t.id));
  const have = new Set(), vsOutsider = new Set();
  for (const l of lines || []) { have.add(`${l.teamId}:${l.oppId}`); if (!ours.has(l.oppId)) vsOutsider.add(l.teamId); }
  for (const g of slate || []) {
    if (g.state !== 'post') continue;
    const t = (timing[g.id] ||= { name: `${g.away.name} @ ${g.home.name}` });
    if (!t.final) t.final = nowIso;
    const h = g.home.id, a = g.away.id;
    const hasLines = h !== null && a !== null ? have.has(`${h}:${a}`) || have.has(`${a}:${h}`) : vsOutsider.has(h !== null ? h : a);
    if (hasLines && !t.lines) t.lines = nowIso;
  }
  return timing;
}

// Season percentile of a Game rating: the share of that conference's performances this
// season (players with 10+ minutes) that it beats. 95 means better than 95% of them.
export const PCT_MIN_MINUTES = 10;
export function buildDist(ratedLines) {
  const byConf = {};
  for (const l of ratedLines) {
    if (l.conf && (l.min || 0) >= PCT_MIN_MINUTES) (byConf[l.conf] ||= []).push(Math.round(l.rating * 10) / 10);
  }
  for (const k of Object.keys(byConf)) byConf[k].sort((a, b) => a - b);
  return byConf;
}
export function percentile(sorted, rating) {
  if (!sorted || !sorted.length) return null;
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < rating) lo = mid + 1; else hi = mid; }
  return Math.floor((100 * lo) / sorted.length); // share strictly below
}

export function filterLines(rows, confs = [], confGamesOnly = false) {
  const want = new Set(confs);
  return rows.filter(l => (!want.size || want.has(l.conf)) && (!confGamesOnly || l.cg));
}

export const prettyDay = iso => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
export const confLabel = confs => (confs.length ? `the ${confs.join(', ').replace(/, ([^,]*)$/, ' and $1')}` : 'Division I');
export const lineResult = l => {
  const where = l.site === 'h' ? 'vs' : l.site === 'a' ? 'at' : 'vs (N)';
  // A game still being played has a score but no winner yet.
  const score = l.oppPts === null || l.oppPts === undefined ? '' : `${l.live ? '' : l.teamPts > l.oppPts ? 'W ' : 'L '}${l.teamPts}-${l.oppPts} `;
  return `${score}${where} ${l.opp}`;
};
const statLine = l => [`${l.pts} pts`, `${l.reb} reb`, `${l.ast} ast`, l.stl >= 3 ? `${l.stl} stl` : '', l.blk >= 3 ? `${l.blk} blk` : ''].filter(Boolean).join(', ');

// Plain text, ready to paste: "Top performers in the A-10, Wed, Dec 31" and a numbered list.
export function performersText(rows, { date, confs = [], n = 10, url = '', relative = '' } = {}) {
  const head = `${relative ? relative + "'s top" : 'Top'} performers in ${confLabel(confs)} (${prettyDay(date)})`;
  const list = rows.slice(0, n).map((l, i) => `${i + 1}. ${l.name}, ${l.team} - ${statLine(l)}, ${lineResult(l)} (Game rating ${l.rating})`);
  return [head, ...list, url].filter(Boolean).join('\n');
}
