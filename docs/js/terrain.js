// Terrain presets built from seeded fractal noise. Pure and deterministic.
import { createNoise2D, fbm, ridged, mulberry32, normalizeSeed } from './noise.js';

/** Vertical scale of the world: heights run from 0 to roughly RELIEF grid cells. */
export const RELIEF = 40;

export const PRESETS = Object.freeze({
  range: { label: 'Mountain range', sea: 0.2, rain: 0.25, strata: 0 },
  plateau: { label: 'Plateau', sea: 0.16, rain: 0.12, strata: 0 },
  volcano: { label: 'Volcanic island', sea: 0.24, rain: 0.25, strata: 0 },
  canyon: { label: 'Canyon country', sea: 0.17, rain: 0.1, strata: 0.85, strataPeriod: 3.2 },
  random: { label: 'Random', sea: 0.22, rain: 0.25, strata: 0 },
});

export const PRESET_IDS = Object.freeze(Object.keys(PRESETS));

const smooth = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Stair-step a height into the strata bands the solver uses (see strataHardness in
 * sim.js: the upper half of every band is hard). The soft lower half of a band is
 * spread over most of the ground as a gentle bench, the hard upper half rises as a
 * short steep cliff, so erosion meets cliffs exactly where the rock resists it.
 */
export function terrace(height, period) {
  const phase = height / period;
  const band = Math.floor(phase);
  const f = phase - band;
  const BENCH = 0.8;
  const g = f < BENCH ? (0.5 * f) / BENCH : 0.5 + 0.5 * smooth(BENCH, 1, f);
  return (band + g) * period;
}

/**
 * Build a terrain. Returns heights in world units, a hardness field and a list of
 * springs in grid coordinates. Same (preset, seed, size) always gives the same result.
 */
export function generateTerrain(preset, seed, w, h = w) {
  const id = PRESETS[preset] ? preset : 'random';
  const s = normalizeSeed(seed);
  const n1 = createNoise2D(s);
  const n2 = createNoise2D(s ^ 0x9e3779b9);
  const n3 = createNoise2D(s ^ 0x85ebca6b);
  const rand = mulberry32(s ^ 0x27d4eb2f);
  const height = new Float32Array(w * h);
  const hard = new Float32Array(w * h);
  const springs = [];
  const aspect = w / h;

  // per-seed variation of the large shapes
  const angle = rand() * Math.PI * 2;
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const cx = 0.5 + (rand() - 0.5) * 0.12;
  const cy = 0.5 + (rand() - 0.5) * 0.12;
  const shift = rand() * 100;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w;
      const v = (y + 0.5) / h;
      const ux = u * aspect;
      // domain warp for organic shapes
      const wx = fbm(n2, ux * 2.2 + shift, v * 2.2, 4) * 0.12;
      const wy = fbm(n3, ux * 2.2, v * 2.2 + shift, 4) * 0.12;
      const px = ux + wx;
      const py = v + wy;
      const detail = fbm(n1, px * 6 + shift, py * 6, 6);
      // rotated axis coordinate: 0..1 across the map along the seed's direction
      const along = (px - 0.5) * ca + (py - 0.5) * sa;
      const across = -(px - 0.5) * sa + (py - 0.5) * ca;
      let e = 0;
      let hd = 0;
      if (id === 'range') {
        // a spine of ridged peaks with foothills falling to the sea on both sides
        const off = across - 0.07 * Math.sin(along * 4 + shift);
        const body = Math.exp(-((off / 0.3) ** 2));
        const band = Math.exp(-((off / 0.13) ** 2));
        const r = ridged(n1, px * 3.4 + shift, py * 3.4, 6);
        e = 0.02 + 0.34 * body + band * (0.12 + 0.5 * r) + detail * 0.1 * (0.3 + body) + (ridged(n3, px * 9, py * 9, 4) - 0.5) * 0.05 * body;
      } else if (id === 'plateau') {
        const regional = smooth(-0.55, 0.55, -across);
        const base = 0.08 + 0.42 * regional + detail * 0.07;
        const mesaField = fbm(n2, px * 2.6 + shift, py * 2.6, 4) + 0.25 * smooth(-0.3, 0.3, -across);
        const mesa = smooth(0.02, 0.08, mesaField);
        // mesa tops crown toward their interior and lean with the regional slope, so
        // rain drains off the rim instead of pooling in closed hollows on top
        const top = 0.5 + 0.05 * smooth(0.04, 0.4, mesaField) + 0.06 * regional + fbm(n3, px * 5, py * 5, 3) * 0.008;
        e = base + (top - base) * mesa;
        hd = 0.6 * smooth(0.6, 0.95, mesa); // caprock
        e *= 0.3 + 0.7 * smooth(-0.62, -0.32, -across);
      } else if (id === 'volcano') {
        const dx = (u - cx) * aspect;
        const dy = v - cy;
        const r = Math.sqrt(dx * dx + dy * dy) + wx * 0.6;
        const theta = Math.atan2(dy, dx);
        const cone = Math.max(0, 1 - r / 0.43) ** 1.5;
        const crater = Math.exp(-((r / 0.055) ** 2)) * 0.3;
        const gullies = ridged(n1, Math.cos(theta) * 3 + shift, Math.sin(theta) * 3 + r * 9, 5);
        e = cone * (0.92 - 0.18 * gullies) - crater + detail * 0.05 * (0.4 + cone) + 0.06;
        const flows = smooth(0.55, 0.75, fbm(n2, Math.cos(theta) * 2.5 + shift, Math.sin(theta) * 2.5, 3) * 0.5 + 0.5);
        hd = flows * smooth(0.05, 0.35, cone) * 0.8;
      } else if (id === 'canyon') {
        const tiltPlane = 0.62 - 0.5 * (along + 0.5);
        e = 0.16 + Math.max(0, tiltPlane) + detail * 0.06 + fbm(n2, px * 1.6, py * 1.6, 3) * 0.06;
        e *= 0.15 + 0.85 * smooth(-0.62, -0.22, -along);
      } else {
        const continent = fbm(n2, px * 1.8 + shift, py * 1.8, 5) * 0.5 + 0.5;
        const dx = (u - 0.5) * aspect;
        const dy = v - 0.5;
        const falloff = 1 - smooth(0.25, 0.62, Math.sqrt(dx * dx + dy * dy));
        const r = ridged(n1, px * 3 + shift, py * 3, 6);
        e = continent * falloff * (0.55 + 0.45 * r) + detail * 0.05;
      }
      const i = y * w + x;
      const z = Math.max(0, e) * RELIEF;
      height[i] = id === 'canyon' ? z + (terrace(z, PRESETS.canyon.strataPeriod) - z) * 0.85 : z;
      hard[i] = hd;
    }
  }

  // springs: a few on high ground, chosen deterministically
  const springCount = id === 'canyon' ? 3 : 2;
  const margin = Math.floor(Math.min(w, h) * 0.12);
  const best = [];
  for (let k = 0; k < 160; k++) {
    const x = margin + Math.floor(rand() * (w - 2 * margin));
    const y = margin + Math.floor(rand() * (h - 2 * margin));
    best.push({ x, y, z: height[y * w + x] });
  }
  best.sort((a, b) => b.z - a.z);
  for (const c of best) {
    if (springs.length >= springCount) break;
    if (springs.every((sp) => Math.hypot(sp.x - c.x, sp.y - c.y) > Math.min(w, h) * 0.25)) {
      springs.push({ x: c.x, y: c.y, rate: 0.5 });
    }
  }

  const info = PRESETS[id];
  return { preset: id, seed: s, height, hard, springs, sea: info.sea, rain: info.rain, strata: info.strata, strataPeriod: info.strataPeriod };
}

/** Write springs (grid coordinates) into a per-cell rate field as small soft discs. */
export function rasterizeSprings(field, w, h, springs, radius = 2.5) {
  field.fill(0);
  const r = Math.max(1, radius);
  const ri = Math.ceil(r);
  for (const sp of springs) {
    if (!Number.isFinite(sp.x) || !Number.isFinite(sp.y) || !(sp.rate > 0)) continue;
    let total = 0;
    const cx = Math.round(sp.x), cy = Math.round(sp.y);
    for (let pass = 0; pass < 2; pass++) {
      for (let y = cy - ri; y <= cy + ri; y++) {
        if (y < 0 || y >= h) continue;
        for (let x = cx - ri; x <= cx + ri; x++) {
          if (x < 0 || x >= w) continue;
          const q = 1 - ((x - sp.x) ** 2 + (y - sp.y) ** 2) / (r * r);
          if (q <= 0) continue;
          if (pass === 0) total += q;
          else field[y * w + x] += (sp.rate * q) / total;
        }
      }
      if (total === 0) break;
    }
  }
}
