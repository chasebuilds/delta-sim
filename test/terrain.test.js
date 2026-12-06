import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateTerrain, rasterizeSprings, terrace, PRESETS, PRESET_IDS, RELIEF } from '../docs/js/terrain.js';
import { strataHardness } from '../docs/js/sim.js';
import { sum } from './helpers.js';

test('every preset has a label and sane defaults', () => {
  assert.deepEqual(PRESET_IDS, ['range', 'plateau', 'volcano', 'canyon', 'random']);
  for (const id of PRESET_IDS) {
    const p = PRESETS[id];
    assert.ok(p.label.length > 2);
    assert.ok(p.sea >= 0 && p.sea <= 0.7);
    assert.ok(p.rain >= 0 && p.rain <= 1);
    assert.ok(p.strata >= 0 && p.strata <= 1);
  }
});

for (const id of PRESET_IDS) {
  test(`preset ${id} is deterministic, finite and in range`, () => {
    const a = generateTerrain(id, 99, 64);
    const b = generateTerrain(id, 99, 64);
    assert.deepEqual(a.height, b.height);
    assert.deepEqual(a.springs, b.springs);
    for (let i = 0; i < a.height.length; i++) {
      assert.ok(Number.isFinite(a.height[i]) && a.height[i] >= 0 && a.height[i] <= RELIEF * 1.5);
      assert.ok(a.hard[i] >= 0 && a.hard[i] <= 1);
    }
    assert.equal(a.preset, id);
  });
}

test('different seeds give different terrain', () => {
  const a = generateTerrain('random', 1, 48);
  const b = generateTerrain('random', 2, 48);
  let diff = 0;
  for (let i = 0; i < a.height.length; i++) diff += Math.abs(a.height[i] - b.height[i]);
  assert.ok(diff / a.height.length > 0.5);
});

test('presets have both land and sea at their default sea level', () => {
  for (const id of PRESET_IDS) {
    const t = generateTerrain(id, 2024, 64);
    const sea = t.sea * RELIEF;
    let below = 0;
    for (const h of t.height) if (h < sea) below++;
    const frac = below / t.height.length;
    assert.ok(frac > 0.03 && frac < 0.85, `${id}: ${frac}`);
  }
});

test('springs sit on high ground inside the map', () => {
  const t = generateTerrain('range', 5, 96);
  assert.ok(t.springs.length >= 1);
  let mean = 0;
  for (const h of t.height) mean += h;
  mean /= t.height.length;
  for (const sp of t.springs) {
    assert.ok(sp.x >= 0 && sp.x < 96 && sp.y >= 0 && sp.y < 96);
    assert.ok(t.height[sp.y * 96 + sp.x] > mean);
  }
});

test('unknown presets fall back to random', () => {
  assert.equal(generateTerrain('nope', 1, 16).preset, 'random');
});

test('text seeds work', () => {
  const a = generateTerrain('volcano', 'island', 32);
  const b = generateTerrain('volcano', 'island', 32);
  assert.deepEqual(a.height, b.height);
});

test('non-square grids are supported', () => {
  const t = generateTerrain('canyon', 3, 40, 24);
  assert.equal(t.height.length, 960);
});

test('rasterizeSprings spreads exactly the spring rate', () => {
  const field = new Float32Array(30 * 30);
  rasterizeSprings(field, 30, 30, [{ x: 10, y: 10, rate: 2 }, { x: 0, y: 29, rate: 1 }]);
  assert.ok(Math.abs(sum(field) - 3) < 1e-5);
  assert.ok(field[10 * 30 + 10] > field[10 * 30 + 12]);
});

test('rasterizeSprings ignores invalid springs and clears old values', () => {
  const field = new Float32Array(100).fill(9);
  rasterizeSprings(field, 10, 10, [{ x: NaN, y: 1, rate: 1 }, { x: 5, y: 5, rate: 0 }, { x: 50, y: 50, rate: 1 }]);
  assert.equal(sum(field), 0);
});

test('terrace is monotonic, keeps band edges and puts the steep riser in the hard rock', () => {
  const P = 3.2;
  let prev = -Infinity;
  for (let z = 0; z < 20; z += 0.01) {
    const t = terrace(z, P);
    assert.ok(t >= prev - 1e-9, `not monotonic at ${z}`);
    prev = t;
  }
  for (let k = 0; k < 6; k++) assert.ok(Math.abs(terrace(k * P, P) - k * P) < 1e-9);
  // the steepest stretch of every step lies where the solver makes the rock hard
  for (let k = 0; k < 4; k++) {
    let best = 0, at = 0;
    for (let f = 0; f < 1; f += 0.01) {
      const slope = terrace((k + f + 0.01) * P, P) - terrace((k + f) * P, P);
      if (slope > best) { best = slope; at = terrace((k + f) * P, P); }
    }
    assert.ok(strataHardness(at, 1, P) > 0.9, `riser of band ${k} is in soft rock`);
  }
});

test('canyon country is terraced: most of the ground sits on gentle benches', () => {
  const t = generateTerrain('canyon', 2024, 128);
  const P = PRESETS.canyon.strataPeriod;
  let bench = 0, land = 0;
  for (const z of t.height) {
    if (z < t.sea * RELIEF) continue;
    land++;
    if (strataHardness(z, 1, P) < 0.5) bench++;
  }
  // a smooth ramp would put about half the land in each half of the bands
  assert.ok(bench / land > 0.65, `bench fraction ${bench / land}`);
});
