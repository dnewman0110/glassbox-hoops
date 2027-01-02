import test from 'node:test';
import assert from 'node:assert/strict';
import { COURT_ORDERS, ORDER_SOURCES, courtOrders } from '../public/courtorders.js';

test('every court order names a player, a team, the order, a date and a source', () => {
  for (const o of COURT_ORDERS) {
    assert.ok(o.name && o.team && o.order, JSON.stringify(o));
    assert.match(o.asOf, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(ORDER_SOURCES[o.src] || /^https:\/\//.test(o.src), o.name);
  }
});

test('court orders tag the right player and never a namesake', () => {
  const players = [
    { id: 1, name: 'Tarence Guinyard', team: 'Duquesne' },
    { id: 2, name: 'Roddy Gayle', team: 'Michigan' },          // list says "Roddy Gayle Jr."
    { id: 3, name: 'Tre White', team: 'Kansas' },
    { id: 4, name: 'Tre White', team: 'Somewhere Else' },      // same name, different man
    { id: 5, name: 'Jordan Pope', team: 'Oregon State' },      // right name, wrong school: not tagged
    { id: 6, name: 'Nobody Listed', team: 'Duquesne' },
  ];
  const m = courtOrders(players);
  assert.deepEqual([...m.keys()].sort(), ['1', '2', '3']);
  assert.match(m.get('1').order, /injunction/);
});
