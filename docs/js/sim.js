// Pure simulation core: shallow water on a heightmap ("virtual pipes"), sediment
// transport, hydraulic erosion and deposition, and thermal (talus) erosion.
// No DOM, no allocation inside step(). Every function works on typed arrays and
// runs unchanged in Node for the test suite.

export const SEA_OFF = -1e9;

export const DEFAULT_PARAMS = Object.freeze({
  dt: 0.15, // time per substep
  gravity: 9.81,
  cell: 1, // grid spacing; pipe cross-section is cell * cell
  damping: 0.8, // fraction of last step's pipe flux kept (water momentum)
  rain: 0, // water depth added per unit time, everywhere
  evaporation: 0.02, // fraction of water depth removed per unit time
  erosion: 1, // master multiplier for erosion strength
  capacity: 1.2, // sediment carrying capacity constant
  dissolve: 0.5, // how fast water picks up sediment when under capacity
  deposit: 0.35, // how fast sediment settles when over capacity
  minTilt: 0.04, // floor on slope so flat rivers still carry some load
  depthRamp: 1, // water shallower than this erodes proportionally less
  maxSpeed: 10, // clamp on flow speed (keeps capacity bounded)
  chezy: 6, // friction: terminal speed is chezy * sqrt(depth)
  maxErode: 0.03, // max bed lowering per substep, per cell
  talus: 0.9, // tan of the angle of repose for thermal erosion
  thermal: 1.2, // thermal erosion rate per unit time
  hardResist: 0.93, // how much hard rock (hardness 1) resists erosion
  seaLevel: SEA_OFF, // cells below this are open sea (a fixed-level reservoir)
  openEdges: true, // water and sediment can leave through the map border
  strata: 0, // 0..1, strength of elevation-banded hard layers
  strataPeriod: 3.2, // vertical spacing of strata
  bedFilter: 1 / 64, // strength of the filter that keeps erosion free of 2-cell checkerboards
});

/** Merge user params over defaults and clamp to ranges the solver is stable in. */
export function resolveParams(overrides = {}) {
  const p = { ...DEFAULT_PARAMS, ...overrides };
  const fin = (v, d) => (Number.isFinite(v) ? v : d);
  const clamp = (v, lo, hi, d) => Math.min(hi, Math.max(lo, fin(v, d)));
  p.dt = clamp(p.dt, 1e-4, 0.2, DEFAULT_PARAMS.dt);
  p.gravity = clamp(p.gravity, 0.1, 50, DEFAULT_PARAMS.gravity);
  p.cell = clamp(p.cell, 0.1, 10, DEFAULT_PARAMS.cell);
  p.damping = clamp(p.damping, 0, 1, DEFAULT_PARAMS.damping);
  p.rain = clamp(p.rain, 0, 1, 0);
  p.evaporation = clamp(p.evaporation, 0, 5, DEFAULT_PARAMS.evaporation);
  p.erosion = clamp(p.erosion, 0, 5, 1);
  p.capacity = clamp(p.capacity, 0, 10, DEFAULT_PARAMS.capacity);
  p.dissolve = clamp(p.dissolve, 0, 5, DEFAULT_PARAMS.dissolve);
  p.deposit = clamp(p.deposit, 0, 5, DEFAULT_PARAMS.deposit);
  p.minTilt = clamp(p.minTilt, 0, 1, DEFAULT_PARAMS.minTilt);
  p.depthRamp = clamp(p.depthRamp, 1e-3, 10, DEFAULT_PARAMS.depthRamp);
  p.maxSpeed = clamp(p.maxSpeed, 0, 100, DEFAULT_PARAMS.maxSpeed);
  p.chezy = clamp(p.chezy, 0.01, 1000, DEFAULT_PARAMS.chezy);
  p.maxErode = clamp(p.maxErode, 0, 1, DEFAULT_PARAMS.maxErode);
  p.talus = clamp(p.talus, 0.01, 10, DEFAULT_PARAMS.talus);
  p.thermal = clamp(p.thermal, 0, 10, DEFAULT_PARAMS.thermal);
  p.hardResist = clamp(p.hardResist, 0, 0.999, DEFAULT_PARAMS.hardResist);
  p.seaLevel = Number.isFinite(p.seaLevel) ? p.seaLevel : SEA_OFF;
  p.openEdges = Boolean(p.openEdges);
  p.strata = clamp(p.strata, 0, 1, 0);
  p.strataPeriod = clamp(p.strataPeriod, 0.1, 100, DEFAULT_PARAMS.strataPeriod);
  p.bedFilter = clamp(p.bedFilter, 0, 1 / 32, DEFAULT_PARAMS.bedFilter);
  return p;
}

export function createSim(w, h) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 3 || h < 3) {
    throw new RangeError('grid must be at least 3x3');
  }
  const n = w * h;
  const f32 = () => new Float32Array(n);
  return {
    w, h, n,
    b: f32(), // terrain height
    d: f32(), // water depth
    s: f32(), // suspended sediment (same units as height)
    hard: f32(), // painted rock hardness 0..1
    spring: f32(), // water added per unit time per cell
    alluv: f32(), // net deposited thickness, for rendering fresh alluvium
    flow: f32(), // slow moving average of discharge (depth * speed), for drawing rivers
    f: new Float32Array(n * 8), // outflow flux through 8 pipes per cell (see DIRS)
    u: f32(), v: f32(), // flow velocity
    tilt: f32(), // sine of local terrain slope
    conc: f32(), // sediment per unit water volume (scratch)
    d2: f32(), s2: f32(), // double buffers
    dz: f32(), // bed change from erosion, deposition and slumping this step (scratch)
    lap: f32(), // bed filter scratch
    off: Int32Array.from(DIRS, ([x, y]) => y * w + x), // index offset of each pipe neighbor
    stats: { steps: 0, eroded: 0, deposited: 0, drainedWater: 0, drainedSediment: 0, time: 0 },
  };
}

/** Clear water, sediment, fluxes and counters, keep terrain, hardness and springs. */
export function resetWater(sim) {
  for (const k of ['d', 's', 'f', 'u', 'v', 'conc', 'd2', 's2', 'alluv', 'flow']) sim[k].fill(0);
  Object.assign(sim.stats, { steps: 0, eroded: 0, deposited: 0, drainedWater: 0, drainedSediment: 0, time: 0 });
}

/** Strata hardness for a height: thin hard bands every `period` units. */
export function strataHardness(height, strength, period) {
  if (strength <= 0) return 0;
  const phase = height / period;
  const f = phase - Math.floor(phase); // 0..1 within the band
  // hard cap for the upper ~45% of each band, soft below, smooth transition
  const t = Math.min(1, Math.max(0, (f - 0.5) / 0.1));
  return strength * t * t * (3 - 2 * t);
}

// Pipe directions: 4 axis neighbors then 4 diagonals. Eight pipes instead of the
// classic four keep rivers from snapping to the grid axes.
export const DIRS = Object.freeze([[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]]);
const DIAG_W = 1 / Math.SQRT2;
const DX = new Int32Array(DIRS.map(([x]) => x));
const DY = new Int32Array(DIRS.map(([, y]) => y));
const BORDER = new Float64Array(8); // scratch for border cells (no allocation per step)

/**
 * Advance the simulation by one substep of p.dt.
 * Order: sources, sea, pipe fluxes (+ terrain slope), then one fused pass for water
 * and sediment transport, velocity, erosion/deposition and evaporation, then thermal
 * erosion. Mass is conserved up to float rounding except for explicit sources and
 * sinks (rain, springs, evaporation, sea, open edges).
 */
export function step(sim, params) {
  const p = params;
  const { w, h, n, b, hard, spring, f, u, v, tilt, conc, alluv, flow, dz } = sim;
  const d = sim.d;
  const s = sim.s;
  const st = sim.stats;
  const dt = p.dt;
  const l = p.cell;
  const area = l * l;
  const k = dt * p.gravity * l; // dt * A * g / l with pipe cross-section A = l^2
  const damp = p.damping;
  const open = p.openEdges;
  const OFF = sim.off;
  const o0 = OFF[0], o1 = OFF[1], o2 = OFF[2], o3 = OFF[3], o4 = OFF[4], o5 = OFF[5], o6 = OFF[6], o7 = OFF[7];

  // 1. Sources, and the sea: cells below sea level are held at the sea surface.
  const rain = p.rain * dt;
  const sea = p.seaLevel;
  const hasSea = sea > SEA_OFF;
  for (let i = 0; i < n; i++) {
    let di = d[i] + rain + spring[i] * dt;
    if (hasSea) { const depth = sea - b[i]; if (depth > 0) di = depth; }
    d[i] = di;
  }

  // 2. Outflow flux through eight virtual pipes per cell, and terrain slope
  const inv2l = 0.5 / l;
  const chezy = p.chezy;
  const vmax = p.maxSpeed;
  const kd1 = k * DIAG_W;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const inY = y > 0 && y < h - 1;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      const bi = b[i];
      const gx = x > 0 && x < w - 1 ? (b[i + 1] - b[i - 1]) * inv2l : x > 0 ? (bi - b[i - 1]) / l : (b[i + 1] - bi) / l;
      const gy = inY ? (b[i + w] - b[i - w]) * inv2l : y > 0 ? (bi - b[i - w]) / l : (b[i + w] - bi) / l;
      const g2 = gx * gx + gy * gy;
      tilt[i] = Math.sqrt(g2 / (1 + g2));
      const di = d[i];
      const fi = i * 8;
      if (di <= 0) {
        f[fi] = 0; f[fi + 1] = 0; f[fi + 2] = 0; f[fi + 3] = 0; f[fi + 4] = 0; f[fi + 5] = 0; f[fi + 6] = 0; f[fi + 7] = 0;
        conc[i] = 0;
        continue;
      }
      const hi = bi + di;
      // bed friction (Chezy-style): speed through a pipe is capped by a terminal
      // velocity that grows with depth, so thin films creep and deep channels run
      let vt = chezy * Math.sqrt(di);
      if (vt > vmax) vt = vmax;
      const fmax = l * di * vt * 0.5;
      let a0, a1, a2, a3, a4, a5, a6, a7;
      if (inY && x > 0 && x < w - 1) {
        a0 = f[fi] * damp + k * (hi - b[i + o0] - d[i + o0]);
        a1 = f[fi + 1] * damp + k * (hi - b[i + o1] - d[i + o1]);
        a2 = f[fi + 2] * damp + k * (hi - b[i + o2] - d[i + o2]);
        a3 = f[fi + 3] * damp + k * (hi - b[i + o3] - d[i + o3]);
        a4 = f[fi + 4] * damp + kd1 * (hi - b[i + o4] - d[i + o4]);
        a5 = f[fi + 5] * damp + kd1 * (hi - b[i + o5] - d[i + o5]);
        a6 = f[fi + 6] * damp + kd1 * (hi - b[i + o6] - d[i + o6]);
        a7 = f[fi + 7] * damp + kd1 * (hi - b[i + o7] - d[i + o7]);
      } else {
        // border cell: pipes that leave the map drain if edges are open, else are shut
        for (let q = 0; q < 8; q++) {
          const xx = x + DX[q];
          const yy = y + DY[q];
          const kk = q < 4 ? k : kd1;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) BORDER[q] = open ? f[fi + q] * damp + kk * di : 0;
          else { const j = yy * w + xx; BORDER[q] = f[fi + q] * damp + kk * (hi - b[j] - d[j]); }
        }
        a0 = BORDER[0]; a1 = BORDER[1]; a2 = BORDER[2]; a3 = BORDER[3]; a4 = BORDER[4]; a5 = BORDER[5]; a6 = BORDER[6]; a7 = BORDER[7];
      }
      a0 = a0 > 0 ? (a0 < fmax ? a0 : fmax) : 0;
      a1 = a1 > 0 ? (a1 < fmax ? a1 : fmax) : 0;
      a2 = a2 > 0 ? (a2 < fmax ? a2 : fmax) : 0;
      a3 = a3 > 0 ? (a3 < fmax ? a3 : fmax) : 0;
      a4 = a4 > 0 ? (a4 < fmax ? a4 : fmax) : 0;
      a5 = a5 > 0 ? (a5 < fmax ? a5 : fmax) : 0;
      a6 = a6 > 0 ? (a6 < fmax ? a6 : fmax) : 0;
      a7 = a7 > 0 ? (a7 < fmax ? a7 : fmax) : 0;
      const sum = a0 + a1 + a2 + a3 + a4 + a5 + a6 + a7;
      if (sum > 0) {
        // never let more water leave than the cell holds
        const K = (di * area) / (sum * dt);
        if (K < 1) { a0 *= K; a1 *= K; a2 *= K; a3 *= K; a4 *= K; a5 *= K; a6 *= K; a7 *= K; }
      }
      f[fi] = a0; f[fi + 1] = a1; f[fi + 2] = a2; f[fi + 3] = a3; f[fi + 4] = a4; f[fi + 5] = a5; f[fi + 6] = a6; f[fi + 7] = a7;
      conc[i] = s[i] / (di * area);
    }
  }

  // 3. Fused pass: water and sediment transport (conservative flux form), velocity,
  // erosion/deposition and evaporation. Each cell only writes its own entries, and
  // reads neighbors only from arrays this pass does not modify, so order is irrelevant.
  const d2 = sim.d2;
  const s2 = sim.s2;
  const erosion = p.erosion;
  const kc = p.capacity * erosion;
  const ks = p.dissolve * erosion;
  const kdep = p.deposit;
  const minTilt = p.minTilt;
  const ramp = 1 / p.depthRamp;
  const maxErode = p.maxErode;
  const resistK = p.hardResist;
  const strata = p.strata;
  const period = p.strataPeriod;
  const evap = p.evaporation * dt;
  const keep = evap < 1 ? 1 - evap : 0;
  const flowK = Math.min(1, dt * 0.4);
  let drainedW = 0;
  let drainedS = 0;
  let eroded = 0;
  let deposited = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const inY = y > 0 && y < h - 1;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      const fi = i * 8;
      // inflow along direction q comes from the neighbor behind it (i - offset)
      let in0 = 0, in1 = 0, in2 = 0, in3 = 0, in4 = 0, in5 = 0, in6 = 0, in7 = 0;
      let sedIn = 0;
      if (inY && x > 0 && x < w - 1) {
        let j;
        j = i - o0; in0 = f[j * 8]; if (in0 > 0) sedIn += in0 * conc[j];
        j = i - o1; in1 = f[j * 8 + 1]; if (in1 > 0) sedIn += in1 * conc[j];
        j = i - o2; in2 = f[j * 8 + 2]; if (in2 > 0) sedIn += in2 * conc[j];
        j = i - o3; in3 = f[j * 8 + 3]; if (in3 > 0) sedIn += in3 * conc[j];
        j = i - o4; in4 = f[j * 8 + 4]; if (in4 > 0) sedIn += in4 * conc[j];
        j = i - o5; in5 = f[j * 8 + 5]; if (in5 > 0) sedIn += in5 * conc[j];
        j = i - o6; in6 = f[j * 8 + 6]; if (in6 > 0) sedIn += in6 * conc[j];
        j = i - o7; in7 = f[j * 8 + 7]; if (in7 > 0) sedIn += in7 * conc[j];
      } else {
        for (let q = 0; q < 8; q++) {
          const xx = x - DX[q];
          const yy = y - DY[q];
          let fl = 0;
          if (xx >= 0 && yy >= 0 && xx < w && yy < h) {
            const j = yy * w + xx;
            fl = f[j * 8 + q];
            if (fl > 0) sedIn += fl * conc[j];
          }
          BORDER[q] = fl;
        }
        in0 = BORDER[0]; in1 = BORDER[1]; in2 = BORDER[2]; in3 = BORDER[3]; in4 = BORDER[4]; in5 = BORDER[5]; in6 = BORDER[6]; in7 = BORDER[7];
      }
      const out0 = f[fi], out1 = f[fi + 1], out2 = f[fi + 2], out3 = f[fi + 3], out4 = f[fi + 4], out5 = f[fi + 5], out6 = f[fi + 6], out7 = f[fi + 7];
      const fout = out0 + out1 + out2 + out3 + out4 + out5 + out6 + out7;
      const fin = in0 + in1 + in2 + in3 + in4 + in5 + in6 + in7;
      const di = d[i];
      let dn = di + (dt * (fin - fout)) / area;
      if (dn < 0) dn = 0;
      const ci = conc[i];
      let si = s[i] + dt * (sedIn - fout * ci);
      if (si < 0) si = 0;

      if (open && !(inY && x > 0 && x < w - 1)) {
        let edge = 0;
        for (let q = 0; q < 8; q++) {
          const xx = x + DX[q];
          const yy = y + DY[q];
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) edge += f[fi + q];
        }
        drainedW += (edge * dt) / area;
        drainedS += edge * dt * ci;
      }

      const dbar = 0.5 * (di + dn);
      let speed = 0;
      if (dbar > 1e-3) {
        // net through-flow along each direction, projected on x and y
        const t0 = in0 + out0, t1 = in1 + out1, t2 = in2 + out2, t3 = in3 + out3;
        const t4 = in4 + out4, t5 = in5 + out5, t6 = in6 + out6, t7 = in7 + out7;
        const wx = 0.5 * (t1 - t0 + (t5 + t7 - t4 - t6) * DIAG_W);
        const wy = 0.5 * (t3 - t2 + (t6 + t7 - t4 - t5) * DIAG_W);
        let uu = wx / (l * dbar);
        let vv = wy / (l * dbar);
        speed = Math.sqrt(uu * uu + vv * vv);
        if (speed > vmax) { const sc = vmax / speed; uu *= sc; vv *= sc; speed = vmax; }
        u[i] = uu; v[i] = vv;
      } else {
        u[i] = 0; v[i] = 0;
      }

      // erosion and deposition against the carrying capacity
      const r = dn * ramp;
      const t = tilt[i];
      const cap = kc * (t > minTilt ? t : minTilt) * speed * (r < 1 ? r : 1);
      let dzi = 0;
      if (cap > si) {
        let hd = hard[i];
        if (strata > 0) { const sh = strataHardness(b[i], strata, period); if (sh > hd) hd = sh; }
        let amt = ks * (1 - resistK * hd) * (cap - si) * dt;
        if (amt > maxErode) amt = maxErode;
        if (amt > 0) {
          dzi = -amt;
          si += amt;
          eroded += amt;
          const al = alluv[i] - amt;
          alluv[i] = al > 0 ? al : 0;
        }
      } else if (si > 0) {
        let amt = kdep * (si - cap) * dt;
        if (amt > si || si - amt < 1e-7) amt = si; // settle the last trace (no subnormals)
        dzi = amt;
        si -= amt;
        deposited += amt;
        alluv[i] += amt;
      }
      dz[i] = dzi;
      s2[i] = si;
      if (evap > 0) {
        // flush tiny films to zero: keeps values out of the slow subnormal float range
        dn *= keep;
        if (dn < 1e-6) dn = 0;
      }
      d2[i] = dn;
      let fq = flow[i];
      fq += (dn * speed - fq) * flowK;
      flow[i] = fq > 1e-6 ? fq : 0;
    }
  }
  sim.d = d2; sim.d2 = d;
  sim.s = s2; sim.s2 = s;

  // 4. Thermal erosion, computed from the same bed as the hydraulic step, then both
  // changes go into the bed together through one filter
  const slumped = p.thermal > 0 ? thermalTransfer(sim, p, dz) : 0;
  if (eroded + deposited + slumped > 0) applyBedChange(sim, p.bedFilter);

  st.eroded += eroded;
  st.deposited += deposited;
  st.drainedWater += drainedW;
  st.drainedSediment += drainedS;
  st.steps++;
  st.time += dt;
}

/**
 * Add this step's bed change (sim.dz) to the bed through the filter
 * dz - c * lap(lap(dz)). Capacity is computed per cell and talus slumping is a
 * per-cell (Jacobi) update, so the two parities of the grid can drift apart: the bed
 * then locks into a 2-cell checkerboard that the pipes cannot feel and that shows as
 * a woven texture on deltas and scree. At c = 1/64 the filter removes that mode
 * completely, passes a 4-cell wave at 94% and leaves wider features almost untouched.
 * Both passes use the same symmetric neighbor pairs with nothing crossing the border,
 * so the volume moved is unchanged, and ground more than two cells from any change
 * is never touched.
 */
export function applyBedChange(sim, c) {
  const { w, h, b, dz, lap } = sim;
  for (let pass = 0; pass < 2; pass++) {
    const src = pass === 0 ? dz : lap;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const inY = y > 0 && y < h - 1;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const v = src[i];
        let sum;
        if (inY && x > 0 && x < w - 1) sum = src[i - 1] + src[i + 1] + src[i - w] + src[i + w] - 4 * v;
        else {
          sum = 0;
          if (x > 0) sum += src[i - 1] - v;
          if (x < w - 1) sum += src[i + 1] - v;
          if (y > 0) sum += src[i - w] - v;
          if (y < h - 1) sum += src[i + w] - v;
        }
        if (pass === 0) lap[i] = sum;
        else b[i] += dz[i] - c * sum;
      }
    }
  }
}

const NX = [-1, 1, 0, 0, -1, 1, -1, 1];
const NY = [0, 0, -1, 1, -1, -1, 1, 1];
const ND = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];
const EX = new Float64Array(8);
const IDX = new Int32Array(8);

/**
 * Thermal erosion as a standalone step (the solver folds it into step()).
 * Conserves terrain volume exactly.
 */
export function thermalStep(sim, p) {
  sim.dz.fill(0);
  if (thermalTransfer(sim, p, sim.dz) > 0) applyBedChange(sim, p.bedFilter);
}

/**
 * Wherever the slope to a neighbor exceeds the talus angle, move material downhill,
 * split across all over-steep neighbors in proportion to how far each exceeds the
 * limit. Adds the change into out (which sums to zero) and returns the volume moved.
 */
function thermalTransfer(sim, p, out) {
  const { w, h, b, hard } = sim;
  // A pit can receive from all eight neighbors at once. Each sends at most
  // 0.5 * frac of its excess, so with frac <= 0.2 a pit rises by at most 0.8 of the
  // excess plus the 0.1 its donor drops: it can fill but never overshoot into a spike.
  const frac = Math.min(0.2, p.thermal * p.dt);
  if (frac <= 0) return 0;
  const talus = p.talus * p.cell;
  const talusD = talus * Math.SQRT2;
  const resistK = p.hardResist;
  const strata = p.strata;
  const period = p.strataPeriod;
  let moved = 0;
  for (let y = 0; y < h; y++) {
    const inY = y > 0 && y < h - 1;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const hi = b[i];
      let sumEx = 0;
      let maxEx = 0;
      let cnt = 0;
      if (inY && x > 0 && x < w - 1) {
        // interior fast path: no bounds checks
        let j, ex;
        j = i - 1; ex = hi - b[j] - talus; if (ex > 0) { EX[cnt] = ex; IDX[cnt++] = j; sumEx += ex; if (ex > maxEx) maxEx = ex; }
        j = i + 1; ex = hi - b[j] - talus; if (ex > 0) { EX[cnt] = ex; IDX[cnt++] = j; sumEx += ex; if (ex > maxEx) maxEx = ex; }
        j = i - w; ex = hi - b[j] - talus; if (ex > 0) { EX[cnt] = ex; IDX[cnt++] = j; sumEx += ex; if (ex > maxEx) maxEx = ex; }
        j = i + w; ex = hi - b[j] - talus; if (ex > 0) { EX[cnt] = ex; IDX[cnt++] = j; sumEx += ex; if (ex > maxEx) maxEx = ex; }
        j = i - w - 1; ex = hi - b[j] - talusD; if (ex > 0) { EX[cnt] = ex; IDX[cnt++] = j; sumEx += ex; if (ex > maxEx) maxEx = ex; }
        j = i - w + 1; ex = hi - b[j] - talusD; if (ex > 0) { EX[cnt] = ex; IDX[cnt++] = j; sumEx += ex; if (ex > maxEx) maxEx = ex; }
        j = i + w - 1; ex = hi - b[j] - talusD; if (ex > 0) { EX[cnt] = ex; IDX[cnt++] = j; sumEx += ex; if (ex > maxEx) maxEx = ex; }
        j = i + w + 1; ex = hi - b[j] - talusD; if (ex > 0) { EX[cnt] = ex; IDX[cnt++] = j; sumEx += ex; if (ex > maxEx) maxEx = ex; }
      } else {
        for (let q = 0; q < 8; q++) {
          const xx = x + NX[q];
          const yy = y + NY[q];
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const j = yy * w + xx;
          const ex = hi - b[j] - talus * ND[q];
          if (ex > 0) { EX[cnt] = ex; IDX[cnt++] = j; sumEx += ex; if (ex > maxEx) maxEx = ex; }
        }
      }
      if (cnt === 0) continue;
      let hd = hard[i];
      if (strata > 0) { const sh = strataHardness(hi, strata, period); if (sh > hd) hd = sh; }
      const m = 0.5 * maxEx * frac * (1 - resistK * hd);
      out[i] -= m;
      moved += m;
      const share = m / sumEx;
      for (let q = 0; q < cnt; q++) out[IDX[q]] += EX[q] * share;
    }
  }
  return moved;
}

/** Sum water (optionally only on land), suspended sediment and terrain, in float64. */
export function totals(sim, seaLevel = SEA_OFF) {
  let water = 0, sediment = 0, terrain = 0, wet = 0;
  const { n, b, d, s } = sim;
  for (let i = 0; i < n; i++) {
    terrain += b[i];
    sediment += s[i];
    if (b[i] >= seaLevel) {
      water += d[i];
      if (d[i] > 0.02) wet++;
    }
  }
  return { water, sediment, terrain, wetFraction: wet / n };
}

/** Max over-steep slope (height difference minus talus) to any 8-neighbor. */
export function maxSlope(sim) {
  const { w, h, b } = sim;
  let m = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      for (let k = 0; k < 8; k++) {
        const xx = x + NX[k], yy = y + NY[k];
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const sl = (b[i] - b[yy * w + xx]) / ND[k];
        if (sl > m) m = sl;
      }
    }
  }
  return m;
}

/** Safety net: replace non-finite values and clamp absurd depths. Returns count fixed. */
export function sanitize(sim, maxDepth = 1e4) {
  let fixed = 0;
  for (const key of ['b', 'd', 's', 'f', 'u', 'v', 'alluv', 'flow']) {
    const a = sim[key];
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      if (!Number.isFinite(x)) { a[i] = 0; fixed++; } else if (key === 'd' && x > maxDepth) { a[i] = maxDepth; fixed++; }
    }
  }
  return fixed;
}

/** Bilinear sample of a field at fractional grid coordinates (clamped to the grid). */
export function sampleField(sim, field, x, y) {
  const { w, h } = sim;
  const fx = Math.min(w - 1, Math.max(0, x));
  const fy = Math.min(h - 1, Math.max(0, y));
  const x0 = Math.min(w - 2, Math.floor(fx));
  const y0 = Math.min(h - 2, Math.floor(fy));
  const tx = fx - x0, ty = fy - y0;
  const i = y0 * w + x0;
  const a = field[i] + (field[i + 1] - field[i]) * tx;
  const c = field[i + w] + (field[i + w + 1] - field[i + w]) * tx;
  return a + (c - a) * ty;
}

/**
 * Elevation profile along a segment in grid coordinates. Writes into the optional
 * output arrays (to avoid allocation when called every frame) and returns them.
 */
export function sampleProfile(sim, x0, y0, x1, y1, samples, out = {}) {
  const count = Math.max(2, samples | 0);
  const ground = out.ground?.length === count ? out.ground : new Float32Array(count);
  const water = out.water?.length === count ? out.water : new Float32Array(count);
  for (let k = 0; k < count; k++) {
    const t = k / (count - 1);
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t;
    const g = sampleField(sim, sim.b, x, y);
    ground[k] = g;
    water[k] = g + sampleField(sim, sim.d, x, y);
  }
  return { ground, water };
}
