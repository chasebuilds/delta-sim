// CPU terrain shading. Used by the Canvas 2D fallback renderer, the PNG tooling in
// Node, and as the reference for the WebGL2 shader (gl.js mirrors this logic).
import { RELIEF } from './terrain.js';

// Elevation ramp, as [stop, r, g, b] with stop in normalized land height (0 = coast).
export const LAND_RAMP = Object.freeze([
  [0.0, 0.87, 0.79, 0.6],
  [0.03, 0.71, 0.72, 0.46],
  [0.12, 0.5, 0.6, 0.33],
  [0.3, 0.33, 0.47, 0.26],
  [0.5, 0.36, 0.42, 0.27],
  [0.64, 0.53, 0.46, 0.38],
  [0.8, 0.68, 0.63, 0.57],
  [0.9, 0.95, 0.94, 0.92],
]);
export const COLORS = Object.freeze({
  cliff: [0.55, 0.46, 0.39],
  basalt: [0.34, 0.31, 0.35],
  alluvium: [0.84, 0.74, 0.55],
  seabed: [0.62, 0.56, 0.42],
  shallow: [0.24, 0.58, 0.72],
  deep: [0.05, 0.22, 0.32],
  mud: [0.6, 0.48, 0.33],
  shadowTint: [0.78, 0.86, 1.08],
  strataSoftA: [0.78, 0.36, 0.2],
  strataSoftB: [0.86, 0.53, 0.3],
  strataCap: [0.93, 0.83, 0.64],
});
/** Water thinner than this is a film: shorelines are drawn from the wetter corners. */
export const WET_DEPTH = 0.15;
export const SUN = Object.freeze(normalize3([-0.55, -0.62, 0.56]));

function normalize3(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/** Land color for a normalized height. Writes into out[0..2]. */
export function rampColor(t, out = [0, 0, 0]) {
  const r = LAND_RAMP;
  if (!(t > r[0][0])) { out[0] = r[0][1]; out[1] = r[0][2]; out[2] = r[0][3]; return out; }
  for (let k = 1; k < r.length; k++) {
    if (t <= r[k][0]) {
      const a = r[k - 1];
      const b = r[k];
      const f = (t - a[0]) / (b[0] - a[0]);
      out[0] = a[1] + (b[1] - a[1]) * f;
      out[1] = a[2] + (b[2] - a[2]) * f;
      out[2] = a[3] + (b[3] - a[3]) * f;
      return out;
    }
  }
  const z = r[r.length - 1];
  out[0] = z[1]; out[1] = z[2]; out[2] = z[3];
  return out;
}

const TMP = [0, 0, 0];

/**
 * Shade one sample. Inputs are already-sampled fields. Writes linear-ish RGB 0..1
 * into out at offset o (Float32Array or plain array).
 */
export function shadeSample(out, o, z, gx, gy, depth, sed, speed, hard, alluv, wgx, wgy, sea, time, flow = 0, strata = 0, period = 1) {
  const ex = 1.6;
  // terrain normal and light
  let nx = -gx * ex, ny = -gy * ex;
  let nl = 1 / Math.sqrt(nx * nx + ny * ny + 1);
  const lambert = (nx * SUN[0] + ny * SUN[1] + SUN[2]) * nl;
  const lit = 0.5 + 0.6 * (lambert > 0 ? lambert : 0);
  const steep = Math.sqrt(gx * gx + gy * gy);

  const land = (z - sea) / Math.max(1, RELIEF * 0.95 - sea);
  let r, g, b;
  if (z >= sea) {
    rampColor(land, TMP);
    r = TMP[0]; g = TMP[1]; b = TMP[2];
    const c = smooth(0.55, 1.35, steep) * (land > 0.02 ? 1 : 0.3);
    r += (COLORS.cliff[0] - r) * c; g += (COLORS.cliff[1] - g) * c; b += (COLORS.cliff[2] - b) * c;
    if (strata > 0) {
      // layered rock: the same bands the solver hardens (sim.js strataHardness), red soft
      // beds under pale caprock, shown strongest on slopes where the layers are exposed
      const phase = z / period;
      const band = Math.floor(phase);
      const cap = smooth(0.5, 0.6, phase - band);
      const v = band * 0.618034 - Math.floor(band * 0.618034);
      const A = COLORS.strataSoftA, B = COLORS.strataSoftB, C = COLORS.strataCap;
      const sr = A[0] + (B[0] - A[0]) * v, sg = A[1] + (B[1] - A[1]) * v, sb = A[2] + (B[2] - A[2]) * v;
      const k = strata * (0.6 + 0.4 * smooth(0.1, 0.5, steep));
      r += (sr + (C[0] - sr) * cap - r) * k; g += (sg + (C[1] - sg) * cap - g) * k; b += (sb + (C[2] - sb) * cap - b) * k;
    }
  } else {
    const t = smooth(0, 6, sea - z);
    r = COLORS.seabed[0] * (1 - 0.45 * t); g = COLORS.seabed[1] * (1 - 0.45 * t); b = COLORS.seabed[2] * (1 - 0.35 * t);
  }
  const al = smooth(0.04, 0.7, alluv) * 0.75;
  r += (COLORS.alluvium[0] - r) * al; g += (COLORS.alluvium[1] - g) * al; b += (COLORS.alluvium[2] - b) * al;
  const hd = hard * 0.75;
  r += (COLORS.basalt[0] - r) * hd; g += (COLORS.basalt[1] - g) * hd; b += (COLORS.basalt[2] - b) * hd;

  // cool shadows, warm light
  const sh = 1 - clamp01(lambert * 1.4);
  r *= lit * (1 + (COLORS.shadowTint[0] - 1) * sh * 0.5) * 1.04;
  g *= lit * (1 + (COLORS.shadowTint[1] - 1) * sh * 0.5);
  b *= lit * (1 + (COLORS.shadowTint[2] - 1) * sh * 0.5) * 0.97;

  // water (the sea is drawn even before the first step has filled it)
  if (z < sea && depth < sea - z) depth = sea - z;
  // opacity follows both depth and discharge, so fast thin rivers still read as rivers
  const qNow = depth * speed;
  const q = qNow > flow ? qNow : flow;
  const wd = depth - 0.15;
  const wq = q - 0.05;
  if (wd > 0 || wq > 0) {
    const a = 1 - Math.exp(-((wd > 0 ? wd * 9 : 0) + (wq > 0 ? wq * 9 : 0)));
    const deepness = 1 - Math.exp(-depth * 0.28);
    let wr = COLORS.shallow[0] + (COLORS.deep[0] - COLORS.shallow[0]) * deepness;
    let wg = COLORS.shallow[1] + (COLORS.deep[1] - COLORS.shallow[1]) * deepness;
    let wb = COLORS.shallow[2] + (COLORS.deep[2] - COLORS.shallow[2]) * deepness;
    const mud = Math.min(0.45, (sed / (depth + 0.1)) * 0.9);
    wr += (COLORS.mud[0] - wr) * mud; wg += (COLORS.mud[1] - wg) * mud; wb += (COLORS.mud[2] - wb) * mud;
    // water surface normal for highlights
    const sx = -wgx * 3, sy = -wgy * 3;
    const sl = 1 / Math.sqrt(sx * sx + sy * sy + 1);
    const wl = (sx * SUN[0] + sy * SUN[1] + SUN[2]) * sl;
    // half vector between sun and a viewer straight above
    const hx = SUN[0], hy = SUN[1], hz = SUN[2] + 1;
    const hl = 1 / Math.sqrt(hx * hx + hy * hy + hz * hz);
    const ndh = (sx * hx + sy * hy + hz) * sl * hl;
    const spec = Math.pow(ndh > 0 ? ndh : 0, 90) * 0.55;
    const running = smooth(0.08, 1.2, q);
    const ripple = 0.5 + 0.5 * Math.sin(time * 6 + speed * 3 + z * 2.3);
    const sheen = running * (0.1 + 0.12 * ripple);
    const wlit = 0.7 + 0.35 * (wl > 0 ? wl : 0);
    wr = wr * wlit + sheen + spec;
    wg = wg * wlit + sheen + spec;
    wb = wb * wlit + sheen * 0.9 + spec;
    // surf line where the sea meets land
    if (z < sea && depth < 0.45) {
      const foam = (1 - depth / 0.45) * 0.22;
      wr += foam; wg += foam; wb += foam;
    }
    r += (wr - r) * a; g += (wg - g) * a; b += (wb - b) * a;
  }
  out[o] = r; out[o + 1] = g; out[o + 2] = b;
}

const PIX = new Float32Array(3);

/**
 * Shade the whole map into an RGBA byte buffer of size ow x oh (bilinear sampling
 * of the simulation fields, so ow can exceed the grid size).
 */
export function shadeMap(sim, opts, rgba, ow, oh) {
  const { w, h, b, d, s, u, v, hard, alluv, flow } = sim;
  const sea = opts.sea;
  const time = opts.time ?? 0;
  const strata = opts.strata ?? 0;
  const period = opts.period ?? 1;
  const sxScale = w / ow;
  const syScale = h / oh;
  const exact = ow === w && oh === h;
  for (let py = 0; py < oh; py++) {
    const fy = exact ? py : Math.min(h - 1, Math.max(0, (py + 0.5) * syScale - 0.5));
    const y0 = Math.min(h - 2, fy | 0);
    const ty = fy - y0;
    for (let px = 0; px < ow; px++) {
      const fx = exact ? px : Math.min(w - 1, Math.max(0, (px + 0.5) * sxScale - 0.5));
      const x0 = Math.min(w - 2, fx | 0);
      const tx = fx - x0;
      const i = y0 * w + x0;
      const i1 = i + 1, i2 = i + w, i3 = i + w + 1;
      const w0 = (1 - tx) * (1 - ty), w1 = tx * (1 - ty), w2 = (1 - tx) * ty, w3 = tx * ty;
      const z = (b[i] * w0 + b[i1] * w1 + b[i2] * w2 + b[i3] * w3);
      let dep = (d[i] * w0 + d[i1] * w1 + d[i2] * w2 + d[i3] * w3);
      // At a shoreline, interpolating depth smears the step between a wet and a dry
      // cell into grid-aligned stairs. Instead, extend the wet corners' water surface
      // and cut it with the (smooth) interpolated ground.
      let ws = 0, hs = 0, dmax = 0;
      if (d[i] >= WET_DEPTH) { ws += w0; hs += w0 * (b[i] + d[i]); dmax = d[i]; }
      if (d[i1] >= WET_DEPTH) { ws += w1; hs += w1 * (b[i1] + d[i1]); if (d[i1] > dmax) dmax = d[i1]; }
      if (d[i2] >= WET_DEPTH) { ws += w2; hs += w2 * (b[i2] + d[i2]); if (d[i2] > dmax) dmax = d[i2]; }
      if (d[i3] >= WET_DEPTH) { ws += w3; hs += w3 * (b[i3] + d[i3]); if (d[i3] > dmax) dmax = d[i3]; }
      if (ws > 0 && ws < 0.9999) dep = Math.min(dmax, Math.max(0, hs / ws - z));
      // gradients from the cell quad (central differences across the quad)
      const xl = x0 > 0 ? i - 1 : i, xr = x0 < w - 2 ? i1 + 1 : i1;
      const yt = y0 > 0 ? i - w : i, yb = y0 < h - 2 ? i2 + w : i2;
      const gxa = (b[i1] - b[xl]) * (1 - tx) + (b[xr] - b[i]) * tx;
      const gxb = (b[i3] - b[xl + w]) * (1 - tx) + (b[xr + w] - b[i2]) * tx;
      const gya = (b[i2] - b[yt]) * (1 - ty) + (b[yb] - b[i]) * ty;
      const gyb = (b[i3] - b[yt + 1]) * (1 - ty) + (b[yb + 1] - b[i1]) * ty;
      const gx = 0.5 * (gxa * (1 - ty) + gxb * ty);
      const gy = 0.5 * (gya * (1 - tx) + gyb * tx);
      const hx0 = b[i] + d[i], hx1 = b[i1] + d[i1], hx2 = b[i2] + d[i2], hx3 = b[i3] + d[i3];
      const wgx = (hx1 - hx0) * (1 - ty) + (hx3 - hx2) * ty;
      const wgy = (hx2 - hx0) * (1 - tx) + (hx3 - hx1) * tx;
      const uu = (u[i] * w0 + u[i1] * w1 + u[i2] * w2 + u[i3] * w3), vv = (v[i] * w0 + v[i1] * w1 + v[i2] * w2 + v[i3] * w3);
      shadeSample(PIX, 0, z, gx, gy, dep, (s[i] * w0 + s[i1] * w1 + s[i2] * w2 + s[i3] * w3), Math.sqrt(uu * uu + vv * vv), (hard[i] * w0 + hard[i1] * w1 + hard[i2] * w2 + hard[i3] * w3), (alluv[i] * w0 + alluv[i1] * w1 + alluv[i2] * w2 + alluv[i3] * w3), wgx, wgy, sea, time, (flow[i] * w0 + flow[i1] * w1 + flow[i2] * w2 + flow[i3] * w3), strata, period);
      const o = (py * ow + px) * 4;
      rgba[o] = PIX[0] * 255 + 0.5;
      rgba[o + 1] = PIX[1] * 255 + 0.5;
      rgba[o + 2] = PIX[2] * 255 + 0.5;
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}
