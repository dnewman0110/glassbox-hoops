// Scores the single-game "Game rating" (public/formula.js: gameRating) against a season of box-score lines.
//   node backtest/game.mjs            pulls every stored game day from the live site into backtest/data/game/ (cached)
//   node backtest/game.mjs --refresh  re-downloads
// Prints every number in the "Game rating" section of BACKTEST.md.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { GAME, gameRating, positionGroup, TIERS, computeRatings } from '../public/formula.js';

const SITE = process.env.SITE || 'https://glassboxhoops.com';
const dir = new URL('./data/game/', import.meta.url);
if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
const cached = f => existsSync(new URL(f, dir)) && !process.argv.includes('--refresh');
const grab = async (f, path) => { if (!cached(f)) { const r = await fetch(SITE + path); if (!r.ok) throw new Error(`${path} -> ${r.status}`); writeFileSync(new URL(f, dir), await r.text()); } return JSON.parse(readFileSync(new URL(f, dir))); };

const ds = await grab('dataset.json', '/api/dataset');
const today = new Date().toISOString().slice(0, 10);
const days = [];
for (const d of ds.meta.dailyDates) if (d < today) days.push(await grab(`day-${d}.json`, `/api/daily?raw=1&date=${d}`));   // finished days only
const teams = new Map(ds.teams.map(t => [t.id, t]));

const mean = a => a.reduce((s, v) => s + v, 0) / (a.length || 1);
const sd = a => { const m = mean(a); return Math.sqrt(mean(a.map(v => (v - m) ** 2))); };
const corr = (a, b) => { const ma = mean(a), mb = mean(b); let n = 0, da = 0, db = 0; for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; } return n / Math.sqrt(da * db); };
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const f = (v, d = 2) => (v === null || v === undefined || !isFinite(v) ? 'n/a' : v.toFixed(d));
const pct = v => `${(100 * v).toFixed(1)}%`;

// One row per line, with the pieces of the rating kept apart so other adjustments can be tried.
const lines = [], teamPoss = new Map();
for (const day of days) for (const l of day.lines || []) {
  const opp = teams.get(l.oppId), team = teams.get(l.teamId);
  const r = gameRating(l, opp && opp.adjNet !== null ? opp.adjNet : null);
  const k = `${l.gameId}:${l.teamId}`; teamPoss.set(k, (teamPoss.get(k) || 0) + l.fga - l.orb + l.tov + 0.44 * l.fta);
  lines.push({ ...l, date: day.date, gs: r.gameScore, net: r.d1Opp ? r.oppNet : null, rating: r.rating, adj: r.adjusted, grp: positionGroup(l.pos),
    oO: opp ? opp.adjO : null, oD: opp ? opp.adjD : null, teamNet: team ? team.adjNet : null, home: l.site === 'h' ? 1 : l.site === 'a' ? -1 : 0 });
}
const reg = lines.filter(l => l.min >= 10);
const d1 = reg.filter(l => l.net !== null);
console.log(`Data: ${days.length} game days (${days.at(-1).date} to ${days[0].date}), ${lines.length} lines, ${reg.length} with 10+ minutes, ${reg.length - d1.length} of those against non-Division-I opponents.`);
console.log(`Shipped: adjusted = Game Score + (opponent net x ${GAME.possessions}/100, +/- ${GAME.homeEdge} for site) x minutes/200; non-D-I counted as ${GAME.nonD1Net}; scale ${GAME.scaleBase} + ${GAME.scalePer} x.\n`);

// ---- 1. Where the numbers land ----
console.log('1. DISTRIBUTION (lines with 10+ minutes)');
console.log(`   Game Score: mean ${f(mean(reg.map(l => l.gs)))}, SD ${f(sd(reg.map(l => l.gs)))}.  Adjusted: mean ${f(mean(reg.map(l => l.adj)))}, SD ${f(sd(reg.map(l => l.adj)))}`);
const R = reg.map(l => l.rating);
console.log(`   Game rating: mean ${f(mean(R), 1)}, SD ${f(sd(R), 1)}, median ${f(q(R, 0.5), 1)}, 90th ${f(q(R, 0.9), 1)}, 99th ${f(q(R, 0.99), 1)}`);
console.log(`   at the 99 ceiling: ${R.filter(v => v >= 99).length} (${pct(R.filter(v => v >= 99).length / R.length)}), at the 20 floor: ${R.filter(v => v <= 20).length}`);
const season = computeRatings(ds).players.filter(p => p.qualified).map(p => p.ovr);
console.log('   tier        game lines   season OVR (regulars)');
TIERS.forEach((t, i) => { const hi = i ? TIERS[i - 1].min : 1e9; const share = a => pct(a.filter(v => v >= t.min && v < hi).length / a.length);
  console.log(`   ${(t.name + ' ' + t.min + '+').padEnd(12)}${share(R).padStart(8)}${share(season).padStart(12)}`); });
const perDay = days.map(day => lines.filter(l => l.date === day.date)).filter(a => a.length >= 300);
console.log(`   on a full night (${perDay.length} days with 300+ lines): median best rating ${f(q(perDay.map(a => Math.max(...a.map(l => l.rating))), 0.5), 1)}, median 10th-best ${f(q(perDay.map(a => a.map(l => l.rating).sort((x, y) => y - x)[9]), 0.5), 1)}, median count at 99: ${q(perDay.map(a => a.filter(l => l.rating >= 99).length), 0.5)}`);

// Each player compared only with himself: subtract his own averages, then least squares. Returns the slopes.
function within(rows, y, xs) {
  const by = new Map(); for (const r of rows) { if (!by.has(r.id)) by.set(r.id, []); by.get(r.id).push(r); }
  const Y = [], X = xs.map(() => []); let players = 0;
  for (const g of by.values()) { if (g.length < 4) continue; players++; const my = mean(g.map(y)), mx = xs.map(x => mean(g.map(x)));
    for (const r of g) { Y.push(y(r) - my); xs.forEach((x, i) => X[i].push(x(r) - mx[i])); } }
  const k = xs.length, dot = (u, v) => u.reduce((t, w, i) => t + w * v[i], 0);
  const A = X.map(xi => [...X.map(xj => dot(xi, xj)), dot(xi, Y)]);
  for (let i = 0; i < k; i++) { const p = A[i][i]; for (let j = i; j <= k; j++) A[i][j] /= p;
    for (let r = 0; r < k; r++) if (r !== i) { const m = A[r][i]; for (let j = i; j <= k; j++) A[r][j] -= m * A[i][j]; } }
  const beta = A.map(r => r[k]); beta.n = Y.length; beta.players = players; return beta;
}
const mpg = new Map(); { const by = new Map(); for (const r of d1) { if (!by.has(r.id)) by.set(r.id, []); by.get(r.id).push(r.min); } for (const [k, v] of by) mpg.set(k, mean(v)); }
const starters = d1.filter(r => mpg.get(r.id) >= 28), reserves = d1.filter(r => mpg.get(r.id) < 20);
const oppQ = [[-99, -10], [-10, 0], [0, 10], [10, 99]];
const mid = days[Math.floor(days.length / 2)].date;

// ---- 2. Is the matchup arithmetic right? Nothing in the formula is fitted, so measure what the data says. ----
console.log('\n2. THE MATCHUP ADJUSTMENT, MEASURED (Division I opponents, players with 4+ such games, each compared with himself)');
const avgO = mean(ds.teams.map(t => t.adjO)), avgD = mean(ds.teams.map(t => t.adjD));
for (const l of lines) { const a = teamPoss.get(`${l.gameId}:${l.teamId}`), b = teamPoss.get(`${l.gameId}:${l.oppId}`); l.poss = b ? (a + b) / 2 : a; }
console.log(`   possessions per game: ${f(mean(d1.map(l => l.poss)), 1)} (formula assumes ${GAME.possessions})`);
const m = within(d1, r => r.gs, [r => r.net * GAME.possessions / 100 * r.min / 200, r => r.home * r.min / 200]);
console.log(`   Game Score lost per point of "opponent net x ${GAME.possessions}/100 x minutes/200": ${f(-m[0], 2)} (formula assumes 1.00). ${m.n} lines, ${m.players} players.`);
console.log(`   home court, same units: ${f(m[1], 2)} points a side (formula assumes ${GAME.homeEdge})`);
const flat = within(d1, r => r.gs, [r => r.net, r => r.home]);
console.log(`   ignoring minutes, Game Score moves ${f(flat[0], 3)} per point of opponent net; by playing time: under 20 min ${f(within(reserves, r => r.gs, [r => r.net, r => r.home])[0], 3)}, 28+ min ${f(within(starters, r => r.gs, [r => r.net, r => r.home])[0], 3)}; per 40 minutes ${f(within(d1, r => r.gs / r.min * 40, [r => r.net, r => r.home])[0], 3)} (one fifth of ${GAME.possessions}/100 is ${f(GAME.possessions / 500, 3)})`);
const od = within(d1, r => r.gs / r.min * 40, [r => r.oO - avgO, r => r.oD - avgD, r => r.home]);
console.log(`   split by side, per 40 minutes: ${f(od[0], 3)} per point of opponent adjusted offense, ${f(od[1], 3)} per point of adjusted defense (lower defense = better)`);

// ---- 3. Non-Division-I opponents ----
console.log('\n3. NON-DIVISION-I OPPONENTS');
const gamesND = new Map();
for (const l of lines) if (l.net === null && l.teamNet !== null && l.oppPts !== null) { const k = `${l.gameId}:${l.teamId}`; if (!gamesND.has(k)) gamesND.set(k, l); }
const implied = [...gamesND.values()].map(g => g.teamNet - (100 * (g.teamPts - g.oppPts) / g.poss - 100 * GAME.homeEdge / GAME.possessions * g.home));
console.log(`   ${implied.length} games. By the final margin those opponents played like a net of: mean ${f(mean(implied), 1)}, median ${f(q(implied, 0.5), 1)}, middle half ${f(q(implied, 0.25), 1)} to ${f(q(implied, 0.75), 1)} (formula assumes ${GAME.nonD1Net})`);
const ndGap = val => { const by = new Map(); for (const r of reg) { if (!by.has(r.id)) by.set(r.id, { d: [], n: [] }); (r.net === null ? by.get(r.id).n : by.get(r.id).d).push(val(r)); }
  const x = [...by.values()].filter(g => g.d.length >= 4 && g.n.length).map(g => mean(g.n) - mean(g.d)); return { gap: mean(x), n: x.length }; };
console.log(`   same player, adjusted score in non-D-I games minus his Division I games: ${f(ndGap(r => r.adj).gap, 2)} Game Score (${ndGap(r => r.adj).n} players; 0 would be exact). Unadjusted: ${f(ndGap(r => r.gs).gap, 2)}`);

// ---- 4. Does it carry information, and what did each version leave behind? ----
console.log('\n4. VERSIONS COMPARED (same lines)');
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const versions = {
  'Game Score alone': l => l.gs,
  'first version: + 0.15 x opponent net, non-D-I -30': l => l.gs + 0.15 * (l.net === null ? -30 : l.net),
  'SHIPPED: matchup x minutes/200': l => l.adj,
};
const major = new Set(['ACC', 'Big 12', 'Big East', 'Big Ten', 'SEC']);
const confOf = l => (teams.get(l.teamId) || {}).conf;
const share = (a, t) => a.filter(t).length / (a.length || 1);
const key = l => `${l.id}:${l.gameId}`;
const firstTop = new Map(perDay.map(a => [a[0].date, new Set([...a].sort((x, y) => versions['first version: + 0.15 x opponent net, non-D-I -30'](y) - versions['first version: + 0.15 x opponent net, non-D-I -30'](x)).slice(0, 10).map(key))]));
for (const [name, val] of Object.entries(versions)) {
  const rate = l => clamp(GAME.scaleBase + GAME.scalePer * val(l), 20, 99);
  const all = within(d1, val, [r => r.net, r => r.home]), st = within(starters, val, [r => r.net, r => r.home]), rs = within(reserves, val, [r => r.net, r => r.home]);
  const tops = perDay.flatMap(a => [...a].sort((x, y) => val(y) - val(x)).slice(0, 10));
  const overlap = mean(perDay.map(a => [...a].sort((x, y) => val(y) - val(x)).slice(0, 10).filter(l => firstTop.get(a[0].date).has(key(l))).length));
  const by = new Map(); for (const r of reg) { if (!by.has(r.id)) by.set(r.id, { a: [], b: [] }); (r.date < mid ? by.get(r.id).a : by.get(r.id).b).push(val(r)); }
  const pairs = [...by.values()].filter(g => g.a.length >= 4 && g.b.length >= 4);
  console.log(`   ${name}\n      left over per point of opponent net: all ${f(all[0], 3)}, 28+ min players ${f(st[0], 3)}, under-20 min players ${f(rs[0], 3)}; home minus away ${f(2 * all[1], 2)} Game Score; non-D-I minus D-I, same player ${f(ndGap(val).gap, 2)}\n      average rating by opponent net (under -10 / -10 to 0 / 0 to 10 / 10+): ${oppQ.map(([lo, hi]) => f(mean(d1.filter(l => l.net >= lo && l.net < hi).map(rate)), 1)).join(' / ')}; home ${f(mean(d1.filter(l => l.home === 1).map(rate)), 1)}, away ${f(mean(d1.filter(l => l.home === -1).map(rate)), 1)}\n      nightly top-10: ${f(overlap, 1)} of 10 shared with the first version; five biggest conferences ${pct(share(tops, l => major.has(confOf(l))))}; vs non-D-I ${pct(share(tops, l => l.net === null))}; at 99: ${reg.filter(l => rate(l) >= 99).length}\n      a player's average before ${mid} vs after: r = ${f(corr(pairs.map(g => mean(g.a)), pairs.map(g => mean(g.b))), 3)} (${pairs.length} players)`);
}
{ const ovr = new Map(computeRatings(ds).players.map(p => [p.id, p])); const by = new Map(); for (const r of reg) { if (!by.has(r.id)) by.set(r.id, []); by.get(r.id).push(r.rating); }
  const pairs = [...by].filter(([id, v]) => v.length >= 6 && ovr.get(id) && ovr.get(id).qualified);
  console.log(`   a player's average Game rating vs his season OVR: r = ${f(corr(pairs.map(([, v]) => mean(v)), pairs.map(([id]) => ovr.get(id).ovr)), 3)} (${pairs.length} players with 6+ games)`); }

// ---- 5. Who it favours ----
console.log('\n5. BIAS');
const top = n => perDay.flatMap(a => [...a].sort((x, y) => y.rating - x.rating).slice(0, n));
console.log(`   guards are ${pct(share(reg.filter(l => l.grp), l => l.grp === 'G'))} of 10+ minute lines, ${pct(share(top(10).filter(l => l.grp), l => l.grp === 'G'))} of nightly top-10s, ${pct(share(top(25).filter(l => l.grp), l => l.grp === 'G'))} of top-25s. Mean rating: guards ${f(mean(reg.filter(l => l.grp === 'G').map(l => l.rating)), 1)}, forwards/centers ${f(mean(reg.filter(l => l.grp === 'F').map(l => l.rating)), 1)}`);
console.log(`   home ${f(mean(d1.filter(l => l.home === 1).map(l => l.rating)), 1)}, away ${f(mean(d1.filter(l => l.home === -1).map(l => l.rating)), 1)}, neutral ${f(mean(d1.filter(l => l.home === 0).map(l => l.rating)), 1)} (Division I games)`);
console.log(`   winners ${f(mean(reg.filter(l => l.oppPts !== null && l.teamPts > l.oppPts).map(l => l.rating)), 1)}, losers ${f(mean(reg.filter(l => l.oppPts !== null && l.teamPts < l.oppPts).map(l => l.rating)), 1)}; nightly top-10s from the winning team: ${pct(share(top(10).filter(l => l.oppPts !== null), l => l.teamPts > l.oppPts))}`);
console.log(`   nightly top-10s against non-D-I opponents: ${pct(share(top(10), l => l.net === null))} (they are ${pct(share(reg, l => l.net === null))} of lines)`);
console.log(`   five biggest conferences: ${pct(share(reg, l => major.has(confOf(l))))} of lines, ${pct(share(top(10), l => major.has(confOf(l))))} of nightly top-10s`);
console.log('   mean rating by opponent adjusted net (10+ min): ' + oppQ.map(([lo, hi]) => `${lo === -99 ? 'under -10' : hi === 99 ? '10+' : `${lo} to ${hi}`}: ${f(mean(d1.filter(l => l.net >= lo && l.net < hi).map(l => l.rating)), 1)}`).join(', '));
console.log('   share of nightly top-10s by opponent adjusted net:  ' + oppQ.map(([lo, hi]) => `${lo === -99 ? 'under -10' : hi === 99 ? '10+' : `${lo} to ${hi}`}: ${pct(share(top(10).filter(l => l.net !== null), l => l.net >= lo && l.net < hi))} (of lines ${pct(share(d1, l => l.net >= lo && l.net < hi))})`).join(', '));


console.log('\n6. SCALE');
for (const [base, per] of [[GAME.scaleBase, GAME.scalePer], [54, 1.7], [50, 1.7]]) {
  const r = reg.map(l => clamp(base + per * l.adj, 20, 99));
  console.log(`   ${base} + ${per} x: mean ${f(mean(r), 1)}, SD ${f(sd(r), 1)}, at 99: ${r.filter(v => v >= 99).length} lines (${f(r.filter(v => v >= 99).length / perDay.length, 1)} a night), 86+: ${pct(r.filter(v => v >= 86).length / r.length)}, under 50: ${pct(r.filter(v => v < 50).length / r.length)}`);
}
