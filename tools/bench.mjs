// Solver benchmark in Node: average milliseconds per substep for a few grid sizes.
// Usage: node tools/bench.mjs [steps]
import { createSim, step, resolveParams } from '../docs/js/sim.js';
import { generateTerrain, rasterizeSprings, RELIEF } from '../docs/js/terrain.js';

const steps = Number(process.argv[2] ?? 300);
console.log(`node ${process.version}, ${steps} substeps after 100 warm-up steps\n`);
console.log('grid        ms/substep   substeps in a 12 ms frame budget');
for (const N of [128, 192, 256, 384]) {
  const t = generateTerrain('range', 2024, N);
  const sim = createSim(N, N);
  sim.b.set(t.height);
  rasterizeSprings(sim.spring, N, N, t.springs.map((s) => ({ ...s, rate: 2 })));
  const p = resolveParams({ rain: t.rain * 0.016, seaLevel: t.sea * RELIEF });
  for (let i = 0; i < 100; i++) step(sim, p);
  const t0 = performance.now();
  for (let i = 0; i < steps; i++) step(sim, p);
  const ms = (performance.now() - t0) / steps;
  console.log(`${`${N} x ${N}`.padEnd(12)}${ms.toFixed(2).padStart(10)}   ${(12 / ms).toFixed(1).padStart(10)}`);
}
