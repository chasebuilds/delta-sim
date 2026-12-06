// Run a preset headless in Node and write PNG frames. Used for tuning and benchmarks.
// Usage: node tools/preview.mjs <preset> <seed> <steps> <outdir> [every]
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createSim, step, resolveParams, totals } from '../docs/js/sim.js';
import { generateTerrain, rasterizeSprings, RELIEF } from '../docs/js/terrain.js';
import { shadeMap } from '../docs/js/shade.js';
import { encodePNG } from './png.mjs';

const [preset = 'range', seed = '2024', stepsArg = '3000', out = 'out', everyArg = '0', sizeArg = '256'] = process.argv.slice(2);
const N = Number(sizeArg);
const steps = Number(stepsArg);
const every = Number(everyArg) || steps;
mkdirSync(out, { recursive: true });
const t = generateTerrain(preset, seed, N);
const sim = createSim(N, N);
sim.b.set(t.height);
sim.hard.set(t.hard);
const springScale = Number(process.env.SPRING ?? 1);
rasterizeSprings(sim.spring, N, N, t.springs.map((sp) => ({ ...sp, rate: sp.rate * springScale })));
const sea = t.sea * RELIEF;
const p = resolveParams({ rain: t.rain * Number(process.env.RAIN ?? 0.016), seaLevel: sea, strata: t.strata, strataPeriod: t.strataPeriod, ...JSON.parse(process.env.PARAMS ?? '{}') });
const rgba = new Uint8ClampedArray(N * 2 * N * 2 * 4);
const save = (k) => {
  shadeMap(sim, { sea, time: k * 0.05, strata: p.strata, period: p.strataPeriod }, rgba, N * 2, N * 2);
  writeFileSync(join(out, `${preset}-${String(k).padStart(5, '0')}.png`), encodePNG(rgba, N * 2, N * 2));
};
save(0);
let simMs = 0;
for (let k = 1; k <= steps; k++) {
  const t0 = performance.now();
  step(sim, p);
  simMs += performance.now() - t0;
  if (k % every === 0) {
    const tt = totals(sim, sea);
    console.log(k, 'water', tt.water.toFixed(1), 'wet', tt.wetFraction.toFixed(3), 'sed', tt.sediment.toFixed(2), 'eroded', sim.stats.eroded.toFixed(1), 'ms/step', (simMs / k).toFixed(3));
    save(k);
  }
}
