import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rampColor, shadeSample, shadeMap, LAND_RAMP, SUN } from '../docs/js/shade.js';
import { FRAGMENT_SOURCE, VERTEX_SOURCE } from '../docs/js/gl.js';
import { createSim } from '../docs/js/sim.js';
import { hillySim } from './helpers.js';

test('the elevation ramp hits its stops and clamps at both ends', () => {
  for (const [t, r, g, b] of LAND_RAMP) assert.deepEqual(rampColor(t), [r, g, b]);
  assert.deepEqual(rampColor(-5), LAND_RAMP[0].slice(1));
  assert.deepEqual(rampColor(NaN), LAND_RAMP[0].slice(1));
  assert.deepEqual(rampColor(9), LAND_RAMP.at(-1).slice(1));
});

test('ramp stops are increasing and colors are in range', () => {
  for (let k = 1; k < LAND_RAMP.length; k++) assert.ok(LAND_RAMP[k][0] > LAND_RAMP[k - 1][0]);
  for (const stop of LAND_RAMP) for (const c of stop.slice(1)) assert.ok(c >= 0 && c <= 1);
});

test('the sun is a unit vector above the horizon', () => {
  assert.ok(Math.abs(Math.hypot(...SUN) - 1) < 1e-9);
  assert.ok(SUN[2] > 0.3);
});

test('a sun-facing slope is brighter than a slope facing away', () => {
  const a = [0, 0, 0], b = [0, 0, 0];
  shadeSample(a, 0, 10, 0.5, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  shadeSample(b, 0, 10, -0.5, -0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  assert.ok(a[0] + a[1] + a[2] > b[0] + b[1] + b[2]);
});

test('cells below sea level render blue even before any water has run', () => {
  const out = [0, 0, 0];
  shadeSample(out, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0);
  assert.ok(out[2] > out[0], 'blue should dominate red under the sea');
});

test('shadeMap writes opaque, finite pixels at grid size and upscaled', () => {
  const sim = hillySim(16, 16);
  sim.d.fill(0.3);
  for (const size of [16, 40]) {
    const rgba = new Uint8ClampedArray(size * size * 4);
    shadeMap(sim, { sea: 3, time: 1 }, rgba, size, size);
    for (let i = 3; i < rgba.length; i += 4) assert.equal(rgba[i], 255);
    let lum = 0;
    for (let i = 0; i < rgba.length; i += 4) lum += rgba[i] + rgba[i + 1] + rgba[i + 2];
    assert.ok(lum > 0);
  }
});

test('shadeMap survives extreme field values', () => {
  const sim = createSim(8, 8);
  sim.b.fill(1e4); sim.d.fill(1e3); sim.s.fill(1e3); sim.u.fill(1e3); sim.alluv.fill(1e3); sim.hard.fill(1);
  const rgba = new Uint8ClampedArray(8 * 8 * 4);
  shadeMap(sim, { sea: -10 }, rgba, 8, 8);
  assert.ok(rgba.every((x) => x >= 0 && x <= 255));
});

test('the WebGL2 shaders are generated with every ramp stop and no bad numbers', () => {
  assert.ok(VERTEX_SOURCE.startsWith('#version 300 es'));
  assert.ok(FRAGMENT_SOURCE.startsWith('#version 300 es'));
  assert.ok(!/NaN|undefined|Infinity/.test(FRAGMENT_SOURCE));
  for (const [t] of LAND_RAMP.slice(1)) assert.ok(FRAGMENT_SOURCE.includes(t.toFixed(4)));
  assert.equal((FRAGMENT_SOURCE.match(/\{/g) || []).length, (FRAGMENT_SOURCE.match(/\}/g) || []).length);
});

test('strata tint land by band, and only when strata are on', () => {
  const plain = [0, 0, 0], soft = [0, 0, 0], cap = [0, 0, 0];
  shadeSample(plain, 0, 10.2, 0.3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3.2);
  shadeSample(soft, 0, 10.2, 0.3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 3.2); // phase 0.19: soft bed
  shadeSample(cap, 0, 12.5, 0.3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 3.2); // phase 0.91: caprock
  assert.ok(soft[0] - soft[2] > plain[0] - plain[2], 'soft beds read redder than the plain ramp');
  assert.ok(cap[2] > soft[2] + 0.1, 'caprock is paler than the soft bed below it');
});

test('shorelines follow the ground, not the blocky interpolated depth', () => {
  // ground rises 2 per cell, the sea stands at 7: cells 0..3 are under water
  const w = 8;
  const wet = createSim(w, w);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) { wet.b[y * w + x] = 2 * x; wet.d[y * w + x] = Math.max(0, 7 - 2 * x); }
  const dry = createSim(w, w);
  dry.b.set(wet.b);
  const size = 64;
  const a = new Uint8ClampedArray(size * size * 4), b = new Uint8ClampedArray(size * size * 4);
  shadeMap(wet, { sea: 7 }, a, size, size);
  shadeMap(dry, { sea: 7 }, b, size, size);
  // every pixel whose interpolated ground is clearly above the sea must look dry
  for (let px = 0; px < size; px++) {
    const gx = (px + 0.5) * (w / size) - 0.5;
    if (2 * gx < 7.3) continue;
    const o = (20 * size + px) * 4;
    assert.deepEqual([a[o], a[o + 1], a[o + 2]], [b[o], b[o + 1], b[o + 2]], `water drawn on land at x=${gx.toFixed(2)}`);
  }
});

test('the WebGL2 shader mirrors the strata and shoreline terms', () => {
  assert.match(FRAGMENT_SOURCE, /uniform float uStrata;/);
  assert.match(FRAGMENT_SOURCE, /smoothstep\(0\.5, 0\.6, phase - band\)/);
  assert.match(FRAGMENT_SOURCE, /step\(0\.1500, dq\)/);
});
