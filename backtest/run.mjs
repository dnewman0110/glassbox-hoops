// Runs the site's real formula (../public/formula.js) over the prepared datasets.
// "v1" is the first formula, kept here only so the backtest can show what changed.
import { readFileSync, writeFileSync } from 'node:fs';
import * as v2 from '../public/formula.js';
import * as v1 from './formula_v1.js';
const data = f => new URL(`./data/${f}`, import.meta.url);
const V = {
  'v1: first formula (8 separate inputs, no position adjustment)': [v1, {}],
  'v2a: offensive load only': [v2, { positionRelative: [] }],
  'v2b: + position-relative rebounding, stocks': [v2, { positionRelative: ['reb', 'stk'] }],
  'SHIPPED: + position-relative rebounding, stocks, defense': [v2, {}],
  'v2d: + position-relative everything but schedule': [v2, { positionRelative: ['off', 'def', 'ts', 'ato', 'reb', 'stk'] }],
};
const blends = { 'roster only': [100, 0], 'roster 80 / results 20': [80, 20], 'roster 60 / results 40': [60, 40],
  'SHIPPED roster 40 / results 60': [40, 60], 'roster 20 / results 80': [20, 80], 'results only (adjusted net rating)': [0, 100] };
const out = { variants: {}, blends: {} };
for (const name of ['2025_full', '2025_pre', '2025_post', '2026_full', '2026_pre', '2026_post']) {
  const ds = JSON.parse(readFileSync(data(`${name}.json`)));
  for (const [k, [f, s]] of Object.entries(V)) {
    const roster = f.computeRatings(ds, { ...s, teamRoster: 100, teamResults: 0 }), r = f.computeRatings(ds, s);
    (out.variants[k] ||= {})[name] = { roster: Object.fromEntries(roster.teams.map(t => [t.id, t.Z])), blend: Object.fromEntries(r.teams.map(t => [t.id, t.Z])),
      teams: r.teams.slice(0, 10).map(t => [t.name, t.ovr]),
      players: r.players.map(p => ({ id: p.id, name: p.name, team: p.team, pos: p.pos, mpg: p.mpg, q: p.qualified, ovr: p.ovr, rank: p.rank, ppg: p.ppg, rpg: p.rpg, apg: p.apg })) };
  }
  if (name.endsWith('_pre')) for (const [k, [a, b]] of Object.entries(blends)) {
    (out.blends[k] ||= {})[name] = Object.fromEntries(v2.computeRatings(ds, { teamRoster: a, teamResults: b }).teams.map(t => [t.id, t.Z]));
  }
}
writeFileSync(data('ratings.json'), JSON.stringify(out)); console.log('wrote data/ratings.json');
