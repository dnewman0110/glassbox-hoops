// Glassbox Hoops — the entire rating formula (season ratings, then single-game ratings).
// Nothing else affects a rating.
// This exact file runs in the browser (live sliders) and in the Worker (API).

export const COMPONENTS = [
  { key: 'off', label: 'Offensive load', unit: 'USG × (ORtg − 90)', weight: 36,
    help: 'Usage % × (offensive rating − 90) ÷ 100: points he creates above a replacement-level player per 100 team possessions. Efficiency only counts in proportion to how much of the offense he carries.' },
  { key: 'def', label: 'Defense', unit: 'DRtg', weight: 18, lowerIsBetter: true,
    help: 'Points allowed per 100 possessions (Dean Oliver defensive rating). Lower is better, so the sign is flipped. Mostly a team number: about 80% of it is shared by everyone on the roster.' },
  { key: 'sos', label: 'Schedule strength', unit: 'SOS', weight: 12,
    help: "The average adjusted net rating of the Division I opponents his team has played. Games against teams outside Division I are left out." },
  { key: 'ts', label: 'True shooting', unit: 'TS%', weight: 10,
    help: 'PTS / (2 × (FGA + 0.44 × FTA)).' },
  { key: 'ato', label: 'Playmaking', unit: 'AST/TO', weight: 8,
    help: '(AST + 5) / (TOV + 5). The +5 keeps tiny samples from exploding.' },
  { key: 'reb', label: 'Rebounding', unit: 'REB/40', weight: 8,
    help: 'Total rebounds per 40 minutes.' },
  { key: 'stk', label: 'Stocks', unit: 'STL+BLK/40', weight: 8,
    help: 'Steals plus blocks per 40 minutes.' },
];

export const DEFAULTS = {
  weights: Object.fromEntries(COMPONENTS.map(c => [c.key, c.weight])),
  minutesK: 6,        // reliability = mpg / (mpg + K); mpg is minutes per TEAM game
  replacement: -1.5,  // z-score a player is pulled toward when he barely plays
  replacementORtg: 90, // offensive rating of a replacement-level player, used in Offensive load
  // Components compared against a player's own position group (guards vs. forwards/centers)
  // instead of all of D-I. Set per backtest; see BACKTEST.md.
  positionRelative: ['def', 'reb', 'stk'],
  poolMpg: 10,        // players at or above this define the D-I mean and SD
  zClip: 3,           // component z-scores are clipped to ±this
  scaleMean: 65,      // OVR = scaleMean + scaleSd × Z, clamped to [20, 99]
  scaleSd: 11,
  teamTopN: 8,        // roster score = minutes-weighted mean of the top N by minutes
  teamRoster: 40,     // team blend: roster score vs. results (adjusted net rating)
  teamResults: 60,
};

export const TIERS = [
  { min: 86, name: 'Elite' }, { min: 73, name: 'Standout' }, { min: 63, name: 'Starter' },
  { min: 50, name: 'Rotation' }, { min: 0, name: 'Fringe' },
];
export const tierOf = ovr => TIERS.find(t => ovr >= t.min).name;

const num = v => (typeof v === 'number' && isFinite(v) ? v : null);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round1 = v => Math.round(v * 10) / 10;

function stats(values) {
  const xs = values.filter(v => v !== null);
  if (xs.length < 2) return { mean: xs[0] ?? 0, sd: 1, n: xs.length };
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length) || 1;
  return { mean, sd, n: xs.length };
}

// Raw component values for one player. Every input is a plain box-score stat.
export const positionGroup = pos => (/G/i.test(pos || '') ? 'G' : /[FC]/i.test(pos || '') ? 'F' : null);

export function rawComponents(p, team, replacementORtg = DEFAULTS.replacementORtg) {
  const min = num(p.min) || 0;
  const per40 = v => (min > 0 && num(v) !== null ? (v / min) * 40 : null);
  return {
    off: num(p.ortg) !== null && num(p.usg) !== null ? (p.usg * (p.ortg - replacementORtg)) / 100 : null,
    def: num(p.drtg),
    sos: team ? num(team.sos) : null,
    ts: num(p.ts),
    ato: num(p.ast) !== null && num(p.tov) !== null ? (p.ast + 5) / (p.tov + 5) : null,
    reb: per40(p.reb),
    stk: num(p.stl) !== null && num(p.blk) !== null ? per40(p.stl + p.blk) : null,
  };
}

// ---------- Game rating: one player, one game ----------
// Game Score (John Hollinger's public box-score formula), measured against what the matchup
// was expected to cost. A team is expected to lose (opponent's adjusted net rating x possessions
// / 100) points of margin to that opponent, plus or minus home court. Five players share that
// at any moment, so a player carries one fifth of it for the minutes he played: minutes / 200.
// This is the Wins Above Bubble idea on one box-score line: the result against what an average
// Division I player would be expected to do against the same opponent, in the same building,
// in the same minutes. Nothing here is fitted; BACKTEST.md checks it against a season of lines.
// Then onto the same 20-99 scale with fixed constants, so a number means the same thing on any night.
export const GAME = {
  terms: [
    { key: 'pts', label: 'Points', w: 1 },
    { key: 'fgm', label: 'Field goals made', w: 0.4 },
    { key: 'fga', label: 'Field goal attempts', w: -0.7 },
    { key: 'ftx', label: 'Missed free throws', w: -0.4 },
    { key: 'orb', label: 'Offensive rebounds', w: 0.7 },
    { key: 'drb', label: 'Defensive rebounds', w: 0.3 },
    { key: 'ast', label: 'Assists', w: 0.7 },
    { key: 'stl', label: 'Steals', w: 1 },
    { key: 'blk', label: 'Blocks', w: 0.7 },
    { key: 'pf', label: 'Fouls', w: -0.4 },
    { key: 'tov', label: 'Turnovers', w: -1 },
  ],
  possessions: 70,   // a typical game; turns a net rating (points per 100 possessions) into points
  homeEdge: 3,       // points home court is worth to the home team
  nonD1Net: -50,     // net rating assumed for an opponent outside Division I
  scaleBase: 45,     // Game rating = scaleBase + scalePer × adjusted Game Score, limited to 20-99
  scalePer: 1.7,
};

// line: one box-score line { min, site, pts, fgm, fga, ftm, fta, orb, drb, ast, stl, blk, pf, tov };
// site is 'h' (home), 'a' (away) or 'n' (neutral).
// oppNet: the opponent's adjusted net rating, or null when the opponent is not Division I.
export function gameRating(line, oppNet, G = GAME) {
  const count = k => (k === 'ftx' ? (num(line.fta) || 0) - (num(line.ftm) || 0) : num(line[k]) || 0);
  const terms = G.terms.map(t => ({ ...t, count: count(t.key), adds: t.w * count(t.key) }));
  const gameScore = terms.reduce((a, t) => a + t.adds, 0);
  const d1Opp = num(oppNet) !== null;
  const net = d1Opp ? oppNet : G.nonD1Net;
  const oppWorth = (net * G.possessions) / 100;                                  // team points the opponent is worth
  const siteWorth = line.site === 'a' ? G.homeEdge : line.site === 'h' ? -G.homeEdge : 0;
  const difficulty = oppWorth + siteWorth;                                        // team points the matchup is expected to cost
  const share = (num(line.min) || 0) / 200;                                   // one of five players, for his minutes
  const oppAdj = difficulty * share;
  const adjusted = gameScore + oppAdj;
  const rating = round1(clamp(G.scaleBase + G.scalePer * adjusted, 20, 99));
  return { terms, gameScore, oppNet: net, d1Opp, oppWorth, siteWorth, difficulty, share, oppAdj, adjusted, rating, tier: tierOf(rating) };
}

// Every line from one day of games, rated and ranked. `daily` is { date, lines }.
export function rateDay(daily, teams, G = GAME) {
  const byId = new Map(teams.map(t => [t.id, t]));
  const rows = ((daily && daily.lines) || []).map(l => {
    const opp = byId.get(l.oppId), team = byId.get(l.teamId);
    const r = gameRating(l, opp ? opp.adjNet : null, G);
    return { ...l, conf: team ? team.conf : '', grp: positionGroup(l.pos), reb: (num(l.orb) || 0) + (num(l.drb) || 0), ...r };
  }).sort((a, b) => b.rating - a.rating || b.adjusted - a.adjusted);
  rows.forEach((r, i) => { r.rank = i + 1; });
  return rows;
}

export function mergeSettings(s = {}) {
  const weights = { ...DEFAULTS.weights };
  for (const c of COMPONENTS) if (s.weights && isFinite(s.weights[c.key])) weights[c.key] = s.weights[c.key];
  return { ...DEFAULTS, ...s, weights };
}

export function computeRatings(dataset, settingsIn) {
  const S = mergeSettings(settingsIn);
  const teamsById = new Map(dataset.teams.map(t => [t.id, t]));
  const wSum = COMPONENTS.reduce((a, c) => a + Math.max(0, S.weights[c.key]), 0) || 1;

  // 1. raw components + minutes per team game
  const rows = dataset.players.map(p => {
    const team = teamsById.get(p.teamId);
    const teamGames = (team && team.games) || p.g || 1;
    return { p, team, mpg: (p.min || 0) / teamGames, raw: rawComponents(p, team, S.replacementORtg), grp: positionGroup(p.pos) };
  });

  // 2. D-I mean and SD of each component, over players who actually play
  const pool = rows.filter(r => r.mpg >= S.poolMpg);
  const basis = pool.length >= 30 ? pool : rows;
  const dist = {}, distByPos = {};
  for (const c of COMPONENTS) {
    dist[c.key] = stats(basis.map(r => r.raw[c.key]));
    if (S.positionRelative.includes(c.key)) {
      distByPos[c.key] = {};
      for (const g of ['G', 'F']) {
        const grp = basis.filter(r => r.grp === g);
        if (grp.length >= 30) distByPos[c.key][g] = stats(grp.map(r => r.raw[c.key]));
      }
    }
  }
  const baseline = (key, grp) => (distByPos[key] && distByPos[key][grp]) || dist[key];

  // 3. z-scores -> weighted composite -> shrink toward replacement by playing time
  for (const r of rows) {
    r.z = {}; r.contrib = {}; r.base = {};
    let composite = 0;
    for (const c of COMPONENTS) {
      const v = r.raw[c.key], d = baseline(c.key, r.grp);
      r.base[c.key] = d.mean;
      let z = v === null ? 0 : ((v - d.mean) / d.sd) * (c.lowerIsBetter ? -1 : 1);
      z = clamp(z, -S.zClip, S.zClip);
      r.z[c.key] = z;
      r.contrib[c.key] = (Math.max(0, S.weights[c.key]) / wSum) * z;
      composite += r.contrib[c.key];
    }
    r.composite = composite;
    r.reliability = r.mpg / (r.mpg + S.minutesK);
    r.adjusted = r.reliability * composite + (1 - r.reliability) * S.replacement;
  }

  // 4. put it on the 20-99 scale
  const adjDist = stats(basis.map(r => r.adjusted));
  for (const r of rows) {
    r.Z = (r.adjusted - adjDist.mean) / adjDist.sd;
    r.ovr = round1(clamp(S.scaleMean + S.scaleSd * r.Z, 20, 99));
  }

  const players = rows.map(r => ({
    id: r.p.id, name: r.p.name, teamId: r.p.teamId, team: r.team ? r.team.name : '',
    conf: r.team ? r.team.conf : '', pos: r.p.pos || '', g: r.p.g, min: r.p.min,
    mpg: round1(r.mpg), qualified: r.mpg >= S.poolMpg,
    ovr: r.ovr, tier: tierOf(r.ovr), raw: r.raw, z: r.z, contrib: r.contrib, base: r.base, grp: r.grp,
    ortg: num(r.p.ortg), usg: num(r.p.usg),
    composite: r.composite, reliability: r.reliability, adjusted: r.adjusted, Z: r.Z,
    ppg: r.p.g ? round1((r.p.pts || 0) / r.p.g) : 0,
    rpg: r.p.g ? round1((r.p.reb || 0) / r.p.g) : 0,
    apg: r.p.g ? round1((r.p.ast || 0) / r.p.g) : 0,
  })).sort((a, b) => b.ovr - a.ovr || b.adjusted - a.adjusted);
  players.forEach((p, i) => { p.rank = i + 1; });

  // 5. teams: roster score (top N by minutes, minutes-weighted) blended with results
  const byTeam = new Map();
  for (const r of rows) {
    if (!byTeam.has(r.p.teamId)) byTeam.set(r.p.teamId, []);
    byTeam.get(r.p.teamId).push(r);
  }
  const teamRows = dataset.teams.map(t => {
    const top = (byTeam.get(t.id) || []).sort((a, b) => (b.p.min || 0) - (a.p.min || 0)).slice(0, S.teamTopN);
    const mins = top.reduce((a, r) => a + (r.p.min || 0), 0);
    const roster = mins > 0 ? top.reduce((a, r) => a + r.adjusted * (r.p.min || 0), 0) / mins : null;
    return { t, roster, net: num(t.adjNet), topIds: top.map(r => r.p.id) };
  });
  const rosterDist = stats(teamRows.map(r => r.roster));
  const netDist = stats(teamRows.map(r => r.net));
  const haveNet = netDist.n >= 2;
  const wr = Math.max(0, S.teamRoster), wn = haveNet ? Math.max(0, S.teamResults) : 0;
  const tw = wr + wn || 1;
  for (const r of teamRows) {
    r.rosterZ = r.roster === null ? 0 : (r.roster - rosterDist.mean) / rosterDist.sd;
    r.netZ = r.net === null ? 0 : (r.net - netDist.mean) / netDist.sd;
    r.blend = (wr * r.rosterZ + wn * r.netZ) / tw;
  }
  const blendDist = stats(teamRows.map(r => r.blend));
  const teams = teamRows.map(r => {
    const Z = (r.blend - blendDist.mean) / blendDist.sd;
    return {
      id: r.t.id, name: r.t.name, conf: r.t.conf, games: r.t.games, wins: r.t.wins, losses: r.t.losses,
      adjO: r.t.adjO, adjD: r.t.adjD, adjNet: r.t.adjNet, sos: r.t.sos,
      rosterZ: r.rosterZ, netZ: r.netZ, blend: r.blend, Z, topIds: r.topIds,
      ovr: round1(clamp(S.scaleMean + S.scaleSd * Z, 20, 99)),
    };
  }).sort((a, b) => b.ovr - a.ovr || b.blend - a.blend);
  teams.forEach((t, i) => { t.rank = i + 1; });

  return { settings: S, weightSum: wSum, dist, distByPos, adjDist, poolSize: basis.length, players, teams,
    teamDist: { roster: rosterDist, net: netDist, blend: blendDist, resultsUsed: haveNet } };
}

// ---------- Bracket: who is in if the season ended today ----------
// Built on Wins Above Bubble (WAB), the resume measure the selection committee now leans on.
// For every Division I game a team has played, ask how often a bubble team would have won it
// (same opponent, same building). A win adds 1 minus that chance; a loss subtracts the chance.
// Beating a great team on the road is worth a lot, beating a weak team at home almost nothing,
// and losing to a weak team at home costs nearly a full win. Margin of victory does not count.
export const BRACKET = {
  field: 68,
  bubbleRank: 45,   // the "bubble team" is rated like the team ranked here by adjusted net rating
  marginSd: 11,     // how much a game's final margin scatters around what the ratings expect, in points
  firstFour: 4,     // the last 4 at-large teams and the last 4 automatic bids play in
};

// Standard normal curve: the share of outcomes below z.
const normal = z => {
  const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
};
// Expected margin and win chance for a team with adjusted net `net` against `oppNet`.
// site is the first team's: 'h', 'a' or 'n'. Uses the same 70 possessions and 3-point home edge as the Game rating.
export function winChance(net, oppNet, site, G = GAME, B = BRACKET) {
  const margin = ((net - oppNet) * G.possessions) / 100 + (site === 'h' ? G.homeEdge : site === 'a' ? -G.homeEdge : 0);
  return { margin, p: normal(margin / B.marginSd) };
}

// dataset.games: one row per game between two Division I teams, [date, teamA, teamB, siteOfA, ptsA, ptsB, conferenceGame].
// Returns null when there are no results to work from (for example the demo dataset).
export function computeBracket(dataset, B = BRACKET, G = GAME) {
  const rated = dataset.teams.filter(t => num(t.adjNet) !== null);
  if (!dataset.games || !dataset.games.length || rated.length < B.field) return null;
  const byNet = [...rated].sort((a, b) => b.adjNet - a.adjNet);
  const bubble = byNet[Math.min(byNet.length, B.bubbleRank) - 1];
  const rows = new Map(rated.map(t => [t.id, { id: t.id, name: t.name, conf: t.conf, wins: t.wins, losses: t.losses, adjNet: t.adjNet,
    netRank: byNet.indexOf(t) + 1, wab: 0, d1Wins: 0, d1Losses: 0, confWins: 0, confLosses: 0, games: [] }]));
  const flip = s => (s === 'h' ? 'a' : s === 'a' ? 'h' : 'n');
  for (const [date, a, b, site, aPts, bPts, cg] of dataset.games) {
    for (const [me, other, s, pts, oppPts] of [[a, b, site, aPts, bPts], [b, a, flip(site), bPts, aPts]]) {
      const r = rows.get(me), o = rows.get(other);
      if (!r || !o) continue;
      const { margin, p } = winChance(bubble.adjNet, o.adjNet, s, G, B);
      const won = pts > oppPts, adds = (won ? 1 : 0) - p;
      r.wab += adds;
      if (won) r.d1Wins++; else r.d1Losses++;
      if (cg) { if (won) r.confWins++; else r.confLosses++; }
      r.games.push({ date, oppId: other, opp: o.name, oppNet: o.adjNet, site: s, pts, oppPts, won, cg: !!cg, margin, p, adds });
    }
  }
  const teams = [...rows.values()].sort((x, y) => y.wab - x.wab || y.adjNet - x.adjNet);
  teams.forEach((t, i) => { t.rank = i + 1; t.bid = null; t.seed = null; t.playIn = false; t.games.sort((x, y) => (x.date < y.date ? -1 : 1)); });

  // Automatic bids: in each conference, the team with the fewest conference losses; ties go to the better WAB.
  // Before conference play that is simply the best resume; late in the season it is the leader in the loss column.
  const leaders = new Map();
  for (const t of teams) {   // teams are already in WAB order, so the first seen wins a tie
    if (!t.conf) continue;
    const cur = leaders.get(t.conf);
    if (!cur || t.confLosses < cur.confLosses) leaders.set(t.conf, t);
  }
  for (const t of leaders.values()) t.bid = 'auto';
  // At-large: the best remaining WAB until the field is full.
  const atLargeSpots = B.field - leaders.size;
  const others = teams.filter(t => !t.bid);
  others.slice(0, atLargeSpots).forEach(t => { t.bid = 'at-large'; });
  const field = teams.filter(t => t.bid);
  const atLarge = field.filter(t => t.bid === 'at-large'), autos = field.filter(t => t.bid === 'auto');
  for (const t of [...atLarge.slice(-B.firstFour), ...autos.slice(-B.firstFour)]) t.playIn = true;
  // Seed lines: down the list in WAB order, four teams to a line; two play-in teams share one spot.
  let slot = 0;
  for (const t of field) { t.seed = Math.min(16, Math.floor(slot / 4) + 1); slot += t.playIn ? 0.5 : 1; }
  const names = list => list.map(t => t.id);
  const byConf = {};
  for (const t of field) byConf[t.conf] = (byConf[t.conf] || 0) + 1;
  return {
    bubble: { team: bubble.name, adjNet: bubble.adjNet, rank: B.bubbleRank }, games: dataset.games.length,
    autoBids: leaders.size, atLargeBids: atLargeSpots, teams, field,
    lastFourByes: names(atLarge.slice(-2 * B.firstFour, -B.firstFour)), lastFourIn: names(atLarge.slice(-B.firstFour)),
    firstFourOut: names(others.slice(atLargeSpots, atLargeSpots + 4)), nextFourOut: names(others.slice(atLargeSpots + 4, atLargeSpots + 8)),
    byConf,
  };
}
