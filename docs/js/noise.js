// Seeded random numbers and 2D gradient noise, written from scratch.
// Everything here is deterministic for a given seed and runs in both the browser and Node.

/** Mulberry32: tiny, fast 32-bit PRNG. Returns floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Normalize any user-supplied seed (number or text) to an unsigned 32-bit integer. */
export function normalizeSeed(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.abs(Math.trunc(value)) >>> 0;
  const str = String(value ?? '');
  if (/^\d+$/.test(str)) return Number(BigInt(str) % 4294967296n);
  // FNV-1a for text seeds
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

const GRAD_COUNT = 16;
const GX = new Float64Array(GRAD_COUNT);
const GY = new Float64Array(GRAD_COUNT);
for (let i = 0; i < GRAD_COUNT; i++) {
  const a = (i / GRAD_COUNT) * Math.PI * 2 + 0.1;
  GX[i] = Math.cos(a);
  GY[i] = Math.sin(a);
}

/**
 * Create a 2D gradient (Perlin-style) noise function for a seed.
 * Output is roughly in [-1, 1] and is exactly 0 at integer lattice points.
 */
export function createNoise2D(seed) {
  const rand = mulberry32(normalizeSeed(seed));
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = p[i];
    p[i] = p[j];
    p[j] = t;
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];

  return function noise(x, y) {
    const xf0 = Math.floor(x);
    const yf0 = Math.floor(y);
    const xi = xf0 & 255;
    const yi = yf0 & 255;
    const xf = x - xf0;
    const yf = y - yf0;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const aa = perm[perm[xi] + yi] & 15;
    const ab = perm[perm[xi] + yi + 1] & 15;
    const ba = perm[perm[xi + 1] + yi] & 15;
    const bb = perm[perm[xi + 1] + yi + 1] & 15;
    const n00 = GX[aa] * xf + GY[aa] * yf;
    const n10 = GX[ba] * (xf - 1) + GY[ba] * yf;
    const n01 = GX[ab] * xf + GY[ab] * (yf - 1);
    const n11 = GX[bb] * (xf - 1) + GY[bb] * (yf - 1);
    const nx0 = n00 + u * (n10 - n00);
    const nx1 = n01 + u * (n11 - n01);
    return (nx0 + v * (nx1 - nx0)) * 1.41;
  };
}

// Each octave is rotated so lattice artifacts from different octaves do not line up.
const ROT_C = Math.cos(0.5);
const ROT_S = Math.sin(0.5);

/** Fractal Brownian motion: sum of octaves, normalized to about [-1, 1]. */
export function fbm(noise, x, y, octaves = 5, lacunarity = 2, gain = 0.5) {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let px = x;
  let py = y;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise(px, py);
    norm += amp;
    amp *= gain;
    const nx = (px * ROT_C - py * ROT_S) * lacunarity + 17.3;
    py = (px * ROT_S + py * ROT_C) * lacunarity - 9.1;
    px = nx;
  }
  return sum / norm;
}

/** Ridged multifractal: sharp crests where noise crosses zero. Output in [0, 1]. */
export function ridged(noise, x, y, octaves = 5, lacunarity = 2.1, gain = 0.5) {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let weight = 1;
  let px = x;
  let py = y;
  for (let o = 0; o < octaves; o++) {
    let n = 1 - Math.abs(noise(px, py));
    n *= n;
    n *= weight;
    weight = Math.min(1, Math.max(0, n * 1.6));
    sum += n * amp;
    norm += amp;
    amp *= gain;
    const nx = (px * ROT_C - py * ROT_S) * lacunarity + 31.7;
    py = (px * ROT_S + py * ROT_C) * lacunarity + 4.3;
    px = nx;
  }
  return sum / norm;
}
