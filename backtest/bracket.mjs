// Checks the pieces the bracket is built on, using the game days cached by backtest/game.mjs (run that first).
//   node backtest/bracket.mjs
// 1. Do the ratings' expected margins match real margins, and is 11 points the right scatter?
// 2. Are the win chances honest (games called 70% won about 70% of the time)?
// 3. Prints the field the formula picks from those results.
import { readFileSync, readdirSync } from 'node:fs';
import { BRACKET, GAME, computeBracket, winChance } from '../public/formula.js';
import { buildResults } from '../src/ingest.js';

const dir = new URL('./data/game/', import.meta.url);
const ds = JSON.parse(readFileSync(new URL('dataset.json', dir)));
const days = readdirSync(dir).filter(f => f.startsWith('day-')).map(f => JSON.parse(readFileSync(new URL(f, dir))));
const games = buildResults(ds.teams, days);
const net = new Map(ds.teams.map(t => [t.id, t.adjNet]));
const mean = a => a.reduce((s, v) => s + v, 0) / (a.length || 1);
const f = (v, d = 2) => v.toFixed(d);

const rows = games.map(([date, a, b, site, ap, bp]) => ({ ...winChance(net.get(a), net.get(b), site), actual: ap - bp, won: ap > bp ? 1 : 0, site }));
console.log(`${games.length} games between Division I teams, ${days.length} game days. Ratings are the current ones, which include these games.\n`);
console.log('1. EXPECTED MARGIN vs REAL MARGIN');
const mx = mean(rows.map(r => r.margin)), my = mean(rows.map(r => r.actual));
const slope = rows.reduce((s, r) => s + (r.margin - mx) * (r.actual - my), 0) / rows.reduce((s, r) => s + (r.margin - mx) ** 2, 0);
const resid = rows.map(r => r.actual - r.margin);
console.log(`   real margin per point of expected margin: ${f(slope)} (1.00 is exact); average miss ${f(mean(resid))} points; scatter (SD of the miss) ${f(Math.sqrt(mean(resid.map(v => v * v))), 1)} points (formula assumes ${BRACKET.marginSd})`);
const homeGames = rows.filter(r => r.site === 'h');
console.log(`   home teams: expected to win by ${f(mean(homeGames.map(r => r.margin)), 1)}, won by ${f(mean(homeGames.map(r => r.actual)), 1)} (${homeGames.length} games; home edge assumed ${GAME.homeEdge})`);
console.log('\n2. WIN CHANCES (each game counted from the favourite\'s side)');
const fav = rows.map(r => (r.p >= 0.5 ? r : { p: 1 - r.p, won: 1 - r.won }));
console.log('   chance given     games   favourite won');
for (const [lo, hi] of [[0.5, 0.6], [0.6, 0.7], [0.7, 0.8], [0.8, 0.9], [0.9, 0.97], [0.97, 1.01]]) {
  const g = fav.filter(r => r.p >= lo && r.p < hi);
  console.log(`   ${`${Math.round(lo * 100)}-${Math.min(100, Math.round(hi * 100))}%`.padEnd(14)} ${String(g.length).padStart(6)}   ${f(100 * mean(g.map(r => r.won)), 1)}% (average chance given ${f(100 * mean(g.map(r => r.p)), 1)}%)`);
}
console.log(`   favourites won ${f(100 * mean(fav.map(r => r.won)), 1)}%; average chance given ${f(100 * mean(fav.map(r => r.p)), 1)}%`);
for (const sd of [9, 10, 11, 12, 13]) { const ll = mean(rows.map(r => { const p = winChance(0, 0, 'n').p && Math.min(0.9999, Math.max(0.0001, winChance(r.margin, 0, 'n', { possessions: 100, homeEdge: 0 }, { marginSd: sd }).p)); return -(r.won ? Math.log(p) : Math.log(1 - p)); }));
  console.log(`   scatter ${sd}: log loss ${f(ll, 4)}${sd === BRACKET.marginSd ? '  <- shipped' : ''}`); }

console.log('\n3. THE FIELD');
const b = computeBracket({ ...ds, games });
const name = id => b.teams.find(t => t.id === id).name;
console.log(`   bubble team: rated like ${b.bubble.team} (adjusted net ${b.bubble.adjNet}); ${b.autoBids} automatic bids, ${b.atLargeBids} at-large`);
for (let s = 1; s <= 16; s++) console.log(`   ${String(s).padStart(2)}  ${b.field.filter(t => t.seed === s).map(t => `${t.name}${t.bid === 'auto' ? '*' : ''}${t.playIn ? '^' : ''} (${t.wins}-${t.losses}, ${t.wab >= 0 ? '+' : ''}${f(t.wab)})`).join(', ')}`);
console.log('   * automatic bid   ^ First Four');
console.log(`   last four byes: ${b.lastFourByes.map(name).join(', ')}\n   last four in: ${b.lastFourIn.map(name).join(', ')}\n   first four out: ${b.firstFourOut.map(name).join(', ')}\n   next four out: ${b.nextFourOut.map(name).join(', ')}`);
console.log('   bids: ' + Object.entries(b.byConf).sort((x, y) => y[1] - x[1]).filter(([, n]) => n > 1).map(([c, n]) => `${c} ${n}`).join(', ') + `; one-bid conferences: ${Object.values(b.byConf).filter(n => n === 1).length}`);
const inField = new Set(b.field.map(t => t.id));
const top = [...b.teams].sort((x, y) => x.netRank - y.netRank);
console.log(`   best teams by adjusted net left out: ${top.filter(t => !inField.has(t.id)).slice(0, 6).map(t => `${t.name} (net #${t.netRank}, WAB #${t.rank}, ${t.wins}-${t.losses})`).join('; ')}`);
console.log(`   lowest-rated at-large teams: ${b.field.filter(t => t.bid === 'at-large').sort((x, y) => y.netRank - x.netRank).slice(0, 6).map(t => `${t.name} (net #${t.netRank}, WAB #${t.rank}, ${t.wins}-${t.losses})`).join('; ')}`);
