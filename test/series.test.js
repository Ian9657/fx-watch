import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSpikes, thin, extremes, stalled } from '../public/js/series.js';

test('thinning keeps every low and high, the ends and the order', () => {
  const rows = Array.from({ length: 13_000 }, (_, i) => [i, 9 + Math.sin(i / 900) / 100]);
  rows[7001][1] = 8.5; // one brief low
  rows[4003][1] = 9.4;
  const kept = thin(rows, 1, 900);
  assert.ok(kept.length <= 902, `${kept.length} rows`);
  assert.deepEqual(extremes(kept, 1), { low: rows[7001], high: rows[4003] });
  assert.deepEqual([kept[0], kept.at(-1)], [rows[0], rows.at(-1)]);
  assert.ok(kept.every((r, i) => !i || r[0] > kept[i - 1][0]));
  assert.equal(thin(rows.slice(0, 900), 1, 900).length, 900);
});

test('a lone wrong quote is dropped, a real move and a brief small low are not', () => {
  const clean = prices => cleanSpikes(prices.map((p, i) => [i, p])).map(r => r[1]);
  assert.deepEqual(clean([8.9, 7.9, 8.91]), [8.9, null, 8.91]);
  assert.deepEqual(clean([8.9, 8.7, 8.71]), [8.9, 8.7, 8.71]);
  assert.deepEqual(clean([8.9, 8.85, 8.9]), [8.9, 8.85, 8.9]);
  assert.deepEqual(clean([8.9, null, 7.9, 8.9]), [8.9, null, null, 8.9]);
  assert.deepEqual(cleanSpikes([]), []);
});

test("a quote is stalled only in CITIC's working day, once hours old", () => {
  const at = s => Date.parse(`${s}+08:00`), old = h => t => t - h * 3600_000;
  const noon = at('2026-11-11T14:00:00'); // a Wednesday
  assert.equal(stalled(old(4)(noon), noon), true);
  assert.equal(stalled(old(2)(noon), noon), false);
  assert.equal(stalled(0, noon), false);
  for (const t of ['2026-11-11T03:00:00', '2026-11-11T20:00:00', '2026-11-14T14:00:00']) assert.equal(stalled(old(9)(at(t)), at(t)), false);
});
