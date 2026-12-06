// Shared fixtures for the test suite.
import { createSim, resolveParams } from '../docs/js/sim.js';
import { createNoise2D, fbm } from '../docs/js/noise.js';

/** A small grid with gentle seeded hills. */
export function hillySim(w = 40, h = w, seed = 7, relief = 12) {
  const sim = createSim(w, h);
  const noise = createNoise2D(seed);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) sim.b[y * w + x] = (fbm(noise, x / 12, y / 12, 4) * 0.5 + 0.5) * relief;
  }
  return sim;
}

/** Parameters for a closed box: nothing enters or leaves. */
export function closedParams(extra = {}) {
  return resolveParams({ rain: 0, evaporation: 0, openEdges: false, ...extra });
}

export function sum(arr) {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s;
}

export function allFinite(...arrays) {
  return arrays.every((a) => a.every((x) => Number.isFinite(x)));
}
