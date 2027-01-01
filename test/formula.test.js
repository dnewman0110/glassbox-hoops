import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { computeRatings, computeBracket, winChance, BRACKET, COMPONENTS, DEFAULTS, GAME, gameRating, rateDay, rawComponents } from '../public/formula.js';
import { normalizePlayer, buildTeams, buildDays, fetchSlate, fillPositions, gameDay, ingest, currentSeason, scheduleStrength, buildResults } from '../src/ingest.js';
import { confKey, dayStatus, filterLines, performersText, resolveConfs, trackTiming } from '../public/shared.js';

const demo = JSON.parse(readFileSync(new URL('../public/demo-dataset.json', import.meta.url)));

test('default weights sum to 100', () => {
  assert.equal(COMPONENTS.reduce((a, c) => a + c.weight, 0), 100);
});

test('ratings stay on the 20-99 scale, centred near 65 for the pool', () => {
  const r = computeRatings(demo);
  assert.ok(r.players.every(p => p.ovr >= 20 && p.ovr <= 99));
  const pool = r.players.filter(p => p.qualified).map(p => p.ovr);
  const mean = pool.reduce((a, b) => a + b, 0) / pool.length;
  assert.ok(Math.abs(mean - 65) < 1.5, `pool mean ${mean}`);
});

test('a rating can be rebuilt by hand from its published breakdown', () => {
  const r = computeRatings(demo);
  const p = r.players[40];
  const composite = COMPONENTS.reduce((a, c) => a + (DEFAULTS.weights[c.key] / 100) * p.z[c.key], 0);
  assert.ok(Math.abs(composite - p.composite) < 1e-9);
  const rel = p.mpg / (p.mpg + DEFAULTS.minutesK);
  const adjusted = rel * composite + (1 - rel) * DEFAULTS.replacement;
  const Z = (adjusted - r.adjDist.mean) / r.adjDist.sd;
  const ovr = Math.max(20, Math.min(99, 65 + 11 * Z));
  assert.ok(Math.abs(ovr - p.ovr) < 0.2, `${ovr} vs ${p.ovr}`);   // mpg is shown rounded to 0.1
});

test('weights matter: zeroing everything but rebounding ranks by rebounding', () => {
  const weights = Object.fromEntries(COMPONENTS.map(c => [c.key, c.key === 'reb' ? 100 : 0]));
  const r = computeRatings(demo, { weights, minutesK: 0, positionRelative: [] });
  const top = r.players.slice(0, 50);
  const dRank = [...r.players].sort((a, b) => b.raw.reb - a.raw.reb).slice(0, 200).map(p => p.id);
  assert.ok(top.every(p => dRank.includes(p.id)));
});

test('lower defensive rating scores higher', () => {
  const t = { id: 1, name: 'T', conf: 'C', games: 10, adjNet: 0, sos: 0 };
  const base = { teamId: 1, pos: 'G', g: 10, min: 300, pts: 100, reb: 40, ast: 20, tov: 15, stl: 10, blk: 5, usg: 20, ortg: 105, ts: 0.55 };
  const players = Array.from({ length: 40 }, (_, i) => ({ ...base, id: i, name: `p${i}`, drtg: 90 + i }));
  const r = computeRatings({ teams: [t], players });
  assert.equal(r.players[0].id, 0);
  assert.equal(r.players.at(-1).id, 39);
});

test('missing stats are neutral, not fatal', () => {
  const d = structuredClone(demo);
  Object.assign(d.players[0], { ortg: null, drtg: undefined, ts: NaN });
  const r = computeRatings(d);
  const p = r.players.find(x => x.id === d.players[0].id);
  assert.equal(p.z.off, 0); assert.equal(p.z.def, 0); assert.equal(p.z.ts, 0);
  assert.ok(isFinite(p.ovr));
});

test('team blend falls back to roster only when no adjusted ratings exist', () => {
  const d = structuredClone(demo);
  d.teams.forEach(t => { t.adjNet = null; });
  const r = computeRatings(d);
  assert.equal(r.teamDist.resultsUsed, false);
  assert.ok(r.teams.every(t => isFinite(t.ovr)));
});

test('per-40 and playmaking formulas', () => {
  const c = rawComponents({ min: 200, reb: 50, stl: 10, blk: 5, ast: 15, tov: 5, usg: 25, ortg: 110 }, { sos: 2.5 });
  assert.equal(c.reb, 10); assert.equal(c.stk, 3); assert.equal(c.ato, 2); assert.equal(c.sos, 2.5);
  assert.equal(c.off, 5);   // 25 × (110 − 90) ÷ 100
});

// ---- ingest, against payloads shaped like the CBBD OpenAPI schemas ----
const apiPlayer = (i, teamId) => ({ season: 2027, seasonLabel: '20262027', teamId, team: `T${teamId}`, conference: 'X',
  athleteId: i, athleteSourceId: String(i), name: `P${i}`, position: 'G', games: 12, starts: 12, minutes: 360,
  points: 180, turnovers: 24, fouls: 20, assists: 40, steals: 15, blocks: 3, usage: 22.1, offensiveRating: 110.2,
  defensiveRating: 101.3, netRating: 8.9, PORPAG: 2.1, effectiveFieldGoalPct: 52.1, trueShootingPct: 56.4,
  assistsTurnoverRatio: 1.67, freeThrowRate: 30, offensiveReboundPct: 3.1,
  fieldGoals: { pct: 45, attempted: 130, made: 58 }, rebounds: { total: 48, defensive: 40, offensive: 8 },
  winShares: { totalPer40: 0.15, total: 1.4, defensive: 0.5, offensive: 0.9 } });

test('normalizePlayer maps API fields and converts TS% to a fraction', () => {
  const p = normalizePlayer(apiPlayer(7, 3));
  assert.deepEqual([p.id, p.teamId, p.min, p.reb, p.ortg, p.drtg, p.usg], [7, 3, 360, 48, 110.2, 101.3, 22.1]);
  assert.ok(Math.abs(p.ts - 0.564) < 1e-9);
  assert.ok(Math.abs(normalizePlayer({ ...apiPlayer(1, 1), trueShootingPct: 0.564 }).ts - 0.564) < 1e-9);
});

test('buildTeams maps the API team fields; schedule strength is left for scheduleStrength', () => {
  const [t] = buildTeams(
    [{ id: 3, school: 'Alpha', primaryColor: '112233' }],
    [{ teamId: 3, team: 'Alpha', conference: 'X', games: 12, wins: 9, losses: 3, teamStats: { rating: 112 }, opponentStats: { rating: 100 } }],
    [{ teamId: 3, team: 'Alpha', conference: 'X', offensiveRating: 115, defensiveRating: 98, netRating: 17 }]);
  assert.deepEqual([t.name, t.games, t.adjNet, t.sos, t.color], ['Alpha', 12, 17, null, '#112233']);
});

test('the stats API\'s "Metro" is shown as the MAAC, and old links to it still resolve', () => {
  const [t] = buildTeams([{ id: 5, school: 'Siena' }], [{ teamId: 5, team: 'Siena', conference: 'Metro', games: 1 }], []);
  assert.equal(t.conf, 'MAAC');
  assert.deepEqual(resolveConfs('metro+maac+Metro Atlantic', [t]), ['MAAC']);
});

test('schedule strength: average adjusted net of Division I opponents, one entry per game, non-D-I games left out', () => {
  const teams = [{ id: 1, games: 4, adjNet: 10 }, { id: 2, games: 2, adjNet: 20 }, { id: 3, games: 2, adjNet: -8 }, { id: 4, games: 0, adjNet: 0 }];
  const l = (gameId, teamId, oppId) => ({ gameId, teamId, oppId });
  const days = [
    { lines: [l(50, 1, 2), l(50, 1, 2), l(50, 2, 1), l(51, 3, 999)] },          // two lines from one game count once; 999 is not Division I
    { lines: [l(52, 1, 3), l(52, 3, 1), l(53, 1, 999), l(54, 1, 2), l(54, 2, 1)] },
  ];
  const cover = scheduleStrength(teams, days);
  // Team 1 played 20, -8, 20 and a non-D-I team: (20 - 8 + 20) / 3, not dragged down by the fourth game.
  assert.deepEqual(teams.map(t => t.sos), [10.7, 10, 10, null]);
  assert.deepEqual(cover, { teams: 3, gamesStored: 8, gamesPlayed: 8 });
  // No stored games at all: everything stays null, which computeRatings scores as average (z = 0).
  const bare = [{ id: 1, games: 3, adjNet: 5, sos: 4 }];
  scheduleStrength(bare, []);
  assert.equal(bare[0].sos, null);
});

test('ingest: sends the bearer key, falls back to per-conference pulls when capped', async () => {
  const teams = Array.from({ length: 120 }, (_, i) => i + 1);
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(url.pathname + url.search);
    assert.equal(init.headers.Authorization, 'Bearer k');
    const conf = url.searchParams.get('conference');
    let body;
    if (url.pathname === '/teams') body = teams.map(id => ({ id, school: `T${id}` }));
    else if (url.pathname === '/stats/team/season') body = teams.map(id => ({ teamId: id, team: `T${id}`, conference: id % 2 ? 'X' : 'Y', games: 12, wins: 6, losses: 6, teamStats: { rating: 105 }, opponentStats: { rating: 104 } }));
    else if (url.pathname === '/ratings/adjusted') body = teams.map(id => ({ teamId: id, team: `T${id}`, conference: 'X', offensiveRating: 106, defensiveRating: 104, netRating: 2 }));
    else if (url.pathname === '/games/players') body = [];
    else if (!conf) body = Array.from({ length: 1000 }, (_, i) => apiPlayer(i, (i % 120) + 1));          // capped
    else body = Array.from({ length: 700 }, (_, i) => apiPlayer((conf === 'X' ? 0 : 5000) + i, (i % 120) + 1));
    return { ok: true, json: async () => body };
  };
  const d = await ingest({ apiKey: 'k', season: 2027, fetchImpl });
  assert.equal(d.meta.apiCalls, 7);   // 3 team pulls + capped player pull + 2 conferences + box scores
  assert.equal(d.players.length, 1700);   // 1000 + 700 new from Y (X overlaps the first pull)
  assert.equal(d.teams.length, 120);
  assert.equal(d.meta.seasonLabel, '2026-27');
  assert.ok(computeRatings(d).players.length === 1700);
});

test('ingest drops non-Division-I teams (no conference, no adjusted rating) and their players', async () => {
  const d1 = Array.from({ length: 120 }, (_, i) => i + 1), nonD1 = Array.from({ length: 50 }, (_, i) => i + 1001);
  const fetchImpl = async url => {
    let body;
    if (url.pathname === '/teams') body = [...d1, ...nonD1].map(id => ({ id, school: `T${id}` }));
    else if (url.pathname === '/stats/team/season') body = [
      ...d1.map(id => ({ teamId: id, team: `T${id}`, conference: 'X', games: 12, wins: 6, losses: 6, teamStats: { rating: 105 }, opponentStats: { rating: 104 } })),
      ...nonD1.map(id => ({ teamId: id, team: `T${id}`, conference: null, games: 1, wins: 0, losses: 1, teamStats: { rating: 80 }, opponentStats: { rating: 120 } }))];
    else if (url.pathname === '/ratings/adjusted') body = d1.map(id => ({ teamId: id, team: `T${id}`, conference: 'X', offensiveRating: 106, defensiveRating: 104, netRating: 2 }));
    else if (url.pathname === '/games/players') body = [];
    else body = [...Array.from({ length: 2400 }, (_, i) => apiPlayer(i, (i % 120) + 1)),
      ...Array.from({ length: 501 }, (_, i) => apiPlayer(9000 + i, 1001 + (i % 50)))];
    return { ok: true, json: async () => body };
  };
  const d = await ingest({ apiKey: 'k', season: 2027, fetchImpl });
  assert.equal(d.teams.length, 120);
  assert.equal(d.players.length, 2400);
  assert.ok(d.players.every(p => p.teamId <= 120));
});

test('a momentary 502 from the stats API is retried; a 401 is not', async () => {
  const ids = Array.from({ length: 120 }, (_, i) => i + 1); let teamCalls = 0;
  const fetchImpl = async url => {
    if (url.pathname === '/teams' && ++teamCalls === 1) return { ok: false, status: 502 };
    let body = [];
    if (url.pathname === '/teams') body = ids.map(id => ({ id, school: `T${id}` }));
    else if (url.pathname === '/stats/team/season') body = ids.map(id => ({ teamId: id, team: `T${id}`, conference: 'X', games: 12, teamStats: { rating: 105 }, opponentStats: { rating: 104 } }));
    else if (url.pathname === '/stats/player/season') body = Array.from({ length: 2400 }, (_, i) => apiPlayer(i, (i % 120) + 1));
    return { ok: true, json: async () => body };
  };
  const d = await ingest({ apiKey: 'k', season: 2027, fetchImpl });
  assert.equal(teamCalls, 2); assert.equal(d.teams.length, 120);
  let n = 0;
  await assert.rejects(ingest({ apiKey: 'k', season: 2027, fetchImpl: async () => { n++; return { ok: false, status: 401 }; } }), /HTTP 401/);
  assert.equal(n, 3);   // the three parallel team pulls, one attempt each
});

test('ingest refuses to publish a thin dataset', async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => [] });
  await assert.rejects(ingest({ apiKey: 'k', season: 2027, fetchImpl }), /thin dataset/);
});

test('season rolls over in October', () => {
  assert.equal(currentSeason(new Date('2026-12-31T00:00:00Z')), 2027);
  assert.equal(currentSeason(new Date('2027-03-15T00:00:00Z')), 2027);
  assert.equal(currentSeason(new Date('2027-10-02T00:00:00Z')), 2028);
});

test('position-relative comparison: same rebounding, guard scores higher than a big', () => {
  const t = { id: 1, name: 'T', conf: 'C', games: 10, adjNet: 0, sos: 0 };
  const mk = (i, pos, reb) => ({ id: i, name: `p${i}`, teamId: 1, pos, g: 10, min: 300, pts: 100, reb, ast: 20, tov: 15, stl: 10, blk: 5, usg: 20, ortg: 105, drtg: 100, ts: 0.55 });
  const players = [...Array.from({ length: 40 }, (_, i) => mk(i, 'G', 20 + (i % 5) * 4)), ...Array.from({ length: 40 }, (_, i) => mk(100 + i, 'F', 50 + (i % 5) * 6))];
  players.push(mk(900, 'G', 60), mk(901, 'F', 60));
  const r = computeRatings({ teams: [t], players });
  const g = r.players.find(p => p.id === 900), f = r.players.find(p => p.id === 901);
  assert.ok(g.z.reb > f.z.reb && g.ovr > f.ovr);
  const flat = computeRatings({ teams: [t], players }, { positionRelative: [] });
  assert.equal(flat.players.find(p => p.id === 900).z.reb, flat.players.find(p => p.id === 901).z.reb);
});

// ---- single-game ratings ----
const boxLine = (o = {}) => ({ athleteId: 1, athleteSourceId: '9001', name: 'A Guard', position: 'G', starter: true, minutes: 30, points: 20,
  turnovers: 2, fouls: 3, assists: 5, steals: 1, blocks: 1, fieldGoals: { made: 7, attempted: 15 }, threePointFieldGoals: { made: 2, attempted: 6 },
  freeThrows: { made: 4, attempted: 5 }, rebounds: { offensive: 1, defensive: 4, total: 5 }, ...o });

test('game rating: Game Score is the published sum, the matchup shifts it by his share, scale is fixed', () => {
  const line = { min: 30, site: 'n', pts: 20, fgm: 7, fga: 15, ftm: 4, fta: 5, orb: 1, drb: 4, ast: 5, stl: 1, blk: 1, pf: 3, tov: 2 };
  const r = gameRating(line, 10);
  // 20 + 0.4*7 - 0.7*15 - 0.4*1 + 0.7*1 + 0.3*4 + 0.7*5 + 1 + 0.7*1 - 0.4*3 - 2 = 15.8
  assert.ok(Math.abs(r.gameScore - 15.8) < 1e-9, String(r.gameScore));
  assert.ok(Math.abs(r.terms.reduce((a, t) => a + t.adds, 0) - r.gameScore) < 1e-9);
  // Opponent +10 over 70 possessions is 7 points to a team; 30 of 200 player-minutes is 15% of it.
  assert.ok(Math.abs(r.difficulty - 7) < 1e-9 && Math.abs(r.share - 0.15) < 1e-9);
  assert.ok(Math.abs(r.adjusted - (15.8 + 7 * 0.15)) < 1e-9);
  // Home court: 3 points harder on the road, 3 easier at home.
  assert.ok(Math.abs(gameRating({ ...line, site: 'a' }, 10).oppAdj - 10 * 0.15) < 1e-9);
  assert.ok(Math.abs(gameRating({ ...line, site: 'h' }, 10).oppAdj - 4 * 0.15) < 1e-9);
  // Minutes: a 10-minute reserve carries a third of what a 30-minute player does; an average opponent on a neutral floor moves nothing.
  assert.ok(Math.abs(gameRating({ ...line, min: 10 }, 10).oppAdj - 7 * 0.05) < 1e-9);
  assert.equal(gameRating(line, 0).oppAdj, 0);
  assert.equal(r.rating, Math.round((GAME.scaleBase + GAME.scalePer * r.adjusted) * 10) / 10);
  assert.ok(gameRating(line, 25).rating > r.rating && gameRating(line, -15).rating < r.rating);
  const nonD1 = gameRating(line, null);
  assert.equal(nonD1.d1Opp, false); assert.equal(nonD1.oppNet, GAME.nonD1Net);
  assert.ok(Math.abs(nonD1.oppAdj - (GAME.nonD1Net * 0.7) * 0.15) < 1e-9);
  assert.equal(gameRating({ ...line, pts: 80 }, 30).rating, 99);
  assert.equal(gameRating({ fga: 30, tov: 12, pf: 5 }, -30).rating, 20);
});

test('buildDays: groups by game day, derives the score, keeps only Division I lines that played', () => {
  const row = (teamId, opponentId, isHome, players, startDate = '2026-12-31T03:00:00.000Z') => ({ gameId: 50, startDate, teamId, team: `T${teamId}`,
    opponentId, opponent: `T${opponentId}`, isHome, neutralSite: false, players });
  const days = buildDays([
    row(1, 999, true, [boxLine(), boxLine({ athleteId: 2, name: 'DNP', minutes: 0, points: 0 }), boxLine({ athleteId: 3, name: 'No Pos', position: '', points: 50 })]),
    row(999, 1, false, [boxLine({ athleteId: 70, points: 61 })]),                      // non-D-I opponent: used for the score only
    { ...row(1, 2, false, [boxLine()], '2026-12-31T20:00:00.000Z'), gameId: 51 },
  ], new Set([1, 2]), new Map([[3, 'F']]));
  assert.deepEqual(days.map(d => [d.date, d.games, d.lines.length]), [['2026-12-31', 1, 1], ['2026-12-30', 1, 2]]);   // 03:00 UTC is still the 30th
  const first = days[1].lines[0], second = days[1].lines[1];
  assert.deepEqual([first.teamPts, first.oppPts, first.site, first.fgm, first.fga, first.tpm, first.ftm, first.fta, first.orb, first.drb, first.pf], [70, 61, 'h', 7, 15, 2, 4, 5, 1, 4, 3]);
  assert.equal(second.pos, 'F');                                                          // filled from the season table
  const rated = rateDay(days[1], [{ id: 1, conf: 'X', adjNet: 5 }, { id: 2, conf: 'X', adjNet: 0 }]);
  assert.deepEqual(rated.map(l => l.rank), [1, 2]); assert.equal(rated[0].name, 'No Pos'); assert.equal(rated[0].d1Opp, false);
  assert.equal(gameDay('2026-12-31T10:00:00Z'), '2026-12-31'); assert.equal(gameDay('2026-12-31T09:59:00Z'), '2026-12-30');
});

test('fillPositions: blanks come from ESPN rosters, without the API key, and are cached', async () => {
  const players = [{ id: 1, teamId: 10, pos: '' }, { id: 2, teamId: 10, pos: 'ATH' }, { id: 3, teamId: 10, pos: 'G' }, { id: 4, teamId: 20, pos: 'F' }, { id: 5, teamId: 30, pos: '' }];
  const raw = players.map(p => ({ athleteId: p.id, athleteSourceId: String(9000 + p.id) }));
  const teamInfo = [{ id: 10, sourceId: '110' }, { id: 20, sourceId: '120' }, { id: 30, sourceId: '130' }];
  const urls = [];
  const fetchImpl = async (url, init) => {
    urls.push(String(url)); assert.equal(init.headers.Authorization, undefined);
    if (String(url).includes('/teams/130/')) return { ok: false, status: 500 };
    return { ok: true, json: async () => ({ athletes: [{ id: '9001', position: { abbreviation: 'F' } }, { id: '9002', position: { abbreviation: 'G' } }, { id: '9003', position: { abbreviation: 'C' } }] }) };
  };
  const r = await fillPositions(players, raw, teamInfo, {}, fetchImpl);
  assert.deepEqual(players.map(p => p.pos), ['F', 'G', 'G', 'F', '']);      // listed positions are never overwritten; a failed fetch stays blank
  assert.equal(urls.length, 2); assert.ok(urls.every(u => u.includes('site.api.espn.com')));
  assert.deepEqual([r.filled, r.missing, r.failed], [2, 1, 1]);
  const again = [{ id: 1, teamId: 10, pos: '' }, { id: 2, teamId: 10, pos: 'ATH' }];
  const r2 = await fillPositions(again, raw, teamInfo, r.cache, async () => { throw new Error('should not fetch'); });
  assert.deepEqual(again.map(p => p.pos), ['F', 'G']); assert.equal(r2.fetched, 0);
});

test('ingest: ships yesterday as the daily block and never sends the key to ESPN', async () => {
  const ids = Array.from({ length: 120 }, (_, i) => i + 1);
  const fetchImpl = async (url, init) => {
    if (url.hostname !== 'api.collegebasketballdata.com') { assert.equal(init.headers.Authorization, undefined); return { ok: true, json: async () => ({ athletes: [{ id: '5', position: { abbreviation: 'C' } }] }) }; }
    let body;
    if (url.pathname === '/teams') body = ids.map(id => ({ id, sourceId: String(1000 + id), school: `T${id}` }));
    else if (url.pathname === '/stats/team/season') body = ids.map(id => ({ teamId: id, team: `T${id}`, conference: 'X', games: 12, wins: 6, losses: 6, teamStats: { rating: 105 }, opponentStats: { rating: 104 } }));
    else if (url.pathname === '/ratings/adjusted') body = ids.map(id => ({ teamId: id, team: `T${id}`, conference: 'X', offensiveRating: 106, defensiveRating: 104, netRating: 2 }));
    else if (url.pathname === '/games/players') {
      // three days back through today so far (game day Dec 31 runs to 10:00 UTC on Jan 1)
      assert.equal(url.searchParams.get('startDateRange'), '2026-12-28T10:00:00Z'); assert.equal(url.searchParams.get('endDateRange'), '2027-01-01T09:59:59Z');
      body = [{ gameId: 9, startDate: '2026-12-30T23:00:00.000Z', teamId: 1, team: 'T1', opponentId: 2, opponent: 'T2', isHome: true, neutralSite: false, players: [boxLine({ athleteId: 5, position: '' })] }];
    } else body = Array.from({ length: 2400 }, (_, i) => ({ ...apiPlayer(i, (i % 120) + 1), position: i === 5 ? '' : 'G' }));
    return { ok: true, json: async () => body };
  };
  const d = await ingest({ apiKey: 'k', season: 2027, fetchImpl, now: new Date('2027-01-01T03:55:00Z') });
  assert.equal(d.meta.apiCalls, 5);
  assert.deepEqual([d.daily.date, d.daily.games, d.daily.lines.length, d.daily.lines[0].pos], ['2026-12-30', 1, 1, 'C']);
  assert.equal(d.players.find(p => p.id === 5).pos, 'C');
  assert.deepEqual(d.meta.positions, { fromEspn: 1, missing: 0 });
});

// ---- conferences, same-day status ----
const confTeams = [{ id: 1, espn: '101', conf: 'A-10' }, { id: 2, espn: '102', conf: 'A-10' }, { id: 3, espn: '103', conf: 'Mountain West' },
  { id: 4, espn: '104', conf: 'Big East' }, { id: 5, espn: '105', conf: 'Big East' }];

test('conference names can be typed loosely: a10, MWC, big east', () => {
  assert.deepEqual(resolveConfs('a10,MWC,big east', confTeams), ['A-10', 'Mountain West', 'Big East']);
  assert.deepEqual(resolveConfs('A-10+mountain-west', confTeams), ['A-10', 'Mountain West']);
  assert.deepEqual(resolveConfs('sec', confTeams), []);
  assert.equal(confKey('Big East'), 'bigeast');
});

test('fetchSlate maps the ESPN scoreboard to our teams and statuses, without the API key', async () => {
  const ev = (id, home, away, type, conf = true) => ({ id, date: '2027-01-01T00:00Z', status: { type },
    competitions: [{ conferenceCompetition: conf, competitors: [{ homeAway: 'home', score: '70', team: { id: home, location: 'H' } }, { homeAway: 'away', score: '60', team: { id: away, location: 'A' } }] }] });
  const fetchImpl = async (url, init) => {
    assert.equal(init.headers.Authorization, undefined); assert.ok(String(url).includes('dates=20261231'));
    return { ok: true, json: async () => ({ events: [
      ev('e1', '101', '102', { completed: true, state: 'post', shortDetail: 'Final' }),
      ev('e2', '103', '999', { completed: false, state: 'in', shortDetail: '2nd' }, false),
      ev('e3', '104', '105', { completed: false, state: 'pre' }),
      ev('e4', '104', '101', { completed: false, state: 'post', name: 'STATUS_POSTPONED' }),
      ev('e5', '998', '999', { completed: true, state: 'post' }),                       // no team of ours: dropped
    ] }) };
  };
  const slate = await fetchSlate('2026-12-31', confTeams, fetchImpl);
  assert.deepEqual(slate.map(g => [g.id, g.state, g.home.id, g.away.id, g.cg]), [['e1', 'post', 1, 2, true], ['e2', 'in', 3, null, false], ['e3', 'pre', 4, 5, true], ['e4', 'off', 4, 1, true]]);
  assert.deepEqual(await fetchSlate('2026-12-31', confTeams, async () => ({ ok: false, status: 503 })), []);

  const day = { date: '2026-12-31', games: 1, slate };
  const pick = s => [s.total, s.final, s.live, s.complete];
  assert.deepEqual(pick(dayStatus(day, confTeams)), [3, 1, 1, false]);                   // the postponed game does not count
  assert.deepEqual(pick(dayStatus(day, confTeams, ['A-10'])), [1, 1, 0, true]);          // A-10 is done while others are not
  assert.deepEqual(pick(dayStatus(day, confTeams, ['A-10', 'Big East'])), [2, 1, 0, false]);
  assert.deepEqual(pick(dayStatus(day, confTeams, ['Mountain West'], true)), [0, 0, 0, false]);   // its only game is non-conference
  assert.equal(dayStatus({ date: 'x', games: 7 }, confTeams, ['A-10']).complete, true);  // days stored before live status existed
});

test('win chance: even teams on a neutral floor are 50/50; home court and rating move it the right way', () => {
  assert.ok(Math.abs(winChance(5, 5, 'n').p - 0.5) < 1e-6);
  assert.ok(Math.abs(winChance(5, 5, 'h').margin - GAME.homeEdge) < 1e-9);
  assert.ok(Math.abs(winChance(5, 5, 'h').p + winChance(5, 5, 'a').p - 1) < 1e-6);
  // 10 points of net rating is 7 points over 70 possessions; 7 / 11 SDs is about a 74% chance.
  const w = winChance(15, 5, 'n');
  assert.ok(Math.abs(w.margin - 7) < 1e-9 && Math.abs(w.p - 0.7377) < 0.002, String(w.p));
});

test('buildResults: one row per Division I game, non-D-I opponents and unscored games left out', () => {
  const l = (gameId, teamId, oppId, teamPts, oppPts, site = 'h', cg = false) => ({ gameId, teamId, oppId, teamPts, oppPts, site, cg });
  const days = [{ date: '2026-11-05', lines: [l(2, 1, 999, 90, 50), l(3, 2, 1, 70, 75, 'a', true), l(3, 1, 2, 75, 70, 'h', true)] },
    { date: '2026-11-04', lines: [l(1, 1, 2, 80, 70), l(1, 1, 2, 80, 70), l(1, 2, 1, 70, 80, 'a'), l(4, 1, 2, 60, null)] }];
  assert.deepEqual(buildResults([{ id: 1 }, { id: 2 }], days), [['2026-11-04', 1, 2, 'h', 80, 70, 0], ['2026-11-05', 2, 1, 'a', 70, 75, 1]]);
});

test('bracket: WAB can be rebuilt by hand, conference leaders get automatic bids, the rest go by WAB', () => {
  // 80 teams in 8 conferences of 10; team k has adjusted net 41 - k, so team 1 is best.
  const teams = Array.from({ length: 80 }, (_, i) => ({ id: i + 1, name: `T${i + 1}`, conf: `C${i % 8}`, adjNet: 40 - i, wins: 0, losses: 0 }));
  const games = [];
  // Everyone beats the team 8 places below (same conference) at home; team 80 upsets team 1 on the road, out of conference.
  for (let i = 1; i <= 72; i++) games.push(['2026-12-01', i, i + 8, 'h', 80, 70, 1]);
  games.push(['2026-12-02', 80, 1, 'a', 75, 70, 0]);
  const b = computeBracket({ teams, games });
  assert.equal(b.bubble.team, `T${BRACKET.bubbleRank}`);
  assert.equal(b.field.length, 68); assert.equal(b.autoBids, 8); assert.equal(b.atLargeBids, 60);
  // Team 80: one road win over the best team. A bubble team (net -4) at team 1 (net 40): margin -44 x 0.7 - 3.
  const t80 = b.teams.find(t => t.id === 80), g = t80.games.find(x => x.oppId === 1), lost = t80.games.find(x => x.oppId === 72);
  const p = winChance(41 - 45, 41 - 1, 'a').p, pLost = winChance(41 - 45, 41 - 72, 'a').p;
  assert.ok(Math.abs(g.p - p) < 1e-12 && g.adds > 0.99 && g.won && !lost.won);
  // ...and it lost at team 72, a game a bubble team usually wins even on the road: WAB = (1 - p) - pLost.
  assert.ok(Math.abs(t80.wab - ((1 - p) - pLost)) < 1e-12);
  // Team 1 lost at home to the worst team: almost a full win below the bubble. It was not a conference game, so team 1
  // still has no conference loss and keeps its automatic bid; teams 1-8 are the only ones unbeaten in their conferences.
  const t1 = b.teams.find(t => t.id === 1);
  assert.ok(Math.abs(t1.wab - t1.games.reduce((a, x) => a + x.adds, 0)) < 1e-12 && t1.games.length === 2);
  assert.equal(b.teams.reduce((a, t) => a + t.d1Wins, 0), games.length);
  // One automatic bid per conference, and every at-large team has a better WAB than every team left out.
  assert.equal(new Set(b.field.filter(t => t.bid === 'auto').map(t => t.conf)).size, 8);
  assert.deepEqual(b.field.filter(t => t.bid === 'auto').map(t => t.id).sort((x, y) => x - y), [1, 2, 3, 4, 5, 6, 7, 8]);
  const worstIn = Math.min(...b.field.filter(t => t.bid === 'at-large').map(t => t.wab));
  assert.ok(b.teams.filter(t => !t.bid).every(t => t.wab <= worstIn));
  // Seed lines: 4 teams on lines 1-10, 68 teams in all, 8 of them in the First Four.
  assert.equal(b.field.filter(t => t.seed === 1).length, 4); assert.equal(b.field[0].seed, 1); assert.equal(b.field.at(-1).seed, 16);
  assert.equal(b.field.filter(t => t.playIn).length, 8);
  assert.equal(b.firstFourOut.length, 4); assert.ok(!b.field.some(t => b.firstFourOut.includes(t.id)));
  assert.equal(computeBracket({ teams, games: [] }), null);
});

test('timing: records when a game was first seen final and when its box score arrived', () => {
  const g = (id, state, home, away) => ({ id, state, home: { id: home, name: `H${id}` }, away: { id: away, name: `A${id}` } });
  const slate = [g('e1', 'post', 1, 2), g('e2', 'post', 3, null), g('e3', 'in', 4, 5)];
  const timing = trackTiming({}, slate, [], confTeams, '2027-01-01T21:00:00Z');
  assert.deepEqual(Object.keys(timing), ['e1', 'e2']);                               // the game in progress is not tracked yet
  assert.equal(timing.e1.final, '2027-01-01T21:00:00Z'); assert.equal(timing.e1.lines, undefined);
  // Next check: lines for game 1 (either side will do) and for team 3 against a school we do not carry.
  trackTiming(timing, slate, [{ teamId: 2, oppId: 1 }, { teamId: 3, oppId: 999 }], confTeams, '2027-01-01T21:40:00Z');
  assert.deepEqual([timing.e1.final, timing.e1.lines, timing.e2.lines], ['2027-01-01T21:00:00Z', '2027-01-01T21:40:00Z', '2027-01-01T21:40:00Z']);
  trackTiming(timing, slate, [{ teamId: 2, oppId: 1 }], confTeams, '2027-01-01T22:00:00Z');
  assert.equal(timing.e1.lines, '2027-01-01T21:40:00Z');                             // first sighting is kept
});

test('conference filter and the paste-ready text', () => {
  const mk = (id, teamId, pts, cg) => ({ id, name: `P${id}`, teamId, team: `T${teamId}`, oppId: 9, opp: 'Opp', site: 'h', cg, teamPts: 70, oppPts: 60,
    pts, fgm: 5, fga: 10, ftm: 2, fta: 2, orb: 1, drb: 3, ast: 2, stl: 0, blk: 0, pf: 1, tov: 1, gameId: teamId, pos: 'G' });
  const rows = rateDay({ date: '2026-12-31', lines: [mk(1, 1, 30, true), mk(2, 3, 25, false), mk(3, 4, 20, true), mk(4, 2, 10, false)] }, confTeams);
  assert.deepEqual(filterLines(rows, ['A-10']).map(l => l.id), [1, 4]);
  assert.deepEqual(filterLines(rows, ['A-10', 'Big East'], true).map(l => l.id), [1, 3]);
  assert.equal(filterLines(rows).length, 4);
  const text = performersText(filterLines(rows, ['A-10', 'Mountain West']), { date: '2026-12-31', confs: ['A-10', 'Mountain West'], relative: 'Today', url: 'https://x/#/daily' });
  const lines = text.split('\n');
  assert.equal(lines[0], "Today's top performers in the A-10 and Mountain West (Thu, Dec 31)");
  assert.ok(lines[1].startsWith('1. P1, T1 - 30 pts, 4 reb, 2 ast, W 70-60 vs Opp (Game rating '));
  assert.equal(lines.length, 5); assert.equal(lines.at(-1), 'https://x/#/daily');
});

test('offensive load: efficiency counts in proportion to usage', () => {
  const lowUse = rawComponents({ min: 100, usg: 10, ortg: 125 }, null).off, star = rawComponents({ min: 100, usg: 30, ortg: 115 }, null).off;
  assert.ok(star > lowUse);
});
