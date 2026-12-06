// Painting tools. Pure functions on the simulation arrays.

export const TOOLS = Object.freeze(['rain', 'raise', 'lower', 'rock', 'spring', 'profile']);

/** Smooth falloff: 1 at the center, 0 at the radius, zero slope at both ends. */
export function falloff(dist2, r2) {
  if (dist2 >= r2) return 0;
  const q = 1 - dist2 / r2;
  return q * q;
}

/**
 * Apply a brush dab at grid position (cx, cy).
 * tool: rain | dry | raise | lower | rock | soften. Strength is per dab.
 * Returns true if hardness changed (renderers can skip re-uploading it otherwise).
 */
export function applyBrush(sim, tool, cx, cy, radius, strength) {
  const { w, h, b, d, hard, s, alluv } = sim;
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !(radius > 0) || !(strength > 0)) return false;
  const r = Math.min(radius, Math.max(w, h));
  const r2 = r * r;
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(h - 1, Math.ceil(cy + r));
  let hardChanged = false;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const f = falloff((x - cx) ** 2 + (y - cy) ** 2, r2);
      if (f <= 0) continue;
      const i = y * w + x;
      const a = f * strength;
      switch (tool) {
        case 'rain': d[i] += a * 0.25; break;
        case 'dry': d[i] *= Math.max(0, 1 - a); break;
        case 'raise': b[i] += a * 0.6; break;
        case 'lower': {
          // lowering digs out alluvium first, and never below zero
          const nb = Math.max(0, b[i] - a * 0.6);
          alluv[i] = Math.max(0, alluv[i] - (b[i] - nb));
          b[i] = nb;
          break;
        }
        case 'rock': hard[i] = Math.min(1, hard[i] + a * 0.5); hardChanged = true; break;
        case 'soften': hard[i] = Math.max(0, hard[i] - a * 0.5); hardChanged = true; break;
        default: return false;
      }
      if (s[i] < 0) s[i] = 0;
    }
  }
  return hardChanged;
}

/** The opposite action, used for right-drag or Alt+drag. */
export function inverseTool(tool) {
  return { rain: 'dry', raise: 'lower', lower: 'raise', rock: 'soften' }[tool] ?? tool;
}

/** Index of the nearest spring within maxDist, or -1. */
export function nearestSpring(springs, x, y, maxDist) {
  let best = -1;
  let bestD = maxDist * maxDist;
  springs.forEach((sp, i) => {
    const dd = (sp.x - x) ** 2 + (sp.y - y) ** 2;
    if (dd <= bestD) { bestD = dd; best = i; }
  });
  return best;
}
