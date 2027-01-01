// Generates an obviously-fake dataset so the site and tests run before an API key exists.
import { writeFileSync } from 'node:fs';
let seed = 20261231;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const norm = (m = 0, s = 1) => m + s * Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
const r1 = v => Math.round(v * 10) / 10;
const confs = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').slice(0, 24).map(c => `Demo Conf ${c}`);
const teams = [], players = [];
let pid = 1;
for (let i = 1; i <= 300; i++) {
  const conf = confs[(i - 1) % confs.length];
  const confStr = norm(0, 6) * 0 + (12 - ((i - 1) % confs.length)) * 0.9;
  const q = norm(confStr, 7);                   // true team quality
  const games = 12 + Math.floor(rnd() * 3);
  const sos = r1(norm(confStr * 0.5, 2.5));
  const adjNet = r1(q + norm(0, 2));
  const wins = Math.max(0, Math.min(games, Math.round(games * (0.5 + (adjNet - sos) / 45) + norm(0, 1))));
  teams.push({ id: i, name: `Demo Team ${String(i).padStart(3, '0')}`, conf, games, wins, losses: games - wins,
    adjO: r1(108 + adjNet / 2), adjD: r1(108 - adjNet / 2), adjNet, sos });
  const shares = [33, 31, 29, 27, 24, 19, 14, 10, 6, 4, 2, 1];
  shares.forEach((mpgBase, k) => {
    const talent = norm(q / 9, 0.8) + (5 - k) * 0.12;
    const mpg = Math.max(0.5, mpgBase + norm(0, 2));
    const g = Math.max(1, games - (k > 8 ? Math.floor(rnd() * 6) : Math.floor(rnd() * 2)));
    const min = Math.round(mpg * g);
    const big = rnd() < 0.35;
    const usg = Math.max(8, norm(19 + talent * 2.2, 4));
    const ts = Math.max(0.3, norm(0.545 + talent * 0.02, 0.05));
    const ortg = Math.max(60, norm(104 + talent * 6, 9));
    const drtg = norm(104 - talent * 2.5 - q * 0.35, 4);
    const per = (rate, sd) => Math.max(0, Math.round((min / 40) * Math.max(0, norm(rate, sd))));
    const pts = Math.round((min / 40) * usg * 0.95 * (ts / 0.545));
    players.push({ id: pid, name: `Demo Player ${String(pid).padStart(4, '0')}`, teamId: i,
      pos: big ? (rnd() < 0.5 ? 'F' : 'C') : 'G', g, gs: k < 5 ? g : 0, min, pts,
      reb: per(big ? 10.5 : 5, 2), ast: per(big ? 1.8 : 4.2, 1.5), tov: per(2.6, 0.9),
      stl: per(1.5, 0.6), blk: per(big ? 1.6 : 0.4, 0.5),
      usg: r1(usg), ortg: r1(ortg), drtg: r1(drtg), ts: Math.round(ts * 1000) / 1000 });
    pid++;
  });
}
const out = { meta: { season: 2027, seasonLabel: '2026-27', updatedAt: '2026-12-31T00:00:00Z', demo: true,
  source: 'Synthetic demo data. Not real players, teams, or stats.' }, teams, players };
writeFileSync(new URL('../public/demo-dataset.json', import.meta.url), JSON.stringify(out));
console.log(teams.length, 'teams', players.length, 'players');
