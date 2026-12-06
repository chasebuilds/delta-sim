import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSim, step, thermalStep, resolveParams, resetWater, totals, maxSlope, sanitize,
  sampleField, sampleProfile, strataHardness, applyBedChange, DEFAULT_PARAMS, SEA_OFF, DIRS,
} from '../docs/js/sim.js';
import { hillySim, closedParams, sum, allFinite } from './helpers.js';

test('createSim rejects tiny or invalid grids', () => {
  assert.throws(() => createSim(2, 10), RangeError);
  assert.throws(() => createSim(10.5, 10), RangeError);
  assert.throws(() => createSim('a', 10), RangeError);
});

test('createSim allocates zeroed typed arrays', () => {
  const sim = createSim(8, 5);
  assert.equal(sim.n, 40);
  for (const k of ['b', 'd', 's', 'hard', 'spring', 'alluv', 'flow', 'u', 'v']) {
    assert.ok(sim[k] instanceof Float32Array);
    assert.equal(sim[k].length, 40);
    assert.equal(sum(sim[k]), 0);
  }
  assert.equal(sim.f.length, 40 * 8);
});

test('eight pipe directions are distinct unit steps with opposites', () => {
  const keys = new Set(DIRS.map(([x, y]) => `${x},${y}`));
  assert.equal(keys.size, 8);
  for (const [x, y] of DIRS) {
    assert.ok(Math.abs(x) <= 1 && Math.abs(y) <= 1 && (x || y));
    assert.ok(keys.has(`${-x},${-y}`));
  }
});

test('resolveParams fills defaults and clamps unsafe values', () => {
  const p = resolveParams({ dt: 99, rain: -1, erosion: 1e9, damping: 2, talus: 0, seaLevel: NaN, hardResist: 1 });
  assert.equal(p.dt, 0.2);
  assert.equal(p.rain, 0);
  assert.equal(p.erosion, 5);
  assert.equal(p.damping, 1);
  assert.ok(p.talus > 0);
  assert.equal(p.seaLevel, SEA_OFF);
  assert.ok(p.hardResist < 1);
  assert.equal(resolveParams().capacity, DEFAULT_PARAMS.capacity);
  assert.equal(resolveParams({ dt: 'x' }).dt, DEFAULT_PARAMS.dt);
});

test('water volume is conserved in a closed box with no rain', () => {
  const sim = hillySim(40);
  sim.d.fill(0.5);
  for (let i = 0; i < 200; i += 7) sim.d[i] += 3;
  const p = closedParams();
  const before = sum(sim.d);
  for (let k = 0; k < 300; k++) step(sim, p);
  const after = sum(sim.d);
  assert.ok(Math.abs(after - before) / before < 1e-4, `${before} -> ${after}`);
});

test('water conservation holds with erosion and thermal switched off too', () => {
  const sim = hillySim(32, 32, 3);
  sim.d.fill(0.2);
  const p = closedParams({ erosion: 0, thermal: 0 });
  const before = sum(sim.d);
  for (let k = 0; k < 400; k++) step(sim, p);
  assert.ok(Math.abs(sum(sim.d) - before) / before < 1e-4);
});

test('terrain plus sediment is conserved in a closed box', () => {
  const sim = hillySim(40, 40, 11, 20);
  sim.d.fill(0.3);
  for (let i = 0; i < sim.n; i += 13) sim.d[i] += 2;
  const p = closedParams({ erosion: 2 });
  const before = sum(sim.b) + sum(sim.s);
  for (let k = 0; k < 300; k++) step(sim, p);
  const after = sum(sim.b) + sum(sim.s);
  assert.ok(sim.stats.eroded > 0.1, 'the test needs real erosion to mean anything');
  assert.ok(Math.abs(after - before) / before < 1e-4, `${before} -> ${after}`);
});

test('sediment accounting matches eroded minus deposited', () => {
  const sim = hillySim(32, 32, 4, 20);
  sim.d.fill(0.4);
  const p = closedParams({ thermal: 0 });
  for (let k = 0; k < 200; k++) step(sim, p);
  const suspended = sum(sim.s);
  assert.ok(Math.abs(suspended - (sim.stats.eroded - sim.stats.deposited)) < 1e-2 * Math.max(1, sim.stats.eroded));
});

test('water flows downhill on a tilted plane', () => {
  const w = 40, h = 12;
  const sim = createSim(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sim.b[y * w + x] = x * 0.5;
  for (let y = 0; y < h; y++) for (let x = 30; x < 36; x++) sim.d[y * w + x] = 1;
  const centroid = () => {
    let m = 0, mx = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { m += sim.d[y * w + x]; mx += x * sim.d[y * w + x]; }
    return mx / m;
  };
  const c0 = centroid();
  const p = closedParams({ erosion: 0, thermal: 0 });
  for (let k = 0; k < 20; k++) step(sim, p);
  assert.ok(centroid() < c0 - 3, `centroid ${c0} -> ${centroid()}`);
  let uSum = 0;
  for (let i = 0; i < sim.n; i++) uSum += sim.u[i];
  assert.ok(uSum < 0, 'velocity should point toward lower x');
});

test('water flows diagonally downhill too (no axis bias)', () => {
  const w = 30;
  const sim = createSim(w, w);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) sim.b[y * w + x] = (x + y) * 0.4;
  sim.d[25 * w + 25] = 4;
  const p = closedParams({ erosion: 0, thermal: 0 });
  for (let k = 0; k < 10; k++) step(sim, p);
  let mx = 0, my = 0, m = 0;
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) { const d = sim.d[y * w + x]; m += d; mx += x * d; my += y * d; }
  assert.ok(mx / m < 24 && my / m < 24);
  assert.ok(Math.abs(mx / m - my / m) < 0.5, 'symmetric slope should give symmetric flow');
});

test('a lake on flat ground stays level', () => {
  const sim = createSim(20, 20);
  sim.d.fill(1);
  const p = closedParams();
  for (let k = 0; k < 50; k++) step(sim, p);
  for (let i = 0; i < sim.n; i++) assert.ok(Math.abs(sim.d[i] - 1) < 1e-5);
  assert.equal(sim.stats.eroded, 0);
});

test('water depth never goes negative', () => {
  const sim = hillySim(30, 30, 9, 30);
  for (let i = 0; i < sim.n; i += 3) sim.d[i] = 5;
  const p = closedParams({ dt: 0.2, erosion: 3 });
  for (let k = 0; k < 200; k++) {
    step(sim, p);
    for (let i = 0; i < sim.n; i++) assert.ok(sim.d[i] >= 0 && sim.s[i] >= 0);
  }
});

test('rain adds exactly rain * dt per cell per step', () => {
  const sim = createSim(10, 10);
  const p = closedParams({ rain: 0.5, erosion: 0, thermal: 0 });
  step(sim, p);
  assert.ok(Math.abs(sum(sim.d) - 0.5 * p.dt * 100) < 1e-4);
});

test('springs add their rate times dt', () => {
  const sim = createSim(10, 10);
  sim.spring[55] = 3;
  const p = closedParams({ erosion: 0, thermal: 0 });
  for (let k = 0; k < 10; k++) step(sim, p);
  assert.ok(Math.abs(sum(sim.d) - 3 * p.dt * 10) < 1e-4);
});

test('evaporation removes water', () => {
  const sim = createSim(10, 10);
  sim.d.fill(1);
  const p = closedParams({ evaporation: 1 });
  step(sim, p);
  assert.ok(Math.abs(sum(sim.d) - 100 * (1 - p.dt)) < 1e-3);
});

test('the sea holds cells below sea level at the sea surface', () => {
  const sim = createSim(10, 10);
  for (let i = 0; i < sim.n; i++) sim.b[i] = i % 10; // ramp 0..9 along x
  const p = closedParams({ seaLevel: 4, erosion: 0, thermal: 0 });
  step(sim, p);
  for (let x = 0; x < 3; x++) assert.ok(Math.abs(sim.b[x] + sim.d[x] - 4) < 0.05, `x=${x}`);
  for (let x = 6; x < 10; x++) assert.ok(sim.d[x] < 1e-3);
});

test('open edges drain water off the map', () => {
  const sim = createSim(12, 12);
  sim.d.fill(1);
  const p = resolveParams({ openEdges: true, evaporation: 0, erosion: 0, thermal: 0 });
  for (let k = 0; k < 100; k++) step(sim, p);
  assert.ok(sum(sim.d) < 144 * 0.9);
  assert.ok(sim.stats.drainedWater > 10);
  assert.ok(Math.abs(sum(sim.d) + sim.stats.drainedWater - 144) < 0.05, 'drained water is fully accounted for');
});

test('fast water on a slope erodes and slow water deposits', () => {
  const w = 60, h = 10;
  const sim = createSim(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sim.b[y * w + x] = x < 40 ? (40 - x) * 0.4 : 0;
  for (let y = 0; y < h; y++) sim.spring[y * w + 2] = 0.6;
  const p = closedParams({ thermal: 0 });
  const b0 = Float32Array.from(sim.b);
  for (let k = 0; k < 600; k++) step(sim, p);
  let slopeLoss = 0, flatGain = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 5; x < 35; x++) slopeLoss += b0[y * w + x] - sim.b[y * w + x];
    for (let x = 42; x < 60; x++) flatGain += sim.b[y * w + x] - b0[y * w + x];
  }
  assert.ok(slopeLoss > 0.5, `slope should erode, lost ${slopeLoss}`);
  assert.ok(flatGain > 0.05, `flat should receive deposits, gained ${flatGain}`);
});

test('hard rock erodes far less than soft ground', () => {
  const run = (hardness) => {
    const sim = createSim(40, 8);
    for (let i = 0; i < sim.n; i++) sim.b[i] = (40 - (i % 40)) * 0.4;
    sim.hard.fill(hardness);
    for (let y = 0; y < 8; y++) sim.spring[y * 40 + 2] = 0.6;
    const p = closedParams({ thermal: 0 });
    for (let k = 0; k < 300; k++) step(sim, p);
    return sim.stats.eroded;
  };
  const soft = run(0), hard = run(1);
  assert.ok(hard < soft * 0.5, `soft ${soft} hard ${hard}`);
});

test('erosion strength 0 means no erosion', () => {
  const sim = hillySim(24, 24, 2, 20);
  sim.d.fill(0.5);
  const p = closedParams({ erosion: 0 });
  for (let k = 0; k < 100; k++) step(sim, p);
  assert.equal(sim.stats.eroded, 0);
});

test('thermal erosion flattens slopes steeper than the talus angle', () => {
  const w = 21;
  const sim = createSim(w, w);
  sim.b[10 * w + 10] = 30;
  const p = resolveParams({ talus: 0.8, thermal: 5 });
  const before = maxSlope(sim);
  const vol = sum(sim.b);
  for (let k = 0; k < 2000; k++) thermalStep(sim, p);
  const after = maxSlope(sim);
  assert.ok(before > 20);
  assert.ok(after < 0.8 * 1.25, `max slope ${after}`);
  assert.ok(Math.abs(sum(sim.b) - vol) < 1e-3, 'thermal erosion conserves volume');
});

test('thermal erosion leaves slopes below the talus angle alone', () => {
  const w = 16;
  const sim = createSim(w, w);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) sim.b[y * w + x] = x * 0.3;
  const b0 = Float32Array.from(sim.b);
  const p = resolveParams({ talus: 0.9, thermal: 5 });
  for (let k = 0; k < 50; k++) thermalStep(sim, p);
  assert.deepEqual(sim.b, b0);
});

test('thermal erosion never raises the steepest slope', () => {
  const sim = hillySim(30, 30, 21, 60);
  const p = resolveParams({ talus: 0.5, thermal: 3 });
  let prev = maxSlope(sim);
  for (let k = 0; k < 40; k++) {
    thermalStep(sim, p);
    const m = maxSlope(sim);
    assert.ok(m <= prev + 1e-4);
    prev = m;
  }
});

test('hard rock resists thermal erosion', () => {
  const make = (hard) => {
    const sim = createSim(15, 15);
    sim.b[7 * 15 + 7] = 20;
    sim.hard.fill(hard);
    const p = resolveParams({ talus: 0.8, thermal: 2 });
    for (let k = 0; k < 20; k++) thermalStep(sim, p);
    return sim.b[7 * 15 + 7];
  };
  assert.ok(make(1) > make(0) + 1);
});

test('thermal erosion fills a one-cell pit without overshooting, even at the fastest rate', () => {
  const w = 9;
  const c = 4 * w + 4;
  for (const [thermal, dt] of [[1.2, 0.15], [1.2, 0.2], [10, 0.2]]) {
    const sim = createSim(w, w);
    sim.b.fill(20);
    sim.b[c] = 0;
    const p = resolveParams({ thermal, dt });
    for (let k = 0; k < 30; k++) {
      thermalStep(sim, p);
      let lowest = Infinity;
      for (const [dx, dy] of DIRS) lowest = Math.min(lowest, sim.b[c + dy * w + dx]);
      assert.ok(sim.b[c] <= lowest + 1e-4, `thermal ${thermal}: pit ${sim.b[c]} rose above its neighbors ${lowest}`);
    }
  }
});

test('water is conserved and runs downhill with a non-unit cell size', () => {
  const w = 24;
  const sim = createSim(w, w);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) sim.b[y * w + x] = (w - x) * 0.4;
  sim.d.fill(0.5);
  const p = closedParams({ cell: 2.5, erosion: 0, thermal: 0 });
  const v0 = sum(sim.d);
  for (let k = 0; k < 300; k++) step(sim, p);
  assert.ok(Math.abs(sum(sim.d) - v0) / v0 < 1e-4);
  let left = 0, right = 0;
  for (let y = 0; y < w; y++) { left += sim.d[y * w + 2]; right += sim.d[y * w + w - 3]; }
  assert.ok(right > left * 2, `downhill side should hold the water (${left} vs ${right})`);
});

test('the bed filter removes a checkerboard, keeps smooth change and conserves volume', () => {
  const w = 20;
  const sim = createSim(w, w);
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) sim.dz[y * w + x] = 0.01 * x + ((x + y) % 2 ? 0.05 : -0.05);
  }
  const added = sum(sim.dz);
  applyBedChange(sim, DEFAULT_PARAMS.bedFilter);
  assert.ok(Math.abs(sum(sim.b) - added) < 1e-4, 'filtered change moves the same volume');
  for (let y = 2; y < w - 2; y++) {
    for (let x = 2; x < w - 2; x++) assert.ok(Math.abs(sim.b[y * w + x] - 0.01 * x) < 1e-6, `checkerboard left at ${x},${y}`);
  }
});

test('the bed filter leaves ground with no erosion untouched', () => {
  const sim = hillySim(16, 16);
  const b0 = Float32Array.from(sim.b);
  sim.dz.fill(0);
  applyBedChange(sim, DEFAULT_PARAMS.bedFilter);
  assert.deepEqual(sim.b, b0);
});

test('strata hardness is banded and bounded', () => {
  assert.equal(strataHardness(5, 0, 3), 0);
  let lo = Infinity, hi = -Infinity;
  for (let z = 0; z < 30; z += 0.05) {
    const v = strataHardness(z, 0.8, 3);
    lo = Math.min(lo, v); hi = Math.max(hi, v);
    assert.ok(v >= 0 && v <= 0.8 + 1e-12);
  }
  assert.equal(lo, 0);
  assert.ok(hi > 0.79);
  assert.equal(strataHardness(1, 1, 3), strataHardness(4, 1, 3), 'periodic');
});

test('stays finite and bounded after many steps with extreme inputs', () => {
  const sim = hillySim(32, 32, 99, 40);
  sim.b[100] = 1000;
  sim.b[500] = 0;
  sim.spring[300] = 500;
  sim.d[700] = 200;
  sim.hard.fill(0.5);
  const p = resolveParams({ rain: 1, erosion: 5, capacity: 10, dissolve: 5, deposit: 5, dt: 0.2, thermal: 10, talus: 0.05, seaLevel: 10, strata: 1 });
  for (let k = 0; k < 600; k++) step(sim, p);
  assert.ok(allFinite(sim.b, sim.d, sim.s, sim.u, sim.v, sim.f, sim.flow, sim.alluv));
  for (let i = 0; i < sim.n; i++) assert.ok(sim.d[i] >= 0 && sim.d[i] < 1e4);
  assert.equal(sanitize(sim), 0, 'nothing should need sanitizing');
});

test('stays stable with zero friction and full momentum', () => {
  const sim = hillySim(24, 24, 5, 30);
  sim.d.fill(1);
  const p = closedParams({ damping: 1, chezy: 1000, maxSpeed: 100, dt: 0.2 });
  for (let k = 0; k < 400; k++) step(sim, p);
  assert.ok(allFinite(sim.b, sim.d, sim.s, sim.u, sim.v));
});

test('the simulation is deterministic', () => {
  const run = () => {
    const sim = hillySim(24, 24, 8, 20);
    sim.spring[100] = 1;
    const p = resolveParams({ rain: 0.01, seaLevel: 3 });
    for (let k = 0; k < 120; k++) step(sim, p);
    return sim;
  };
  const a = run(), b = run();
  assert.deepEqual(a.b, b.b);
  assert.deepEqual(a.d, b.d);
});

test('no water means nothing moves', () => {
  const sim = hillySim(20, 20, 1, 10);
  const b0 = Float32Array.from(sim.b);
  const p = closedParams({ thermal: 0 });
  for (let k = 0; k < 20; k++) step(sim, p);
  assert.deepEqual(sim.b, b0);
  assert.equal(sum(sim.d), 0);
});

test('resetWater clears water, sediment and counters but keeps terrain', () => {
  const sim = hillySim(16, 16);
  const b0 = Float32Array.from(sim.b);
  sim.d.fill(1);
  for (let k = 0; k < 10; k++) step(sim, closedParams({ thermal: 0, erosion: 0 }));
  resetWater(sim);
  assert.equal(sum(sim.d), 0);
  assert.equal(sum(sim.s), 0);
  assert.equal(sum(sim.f), 0);
  assert.equal(sim.stats.steps, 0);
  assert.deepEqual(sim.b, b0);
});

test('totals splits land water from sea and counts wet cells', () => {
  const sim = createSim(4, 4);
  sim.b.set([0, 0, 5, 5, 0, 0, 5, 5, 0, 0, 5, 5, 0, 0, 5, 5]);
  sim.d.fill(1);
  const t = totals(sim, 2);
  assert.equal(t.water, 8);
  assert.equal(t.terrain, 40);
  assert.equal(t.wetFraction, 0.5);
  assert.equal(totals(sim).water, 16);
});

test('sanitize repairs NaN and Infinity', () => {
  const sim = createSim(5, 5);
  sim.b[3] = NaN;
  sim.d[4] = Infinity;
  sim.d[5] = 1e9;
  assert.equal(sanitize(sim), 3);
  assert.ok(allFinite(sim.b, sim.d));
  assert.ok(sim.d[5] <= 1e4);
});

test('sampleField interpolates bilinearly and clamps', () => {
  const sim = createSim(3, 3);
  sim.b.set([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(sampleField(sim, sim.b, 1, 1), 4);
  assert.equal(sampleField(sim, sim.b, 0.5, 0), 0.5);
  assert.equal(sampleField(sim, sim.b, 1.5, 1.5), 6);
  assert.equal(sampleField(sim, sim.b, -10, -10), 0);
  assert.equal(sampleField(sim, sim.b, 99, 99), 8);
});

test('sampleProfile follows ground and water along the segment', () => {
  const sim = createSim(10, 10);
  for (let i = 0; i < 100; i++) sim.b[i] = i % 10;
  sim.d.fill(0.5);
  const out = sampleProfile(sim, 0, 5, 9, 5, 10);
  assert.equal(out.ground.length, 10);
  for (let k = 0; k < 10; k++) {
    assert.ok(Math.abs(out.ground[k] - k) < 1e-5);
    assert.ok(Math.abs(out.water[k] - out.ground[k] - 0.5) < 1e-5);
  }
  const again = sampleProfile(sim, 0, 5, 9, 5, 10, out);
  assert.equal(again.ground, out.ground, 'reuses the output arrays');
});
