// Pulls raw stats from the CollegeBasketballData.com API and reduces them to the
// small dataset the formula needs. No rating math happens here.
const BASE = 'https://api.collegebasketballdata.com';
// ESPN's public roster feed, used only to fill in positions the stats API has not tagged yet.
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball';

export function currentSeason(now = new Date()) {
  // Seasons are labelled by the year they end: Nov 2026 - Apr 2027 is 2027.
  return now.getUTCMonth() >= 9 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
}

// A "game day" runs 10:00 UTC to 10:00 UTC (midnight in Hawaii), so a late West Coast or
// Hawaii tip-off still counts toward the evening it was played.
const DAY_SHIFT_MS = 10 * 3600e3;
export const gameDay = when => new Date(new Date(when).getTime() - DAY_SHIFT_MS).toISOString().slice(0, 10);
const addDays = (day, k) => new Date(Date.parse(`${day}T00:00:00Z`) + k * 86400e3).toISOString().slice(0, 10);

async function get(path, params, key, fetchImpl) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null) url.searchParams.set(k, v);
  // The API occasionally answers 502/503/504 for a moment; try up to three times before giving up.
  for (let attempt = 1; ; attempt++) {
    const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
    if (res.ok) return res.json();
    if (attempt >= 3 || ![502, 503, 504].includes(res.status)) throw new Error(`CBBD ${path} -> HTTP ${res.status}`);
    await new Promise(r => setTimeout(r, 1500 * attempt));
  }
}

const n = v => (typeof v === 'number' && isFinite(v) ? v : null);
const r1 = v => (v === null ? null : Math.round(v * 10) / 10);
// A position the formula can use: guard, or forward/center. "ATH", "NA" and blanks are not.
const usable = pos => /[GFC]/i.test(pos || '') && !/^(ATH|NA)$/i.test(pos || '');

export function normalizePlayer(s) {
  const ts = n(s.trueShootingPct);
  return {
    id: s.athleteId, name: s.name, teamId: s.teamId, pos: s.position || '',
    ...(s.athleteSourceId ? { espn: String(s.athleteSourceId) } : {}),   // ESPN's id, for matching live box scores
    g: n(s.games) || 0, gs: n(s.starts) || 0, min: n(s.minutes) || 0,
    pts: n(s.points), reb: n(s.rebounds && s.rebounds.total), ast: n(s.assists), tov: n(s.turnovers),
    stl: n(s.steals), blk: n(s.blocks), usg: n(s.usage), ortg: n(s.offensiveRating), drtg: n(s.defensiveRating),
    // The API has reported TS% both as a fraction and as a percentage; store a fraction.
    ts: ts === null ? null : ts > 1.5 ? ts / 100 : ts,
  };
}

// Conference names the stats API spells in a way nobody uses.
const CONF_NAMES = { Metro: 'MAAC' };
const confName = c => CONF_NAMES[c] || c || '';

export function buildTeams(teamInfo, teamStats, adjusted) {
  const stats = new Map(teamStats.map(t => [t.teamId, t]));
  const adj = new Map(adjusted.map(t => [t.teamId, t]));
  const ids = new Set([...stats.keys(), ...adj.keys()]);
  const info = new Map(teamInfo.map(t => [t.id, t]));
  return [...ids].map(id => {
    const s = stats.get(id), a = adj.get(id), i = info.get(id);
    const adjNet = a ? n(a.netRating) : null;
    return {
      id, espn: i && i.sourceId ? String(i.sourceId) : null,
      name: (i && i.school) || (s && s.team) || (a && a.team) || String(id),
      conf: confName((s && s.conference) || (a && a.conference) || (i && i.conference)),
      color: i && i.primaryColor ? `#${String(i.primaryColor).replace('#', '')}` : null,
      games: s ? n(s.games) || 0 : 0, wins: s ? n(s.wins) : null, losses: s ? n(s.losses) : null,
      adjO: a ? r1(n(a.offensiveRating)) : null, adjD: a ? r1(n(a.defensiveRating)) : null, adjNet: r1(adjNet),
      sos: null,   // filled by scheduleStrength() from the games actually played
    };
  });
}

// Schedule strength: the average adjusted net rating of the Division I opponents a team has
// played, one entry per game. Games against teams outside Division I are left out: the stats
// API's own raw net rating counts them, which made a schedule look weaker for every non-D-I
// blowout on it (see BACKTEST.md). `days` are stored game days ({ lines }); a team with no
// Division I game in them keeps sos = null, which the formula treats as average.
export function scheduleStrength(teams, days) {
  const net = new Map(teams.map(t => [t.id, n(t.adjNet)]));
  const seen = new Set(), sum = new Map(), count = new Map();
  let games = 0;
  for (const day of days || []) for (const l of (day && day.lines) || []) {
    const k = `${l.gameId}:${l.teamId}`;
    if (seen.has(k)) continue;
    seen.add(k); games++;
    const opp = net.get(l.oppId);
    if (opp === null || opp === undefined) continue;
    sum.set(l.teamId, (sum.get(l.teamId) || 0) + opp); count.set(l.teamId, (count.get(l.teamId) || 0) + 1);
  }
  let rated = 0;
  for (const t of teams) {
    const c = count.get(t.id) || 0;
    t.sos = c ? r1(sum.get(t.id) / c) : null;
    if (c) rated++;
  }
  // gamesStored vs gamesPlayed shows at a glance whether any game day is missing from storage.
  return { teams: rated, gamesStored: games, gamesPlayed: teams.reduce((a, t) => a + (t.games || 0), 0) };
}

// Every game between two Division I teams, once: [date, teamA, teamB, siteOfA, ptsA, ptsB, conferenceGame].
// Built from the stored game days; this is what the bracket's Wins Above Bubble is computed from.
export function buildResults(teams, days) {
  const ours = new Set(teams.map(t => t.id)), seen = new Set(), out = [];
  for (const day of days || []) for (const l of (day && day.lines) || []) {
    if (seen.has(l.gameId) || !ours.has(l.teamId) || !ours.has(l.oppId)) continue;
    if (n(l.teamPts) === null || n(l.oppPts) === null || l.teamPts === l.oppPts) continue;
    seen.add(l.gameId);
    out.push([day.date, l.teamId, l.oppId, l.site, l.teamPts, l.oppPts, l.cg ? 1 : 0]);
  }
  return out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

// Fill positions the stats API left blank (mostly players new to their team this season) from
// ESPN team rosters. `known` is a cache of athleteId -> position from earlier nights; a team is
// only re-fetched when it has a player the cache has never seen. Never fatal: on any failure the
// position just stays blank.
export async function fillPositions(players, raw, teamInfo, known, fetchImpl, log = () => {}) {
  const espnAthlete = new Map(raw.map(p => [p.athleteId, String(p.athleteSourceId ?? '')]));
  const espnTeam = new Map(teamInfo.map(t => [t.id, t.sourceId]));
  const cache = { ...known };
  const need = new Set();
  for (const p of players) if (!usable(p.pos) && !(p.id in cache) && espnTeam.get(p.teamId)) need.add(p.teamId);
  let fetched = 0, failed = 0;
  const queue = [...need];
  const worker = async () => {
    for (let teamId = queue.pop(); teamId !== undefined; teamId = queue.pop()) {
      try {
        const res = await fetchImpl(new URL(`${ESPN}/teams/${espnTeam.get(teamId)}/roster`), { headers: { Accept: 'application/json' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const roster = new Map(((await res.json()).athletes || []).map(a => [String(a.id), (a.position && a.position.abbreviation) || '']));
        for (const p of players) if (p.teamId === teamId && !usable(p.pos)) cache[p.id] = roster.get(espnAthlete.get(p.id)) || '';
        fetched++;
      } catch (err) { failed++; }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  let filled = 0;
  for (const p of players) if (!usable(p.pos) && usable(cache[p.id])) { p.pos = cache[p.id]; filled++; }
  const missing = players.filter(p => !usable(p.pos)).length;
  if (fetched || failed) log(`positions: fetched ${fetched} ESPN rosters (${failed} failed), filled ${filled}, still missing ${missing}`);
  return { cache, filled, missing, fetched, failed };
}

// Box-score lines for Division I teams, grouped by game day (newest first).
export function buildDays(boxRows, teamIds, posById) {
  const teamPts = new Map();   // `${gameId}:${teamId}` -> points
  for (const g of boxRows) teamPts.set(`${g.gameId}:${g.teamId}`, (g.players || []).reduce((a, p) => a + (n(p.points) || 0), 0));
  const days = new Map();
  for (const g of boxRows) {
    if (!teamIds.has(g.teamId)) continue;
    const date = gameDay(g.startDate);
    const pts = teamPts.get(`${g.gameId}:${g.teamId}`), oppPts = teamPts.get(`${g.gameId}:${g.opponentId}`) ?? null;
    for (const p of g.players || []) {
      if (!(n(p.minutes) > 0)) continue;
      const fg = p.fieldGoals || {}, tp = p.threePointFieldGoals || {}, ft = p.freeThrows || {}, rb = p.rebounds || {};
      const listed = usable(p.position) ? p.position : '';
      if (!days.has(date)) days.set(date, []);
      days.get(date).push({
        id: p.athleteId, name: p.name, pos: listed || posById.get(p.athleteId) || '', gameId: g.gameId,
        teamId: g.teamId, team: g.team, oppId: g.opponentId, opp: g.opponent,
        site: g.neutralSite ? 'n' : g.isHome ? 'h' : 'a', cg: !!g.conferenceGame, teamPts: pts, oppPts,
        starter: !!p.starter, min: n(p.minutes), pts: n(p.points) || 0,
        fgm: n(fg.made) || 0, fga: n(fg.attempted) || 0, tpm: n(tp.made) || 0, tpa: n(tp.attempted) || 0,
        ftm: n(ft.made) || 0, fta: n(ft.attempted) || 0, orb: n(rb.offensive) || 0, drb: n(rb.defensive) || 0,
        ast: n(p.assists) || 0, stl: n(p.steals) || 0, blk: n(p.blocks) || 0, tov: n(p.turnovers) || 0, pf: n(p.fouls) || 0,
      });
    }
  }
  return [...days.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([date, lines]) => ({ date, games: new Set(lines.map(l => l.gameId)).size, lines }));
}

// Today's schedule with live status, from ESPN's public scoreboard (no key). Used to know when a
// conference's games are finished; box-score lines still come from the stats API.
// teams: the dataset's teams (for mapping ESPN ids to ours). Returns [] on any failure.
export async function fetchSlate(day, teams, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(new URL(`${ESPN}/scoreboard?dates=${day.replace(/-/g, '')}&groups=50&limit=500`), { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ours = new Map(teams.filter(t => t.espn).map(t => [String(t.espn), t.id]));
    return ((await res.json()).events || []).map(e => {
      const c = (e.competitions || [])[0] || {}, type = (e.status && e.status.type) || {};
      const side = ha => { const x = (c.competitors || []).find(k => k.homeAway === ha) || {}; const t = x.team || {};
        return { id: ours.get(String(t.id)) ?? null, name: t.location || t.displayName || '', pts: x.score === undefined || x.score === '' ? null : +x.score }; };
      const state = type.completed ? 'post' : /POSTPONED|CANCEL|FORFEIT/i.test(type.name || '') ? 'off' : type.state === 'in' ? 'in' : type.state === 'post' ? 'off' : 'pre';
      return { id: String(e.id), start: e.date, state, detail: type.shortDetail || '', cg: !!c.conferenceCompetition, home: side('home'), away: side('away') };
    }).filter(g => g.home.id !== null || g.away.id !== null);
  } catch (err) { return []; }
}

// Box-score lines for one game day only (one API call). Used during the evening as games finish.
export async function pullDay({ apiKey, day, teams, players, fetchImpl = fetch }) {
  const box = await get('/games/players', { startDateRange: `${day}T10:00:00Z`, endDateRange: `${addDays(day, 1)}T09:59:59Z` }, apiKey, fetchImpl);
  const built = buildDays(Array.isArray(box) ? box : [], new Set(teams.map(t => t.id)), new Map(players.map(p => [p.id, p.pos])));
  return built.find(d => d.date === day) || { date: day, games: 0, lines: [] };
}

// days: how many game days to pull, ending today. knownPositions: cache from earlier runs.
export async function ingest({ apiKey, season, fetchImpl = fetch, log = () => {}, now = new Date(), days = 3, knownPositions = {} }) {
  if (!apiKey) throw new Error('CBBD_API_KEY is not set');
  season = season || currentSeason(now);
  const [teamInfo, teamStats, adjusted] = await Promise.all([
    get('/teams', { season }, apiKey, fetchImpl),
    get('/stats/team/season', { season }, apiKey, fetchImpl),
    get('/ratings/adjusted', { season }, apiKey, fetchImpl),
  ]);
  let calls = 3;
  let raw = await get('/stats/player/season', { season }, apiKey, fetchImpl); calls++;
  // If the season-wide pull looks capped or thin, pull conference by conference instead.
  const looksCapped = raw.length < 2000 || raw.length % 1000 === 0;
  if (looksCapped) {
    const confs = [...new Set(teamStats.map(t => t.conference).filter(Boolean))];
    log(`player pull returned ${raw.length} rows; refetching ${confs.length} conferences`);
    const seen = new Map(raw.map(p => [`${p.athleteId}:${p.teamId}`, p]));
    for (const conference of confs) {
      const part = await get('/stats/player/season', { season, conference }, apiKey, fetchImpl); calls++;
      for (const p of part) seen.set(`${p.athleteId}:${p.teamId}`, p);
    }
    raw = [...seen.values()];
  }
  // The stats endpoints also return non-Division-I schools that played a D-I team once or twice.
  // They have no conference and no adjusted rating; keep them (and their players) out of the pool.
  const teams = buildTeams(teamInfo, teamStats, adjusted).filter(t => t.conf || t.adjNet !== null);
  const teamIds = new Set(teams.map(t => t.id));
  const kept = raw.filter(p => teamIds.has(p.teamId) && n(p.minutes) > 0);
  const players = kept.map(normalizePlayer);
  if (players.length < 500 || teams.length < 100) {
    throw new Error(`Refusing to publish a thin dataset (${players.length} players, ${teams.length} teams)`);
  }
  const positions = await fillPositions(players, kept, teamInfo, knownPositions, fetchImpl, log);

  // Games through today so far (and a few days before, so late corrections are picked up).
  const today = gameDay(now);
  let dayList = [];
  try {
    const box = await get('/games/players', { startDateRange: `${addDays(today, -Math.max(1, days))}T10:00:00Z`,
      endDateRange: `${addDays(today, 1)}T09:59:59Z` }, apiKey, fetchImpl); calls++;
    dayList = buildDays(Array.isArray(box) ? box : [], teamIds, new Map(players.map(p => [p.id, p.pos])))
      .filter(d => d.date <= today);
  } catch (err) { calls++; log(`box scores failed: ${err.message}`); }

  return {
    meta: { season, seasonLabel: `${season - 1}-${String(season).slice(2)}`, updatedAt: now.toISOString(),
      demo: false, source: 'CollegeBasketballData.com', apiCalls: calls,
      positions: { fromEspn: positions.filled, missing: positions.missing } },
    teams, players,
    daily: dayList[0] || null,          // most recent game day, shipped with the dataset
    days: dayList,                      // every day pulled; the Worker stores these separately
    positionCache: positions.cache,
  };
}

// ---------- live box scores (ESPN's public game summary, no key) ----------
// While a game is being played, and until the stats API has its box score, lines come from
// ESPN's summary for that game. They carry src: 'espn'; a game that is not over yet also
// carries live: 1, and nothing that counts toward the season (percentiles, schedule strength,
// the bracket, the feed) uses a live line.
const normName = s => String(s || '').normalize('NFD').replace(/[^a-zA-Z]/g, '').toLowerCase();

// Lookups from ESPN's ids (or, failing that, team + name) to the dataset's players.
export function playerIndex(players) {
  const byEspn = new Map(), byName = new Map();
  for (const p of players) {
    if (p.espn) byEspn.set(String(p.espn), p);
    byName.set(`${p.teamId}:${normName(p.name)}`, p);
  }
  return { byEspn, byName };
}

// One game's lines from an ESPN summary. game: its entry in the slate (fetchSlate).
export function espnLines(summary, game, teams, index) {
  const ours = new Map(teams.filter(t => t.espn).map(t => [String(t.espn), t]));
  const comp = ((summary.header || {}).competitions || [])[0] || {};
  const done = !!(comp.status && comp.status.type && comp.status.type.completed);
  const sides = (comp.competitors || []).map(c => ({ espn: String(c.id), home: c.homeAway === 'home', pts: c.score === undefined || c.score === '' ? null : +c.score }));
  const out = [];
  for (const block of ((summary.boxscore || {}).players) || []) {
    const espnId = String((block.team || {}).id), team = ours.get(espnId);
    if (!team) continue;                                   // not a Division I team
    const me = sides.find(s => s.espn === espnId), them = sides.find(s => s.espn !== espnId);
    if (!me || !them) continue;
    const opp = ours.get(them.espn);
    const oppName = opp ? opp.name : (me.home ? game.away.name : game.home.name) || '';
    const st = (block.statistics || [])[0] || {};
    const col = Object.fromEntries((st.keys || []).map((k, i) => [k, i]));
    for (const a of st.athletes || []) {
      if (a.didNotPlay || !a.stats || !a.stats.length) continue;
      const v = k => { const x = a.stats[col[k]]; return x === undefined ? 0 : +x || 0; };
      const pair = k => { const [m, t] = String(a.stats[col[k]] ?? '').split('-'); return [+m || 0, +t || 0]; };
      const min = v('minutes');
      if (!(min > 0)) continue;
      const [fgm, fga] = pair('fieldGoalsMade-fieldGoalsAttempted');
      const [tpm, tpa] = pair('threePointFieldGoalsMade-threePointFieldGoalsAttempted');
      const [ftm, fta] = pair('freeThrowsMade-freeThrowsAttempted');
      const ath = a.athlete || {};
      const known = index.byEspn.get(String(ath.id)) || index.byName.get(`${team.id}:${normName(ath.displayName)}`);
      const listed = ath.position && usable(ath.position.abbreviation) ? ath.position.abbreviation : '';
      const line = {
        id: known ? known.id : `e${ath.id}`, name: ath.displayName || (known && known.name) || '', pos: listed || (known && known.pos) || '',
        gameId: `e${game.id}`, teamId: team.id, team: team.name, oppId: opp ? opp.id : `e${them.espn}`, opp: oppName,
        site: comp.neutralSite ? 'n' : me.home ? 'h' : 'a', cg: !!game.cg, teamPts: me.pts, oppPts: them.pts,
        starter: !!a.starter, min, pts: v('points'), fgm, fga, tpm, tpa, ftm, fta,
        orb: v('offensiveRebounds'), drb: v('defensiveRebounds'), ast: v('assists'), stl: v('steals'), blk: v('blocks'),
        tov: v('turnovers'), pf: v('fouls'), src: 'espn',
      };
      if (!done) line.live = 1;
      out.push(line);
    }
  }
  return out;
}

export async function fetchSummary(gameId, fetchImpl = fetch) {
  const res = await fetchImpl(new URL(`${ESPN}/summary?event=${gameId}`), { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`ESPN summary ${gameId} -> HTTP ${res.status}`);
  return res.json();
}

// Which games the stats API's lines already cover: a game is its two teams.
const pairKey = (a, b) => `${a}:${b}`;
export function coveredBy(lines, game, teams) {
  const ours = new Set(teams.map(t => t.id));
  const h = game.home.id, a = game.away.id;
  if (h !== null && a !== null) return lines.some(l => (l.teamId === h && l.oppId === a) || (l.teamId === a && l.oppId === h));
  const t = h !== null ? h : a;
  return lines.some(l => l.teamId === t && !ours.has(l.oppId));
}

const POST_RETRY_MS = 3 * 60e3;
// Which games to read from ESPN on this check, most overdue first, at most `max`:
// every game in progress, and every finished game that has no final lines yet.
// fetched: { [game id]: time of the last read }.
export function liveGames(slate, lines, teams, fetched = {}, max = 30, now = 0) {
  const official = lines.filter(l => l.src !== 'espn');
  const espnFinal = new Set(lines.filter(l => l.src === 'espn' && !l.live).map(l => l.gameId));
  // A finished game ESPN has no final box score for is asked about again every few minutes, not every check.
  const want = slate.filter(g => g.state === 'in'
    || (g.state === 'post' && !espnFinal.has(`e${g.id}`) && !coveredBy(official, g, teams)
      && !(now && fetched[g.id] && now - fetched[g.id] < POST_RETRY_MS)));
  // Finished games first (one read makes them final), then whichever was read longest ago.
  return want.sort((x, y) => (x.state === 'post' ? 0 : 1) - (y.state === 'post' ? 0 : 1) || (fetched[x.id] || 0) - (fetched[y.id] || 0)).slice(0, max);
}

// Put the pieces of a day together: the stats API's lines win for every game they cover,
// ESPN's lines fill in the rest. fresh: { [game id]: lines just read from ESPN }.
export function mergeLines(official, espn, fresh, slate, teams) {
  const byGame = new Map();
  for (const l of espn) { if (!byGame.has(l.gameId)) byGame.set(l.gameId, []); byGame.get(l.gameId).push(l); }
  for (const [id, lines] of Object.entries(fresh)) if (lines.length) byGame.set(`e${id}`, lines);
  const games = new Map(slate.map(g => [`e${g.id}`, g]));
  const out = [...official];
  for (const [gameId, lines] of byGame) {
    const g = games.get(gameId);
    if (!g || g.state === 'off' || coveredBy(official, g, teams)) continue;
    out.push(...lines);
  }
  return out;
}

// When the next check has anything to do: now if a game is on or a finished game is waiting,
// otherwise shortly before the next tip-off (and at least every 20 minutes, in case of changes).
export function nextCheck(slate, pending, now) {
  if (pending || slate.some(g => g.state === 'in')) return now;
  const starts = slate.filter(g => g.state === 'pre').map(g => Date.parse(g.start)).filter(t => isFinite(t));
  const next = starts.length ? Math.min(...starts) - 2 * 60e3 : Infinity;
  return Math.max(now, Math.min(next, now + 20 * 60e3));
}
