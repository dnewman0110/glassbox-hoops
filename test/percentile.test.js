import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDist, percentile, PCT_MIN_MINUTES } from '../public/shared.js';

test('buildDist keeps 10+ minute lines per conference, sorted', () => {
  const d = buildDist([
    { conf: 'A-10', min: 30, rating: 70.04 }, { conf: 'A-10', min: 12, rating: 55 },
    { conf: 'A-10', min: PCT_MIN_MINUTES - 1, rating: 99 }, // cameo: excluded
    { conf: 'MWC', min: 25, rating: 60 }, { conf: '', min: 30, rating: 80 },
  ]);
  assert.deepEqual(d, { 'A-10': [55, 70], MWC: [60] });
});

test('percentile is the share strictly below, as a whole number', () => {
  const s = [40, 50, 50, 60, 70, 80, 90, 95, 97, 99];
  assert.equal(percentile(s, 50), 10);   // beats only the 40
  assert.equal(percentile(s, 96), 80);
  assert.equal(percentile(s, 100), 100);
  assert.equal(percentile(s, 10), 0);
  assert.equal(percentile([], 70), null);
  assert.equal(percentile(undefined, 70), null);
});
