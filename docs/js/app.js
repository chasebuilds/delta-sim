// UI shell: wires the pure simulation core to the renderer, pointer and keyboard input,
// the URL hash and the live readouts.
import { createSim, step, resolveParams, totals, sanitize, sampleProfile, resetWater } from './sim.js';
import { generateTerrain, rasterizeSprings, RELIEF, PRESETS } from './terrain.js';
import { applyBrush, inverseTool, nearestSpring } from './brush.js';
import { decodeHash, encodeHash, normalizeSettings, MAX_SEED } from './state.js';
import { createGLRenderer } from './gl.js';
import { create2DRenderer } from './render2d.js';

const GRID = 256;
const RAIN_SCALE = 0.016; // rain slider (0..1) to water depth per unit time
const SPRING_RATE = 2; // water volume per unit time per spring
const MAX_SPRINGS = 16;
const FRAME_BUDGET_MS = 12; // solver time allowed per frame before substeps are skipped
const PROFILE_SAMPLES = 160;
const TOOL_KEYS = ['rain', 'raise', 'lower', 'rock', 'spring', 'profile'];
const BRUSH_STRENGTH = { rain: 1, dry: 0.35, raise: 0.12, lower: 0.12, rock: 0.15, soften: 0.15 };
const HINTS = {
  rain: ['Drag to pour rain. Invert, right-drag or Alt dries up.', 'Drag to dry up. Turn off Invert to pour rain.'],
  raise: ['Drag to pile up terrain. Invert, right-drag or Alt digs.', 'Drag to dig. Turn off Invert to pile up.'],
  lower: ['Drag to dig. Invert, right-drag or Alt piles up.', 'Drag to pile up. Turn off Invert to dig.'],
  rock: ['Paint hard rock that resists erosion. Invert or Alt softens.', 'Paint to soften rock. Turn off Invert to harden.'],
  spring: ['Click to place a spring. Invert, right-click or Alt removes one.', 'Click near a spring to remove it.'],
  profile: ['Drag a line across the map to see its profile.', 'Drag a line across the map to see its profile.'],
};

const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const demo = query.get('demo') === '1';

// ---------- state ----------
const state = {
  settings: decodeHash(location.hash),
  running: true,
  tool: 'rain',
  invert: false, // sticky inverse brush, for touch screens that have no right button or Alt
  brush: 12,
  springs: [],
  profile: null,
  painting: null,
  hover: null,
  frame: 0,
  dirty: true,
};
if (demo) {
  // demo scenes use the preset's own rain and sea level unless the URL overrides them
  const pick = (k) => (query.has(k) ? query.get(k) : undefined);
  state.settings = normalizeSettings({ seed: pick('seed') ?? state.settings.seed, preset: pick('preset') ?? state.settings.preset, speed: pick('substeps'), rain: pick('rain'), sea: pick('sea'), erosion: pick('erosion') });
  state.running = query.get('play') === '1';
  if (query.get('ui') === '0') document.documentElement.classList.add('bare');
}

const sim = createSim(GRID, GRID);
let terrainInfo = null;
let params = null;

function buildParams() {
  const s = state.settings;
  params = resolveParams({ rain: s.rain * RAIN_SCALE, erosion: s.erosion, seaLevel: s.sea * RELIEF, strata: terrainInfo?.strata ?? 0, strataPeriod: terrainInfo?.strataPeriod });
}

function syncSprings() {
  rasterizeSprings(sim.spring, GRID, GRID, state.springs);
}

function rebuildTerrain() {
  const { preset, seed } = state.settings;
  terrainInfo = generateTerrain(preset, seed, GRID);
  sim.b.set(terrainInfo.height);
  sim.hard.set(terrainInfo.hard);
  resetWater(sim);
  state.springs = terrainInfo.springs.map((sp) => ({ ...sp, rate: SPRING_RATE }));
  syncSprings();
  buildParams();
  state.frame = 0;
  state.dirty = true;
}

// ---------- rendering ----------
const mapEl = $('map');
let canvas = $('terrain');
const overlay = $('overlay');
const octx = overlay.getContext('2d');
let renderer = null;

function makeRenderer() {
  const force2d = query.get('renderer') === '2d';
  renderer = (!force2d && createGLRenderer(canvas, GRID, GRID)) || null;
  if (!renderer) {
    if (canvas.dataset.used) {
      // a canvas that already had a WebGL context cannot give a 2D one: swap it
      const fresh = canvas.cloneNode(false);
      canvas.replaceWith(fresh);
      canvas = fresh;
      bindPointer(canvas);
    }
    renderer = create2DRenderer(canvas, GRID, GRID);
  }
  if (!renderer) throw new Error('This browser can draw neither WebGL2 nor a 2D canvas.');
  canvas.dataset.used = '1';
  $('stRenderer').textContent = renderer.kind === 'webgl2' ? 'WebGL2' : 'Canvas 2D';
  sizeCanvases();
}

let mapPx = 0;
function layout() {
  const mobile = matchMedia('(max-width: 760px)').matches;
  const bare = document.documentElement.classList.contains('bare');
  const stage = $('stage');
  let size;
  if (bare) size = Math.min(innerWidth, innerHeight) - 24;
  else if (mobile) size = Math.min(stage.clientWidth, innerHeight * 0.62);
  else size = Math.min(stage.clientWidth, stage.clientHeight);
  size = Math.max(160, Math.floor(size));
  mapEl.style.setProperty('--map-size', `${size}px`);
  sizeCanvases(size);
}

function sizeCanvases(size = mapEl.clientWidth) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const px = Math.max(64, Math.round(size * dpr));
  if (px === mapPx && canvas.width === px) return;
  mapPx = px;
  canvas.width = px; canvas.height = px;
  overlay.width = px; overlay.height = px;
  state.dirty = true;
}

function viewTime() {
  if (reduceMotion) return 0;
  return demo ? state.frame * 0.05 : performance.now() / 1000;
}

function render() {
  renderer.render(sim, { sea: params.seaLevel, time: viewTime(), strata: params.strata, period: params.strataPeriod });
  drawOverlay();
}

function drawOverlay() {
  const px = overlay.width;
  const k = px / GRID;
  octx.clearRect(0, 0, px, px);
  const t = viewTime();
  const dpr = px / Math.max(1, mapEl.clientWidth);
  // springs
  for (const sp of state.springs) {
    const x = (sp.x + 0.5) * k, y = (sp.y + 0.5) * k;
    const pulse = (t * 0.8) % 1;
    octx.beginPath();
    octx.arc(x, y, (5 + pulse * 10) * dpr, 0, Math.PI * 2);
    octx.strokeStyle = `rgba(190, 240, 255, ${0.75 * (1 - pulse)})`;
    octx.lineWidth = 1.5 * dpr;
    octx.stroke();
    octx.beginPath();
    octx.arc(x, y, 3.2 * dpr, 0, Math.PI * 2);
    octx.fillStyle = '#e9fbff';
    octx.fill();
    octx.lineWidth = 1.2 * dpr;
    octx.strokeStyle = 'rgba(20, 70, 90, .8)';
    octx.stroke();
  }
  // cross-section line
  const pr = state.profile;
  if (pr) {
    const ax = (pr.x0 + 0.5) * k, ay = (pr.y0 + 0.5) * k, bx = (pr.x1 + 0.5) * k, by = (pr.y1 + 0.5) * k;
    octx.lineCap = 'round';
    octx.lineWidth = 4 * dpr;
    octx.strokeStyle = 'rgba(20, 12, 8, .35)';
    octx.beginPath(); octx.moveTo(ax, ay); octx.lineTo(bx, by); octx.stroke();
    octx.lineWidth = 2 * dpr;
    octx.strokeStyle = '#fff6ea';
    octx.setLineDash([6 * dpr, 5 * dpr]);
    octx.beginPath(); octx.moveTo(ax, ay); octx.lineTo(bx, by); octx.stroke();
    octx.setLineDash([]);
    octx.font = `600 ${11 * dpr}px ui-monospace, Consolas, monospace`;
    octx.textAlign = 'center';
    octx.textBaseline = 'middle';
    for (const [x, y, label] of [[ax, ay, 'A'], [bx, by, 'B']]) {
      octx.beginPath(); octx.arc(x, y, 8 * dpr, 0, Math.PI * 2);
      octx.fillStyle = '#e2583a'; octx.fill();
      octx.fillStyle = '#fff'; octx.fillText(label, x, y + 0.5 * dpr);
    }
  }
  // brush cursor
  const hv = state.hover;
  if (hv && state.tool !== 'profile' && state.tool !== 'spring') {
    const x = (hv.x + 0.5) * k, y = (hv.y + 0.5) * k;
    octx.beginPath();
    octx.arc(x, y, state.brush * k, 0, Math.PI * 2);
    octx.lineWidth = 1.5 * dpr;
    octx.strokeStyle = 'rgba(255, 248, 238, .9)';
    octx.setLineDash([4 * dpr, 4 * dpr]);
    octx.stroke();
    octx.setLineDash([]);
  }
}

// ---------- simulation loop ----------
let lastStats = 0;
let frames = 0;
let frameMsAvg = 0;
let simMsAvg = 0;
let substepsLast = 0;
let fps = 0;
let fpsT0 = performance.now();

function paintTick() {
  const p = state.painting;
  if (!p || p.kind !== 'brush') return;
  const tool = p.inverse ? inverseTool(state.tool) : state.tool;
  const strength = BRUSH_STRENGTH[tool] ?? 0.1;
  // stamp along the path since last frame so fast strokes leave no gaps
  const dist = Math.hypot(p.x - p.lx, p.y - p.ly);
  const spacing = Math.max(1, state.brush * 0.3);
  const count = Math.max(1, Math.ceil(dist / spacing));
  let hardChanged = false;
  for (let k = 1; k <= count; k++) {
    const f = k / count;
    hardChanged = applyBrush(sim, tool, p.lx + (p.x - p.lx) * f, p.ly + (p.y - p.ly) * f, state.brush, strength / count) || hardChanged;
  }
  p.lx = p.x; p.ly = p.y;
  state.dirty = true;
}

function advance(substeps, budget = Infinity) {
  const t0 = performance.now();
  let k = 0;
  for (; k < substeps; k++) {
    step(sim, params);
    if (performance.now() - t0 > budget) { k++; break; }
  }
  state.frame++;
  if (state.frame % 120 === 0) sanitize(sim);
  substepsLast = k;
  state.dirty = true;
  return performance.now() - t0;
}

function loop(now) {
  const t0 = performance.now();
  paintTick();
  let simMs = 0;
  if (state.running) simMs = advance(state.settings.speed, FRAME_BUDGET_MS);
  if (state.dirty) {
    render();
    state.dirty = false;
  } else if (state.springs.length && !reduceMotion) {
    drawOverlay(); // paused: only the spring markers animate, the terrain is unchanged
  }
  if (state.profile && (state.frame % 4 === 0 || !state.running)) drawProfile();
  const frameMs = performance.now() - t0;
  frameMsAvg += (frameMs - frameMsAvg) * 0.1;
  simMsAvg += (simMs - simMsAvg) * 0.1;
  frames++;
  if (now - fpsT0 >= 500) {
    fps = (frames * 1000) / (now - fpsT0);
    frames = 0;
    fpsT0 = now;
  }
  if (now - lastStats > 250) { updateStats(); lastStats = now; }
  requestAnimationFrame(loop);
}

// ---------- readouts ----------
const fmt = (x) => {
  const a = Math.abs(x);
  if (a >= 1e6) return `${(x / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `${(x / 1e3).toFixed(1)}k`;
  if (a >= 1e3) return `${(x / 1e3).toFixed(2)}k`;
  return x.toFixed(a >= 100 ? 0 : 1);
};

function updateStats() {
  const tt = totals(sim, params.seaLevel);
  $('stWater').textContent = fmt(tt.water);
  $('stSed').textContent = fmt(sim.stats.eroded);
  $('stSusp').textContent = fmt(tt.sediment);
  $('stTime').textContent = fmt(sim.stats.time);
  $('stFrame').textContent = `${frameMsAvg.toFixed(1)} ms`;
  $('stSim').textContent = `${simMsAvg.toFixed(1)} ms`;
  $('stFps').textContent = `${Math.round(fps)} fps, ${substepsLast} steps/frame`;
  $('stGrid').textContent = `${GRID} x ${GRID}`;
}

const prof = { ground: new Float32Array(PROFILE_SAMPLES), water: new Float32Array(PROFILE_SAMPLES) };
function drawProfile() {
  const svg = $('profileSvg');
  const pr = state.profile;
  if (!pr) { svg.innerHTML = ''; return; }
  sampleProfile(sim, pr.x0, pr.y0, pr.x1, pr.y1, PROFILE_SAMPLES, prof);
  const W = 240, H = 110;
  let hi = params.seaLevel > 0 ? params.seaLevel : 0;
  for (let k = 0; k < PROFILE_SAMPLES; k++) hi = Math.max(hi, prof.water[k]);
  hi = Math.max(4, hi * 1.08);
  const X = (k) => ((k / (PROFILE_SAMPLES - 1)) * W).toFixed(1);
  const Y = (z) => (H - (Math.max(0, z) / hi) * (H - 6)).toFixed(1);
  let ground = `M0 ${H} `;
  let water = '';
  for (let k = 0; k < PROFILE_SAMPLES; k++) ground += `L${X(k)} ${Y(prof.ground[k])} `;
  ground += `L${W} ${H} Z`;
  // water polygons only where there is visible water
  let run = [];
  const flush = () => {
    if (run.length > 1) {
      water += `M${X(run[0])} ${Y(prof.ground[run[0]])} `;
      for (const k of run) water += `L${X(k)} ${Y(prof.water[k])} `;
      for (let j = run.length - 1; j >= 0; j--) water += `L${X(run[j])} ${Y(prof.ground[run[j]])} `;
      water += 'Z ';
    }
    run = [];
  };
  for (let k = 0; k < PROFILE_SAMPLES; k++) {
    if (prof.water[k] - prof.ground[k] > 0.03 * (hi / 40)) run.push(k); else flush();
  }
  flush();
  const seaY = Y(params.seaLevel);
  svg.innerHTML = `<path class="ground" d="${ground}"/>${water ? `<path class="water" d="${water}"/>` : ''}<line class="sea" x1="0" x2="${W}" y1="${seaY}" y2="${seaY}"/>`
    + `<text x="4" y="12" font-size="9" fill="currentColor" stroke="none" opacity=".6">A</text><text x="${W - 10}" y="12" font-size="9" fill="currentColor" stroke="none" opacity=".6">B</text>`;
  $('profileHint').textContent = `Peak ${Math.max(...prof.ground).toFixed(1)}, sea ${params.seaLevel.toFixed(1)} (height units).`;
}

// ---------- controls ----------
function setRunning(on) {
  state.running = on;
  const b = $('playBtn');
  b.setAttribute('aria-pressed', String(on));
  $('playLabel').textContent = on ? 'Pause' : 'Play';
}

function setTool(tool) {
  if (!TOOL_KEYS.includes(tool)) return;
  state.tool = tool;
  for (const b of document.querySelectorAll('#tools button')) {
    const on = b.dataset.tool === tool;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  $('toolHint').textContent = HINTS[tool][state.invert ? 1 : 0];
  if (tool !== 'rain') dismissMapHint();
  state.dirty = true;
}

function setInvert(on) {
  state.invert = on;
  $('invertBtn').setAttribute('aria-pressed', String(on));
  $('toolHint').textContent = HINTS[state.tool][on ? 1 : 0];
}

function setSliderFill(input) {
  const min = Number(input.min), max = Number(input.max);
  input.style.setProperty('--pct', `${((Number(input.value) - min) / (max - min)) * 100}%`);
}

const SLIDERS = {
  speed: { fmt: (v) => `${v}x` },
  rain: { fmt: (v) => v.toFixed(2) },
  erosion: { fmt: (v) => v.toFixed(2) },
  sea: { fmt: (v) => v.toFixed(2) },
};

function syncUI() {
  const s = state.settings;
  for (const [key, cfg] of Object.entries(SLIDERS)) {
    const el = $(key);
    el.value = String(s[key]);
    $(`${key}Out`).textContent = cfg.fmt(s[key]);
    setSliderFill(el);
  }
  $('brush').value = String(state.brush);
  $('brushOut').textContent = String(state.brush);
  setSliderFill($('brush'));
  if (document.activeElement !== $('seed')) $('seed').value = String(s.seed);
  for (const c of document.querySelectorAll('#presets .chip')) c.setAttribute('aria-pressed', String(c.dataset.preset === s.preset));
}

let hashTimer = 0;
let lastHash = '';
function writeHash() {
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    lastHash = `#${encodeHash(state.settings)}`;
    if (!demo && location.hash !== lastHash) history.replaceState(null, '', lastHash);
  }, 150);
}

function applySettings(next, { rebuild = false } = {}) {
  const prev = state.settings;
  state.settings = normalizeSettings(next);
  if (rebuild || prev.seed !== state.settings.seed || prev.preset !== state.settings.preset) rebuildTerrain();
  else buildParams();
  syncUI();
  writeHash();
  state.dirty = true;
}

function choosePreset(id) {
  const info = PRESETS[id];
  if (!info) return;
  applySettings({ ...state.settings, preset: id, rain: info.rain, sea: info.sea }, { rebuild: true });
  toast(`${info.label}, seed ${state.settings.seed}`);
}

function randomSeed() {
  const seed = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  applySettings({ ...state.settings, seed }, { rebuild: true });
  toast(`Seed ${seed}`);
}

let toastTimer = 0;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

async function copyLink() {
  writeHash();
  const url = `${location.origin}${location.pathname}#${encodeHash(state.settings)}`;
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied: seed and settings');
  } catch {
    toast('Copy blocked: the link is in the address bar');
    history.replaceState(null, '', `#${encodeHash(state.settings)}`);
  }
}

function snapshot() {
  render(); // draw and read back in the same task (WebGL buffers are not preserved)
  const name = `delta-${state.settings.preset}-${state.settings.seed}.png`;
  canvas.toBlob((blob) => {
    if (!blob) { toast('Snapshot failed'); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`Saved ${name}`);
  }, 'image/png');
}

function setCollapsed(collapsed) {
  const panel = $('panel');
  panel.dataset.collapsed = String(collapsed);
  $('panelToggle').setAttribute('aria-expanded', String(!collapsed));
  requestAnimationFrame(layout);
}

function openHelp() {
  const d = $('help');
  if (!d.open) d.showModal();
}

// ---------- pointer input ----------
function toGrid(e) {
  const r = canvas.getBoundingClientRect();
  return {
    x: Math.min(GRID - 1, Math.max(0, ((e.clientX - r.left) / r.width) * GRID - 0.5)),
    y: Math.min(GRID - 1, Math.max(0, ((e.clientY - r.top) / r.height) * GRID - 0.5)),
  };
}

function dismissMapHint() {
  const hint = $('mapHint');
  if (hint.hidden || hint.classList.contains('gone')) return;
  hint.classList.add('gone');
  setTimeout(() => { hint.hidden = true; }, 700);
}

function bindPointer(el) {
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.button !== 2) return;
    e.preventDefault();
    dismissMapHint();
    try { el.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    const g = toGrid(e);
    const inverse = (e.button === 2 || e.altKey) !== state.invert;
    state.hover = g;
    if (state.tool === 'spring') {
      if (inverse) {
        const i = nearestSpring(state.springs, g.x, g.y, 12);
        if (i >= 0) { state.springs.splice(i, 1); toast('Spring removed'); }
      } else if (state.springs.length >= MAX_SPRINGS) {
        toast(`At most ${MAX_SPRINGS} springs. Alt-click removes one.`);
      } else {
        state.springs.push({ x: Math.round(g.x), y: Math.round(g.y), rate: SPRING_RATE });
      }
      syncSprings();
      state.dirty = true;
      return;
    }
    if (state.tool === 'profile') {
      state.profile = { x0: g.x, y0: g.y, x1: g.x, y1: g.y };
      state.painting = { kind: 'profile', id: e.pointerId };
      return;
    }
    state.painting = { kind: 'brush', id: e.pointerId, x: g.x, y: g.y, lx: g.x, ly: g.y, inverse };
  });
  el.addEventListener('pointermove', (e) => {
    const g = toGrid(e);
    state.hover = g;
    const p = state.painting;
    if (p && p.id === e.pointerId) {
      if (p.kind === 'profile') { state.profile.x1 = g.x; state.profile.y1 = g.y; drawProfile(); } else { p.x = g.x; p.y = g.y; }
    }
    state.dirty = true;
  });
  const end = (e) => {
    if (state.painting?.id === e.pointerId) {
      if (state.painting.kind === 'profile') {
        const pr = state.profile;
        if (Math.hypot(pr.x1 - pr.x0, pr.y1 - pr.y0) < 2) state.profile = null;
        drawProfile();
      }
      state.painting = null;
    }
  };
  const release = (e) => {
    end(e);
    if (e.pointerType !== 'mouse') { state.hover = null; state.dirty = true; }
  };
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
  el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { state.hover = null; state.dirty = true; } });
}

// ---------- keyboard ----------
const HOLD_KEYS = new Set(['n', 'N', '.', '[', ']', '-', '_', '=', '+']);
function onKey(e) {
  if (e.ctrlKey || e.metaKey) return;
  const tag = e.target?.tagName;
  const typing = tag === 'INPUT' && e.target.type !== 'range';
  if (typing && e.key !== 'Escape') return;
  if ($('help').open && e.key !== '?') return;
  const k = e.key;
  // Holding a toggle or one-shot key must not flicker or repeat it; stepping, brush and speed keys may repeat.
  if (e.repeat && !HOLD_KEYS.has(k)) { if (k === ' ') e.preventDefault(); return; }
  let handled = true;
  if (k === ' ') {
    if (tag === 'BUTTON') return; // let Space activate the focused button
    setRunning(!state.running);
  } else if (k === 'n' || k === 'N' || k === '.') { setRunning(false); advance(state.settings.speed); }
  else if (k >= '1' && k <= '6') setTool(TOOL_KEYS[Number(k) - 1]);
  else if (k === '[') { state.brush = Math.max(3, state.brush - 2); syncUI(); state.dirty = true; }
  else if (k === ']') { state.brush = Math.min(40, state.brush + 2); syncUI(); state.dirty = true; }
  else if (k === '-' || k === '_') applySettings({ ...state.settings, speed: state.settings.speed - 1 });
  else if (k === '=' || k === '+') applySettings({ ...state.settings, speed: state.settings.speed + 1 });
  else if (k === 'r' || k === 'R') randomSeed();
  else if (k === 'i' || k === 'I') setInvert(!state.invert);
  else if (k === 'w' || k === 'W') { resetWater(sim); state.dirty = true; toast('Water drained'); }
  else if (k === 'Backspace') { rebuildTerrain(); toast('Terrain reset'); }
  else if (k === 's' || k === 'S') snapshot();
  else if (k === 'l' || k === 'L') copyLink();
  else if (k === 'c' || k === 'C') setCollapsed($('panel').dataset.collapsed !== 'true');
  else if (k === '?' || k === 'h' || k === 'H') { if ($('help').open) $('help').close(); else openHelp(); }
  else if (k === 'Escape') { state.profile = null; drawProfile(); state.dirty = true; }
  else if (k === 'ArrowLeft' || k === 'ArrowRight') {
    if (e.target?.closest?.('#tools')) {
      const i = TOOL_KEYS.indexOf(state.tool);
      setTool(TOOL_KEYS[(i + (k === 'ArrowRight' ? 1 : TOOL_KEYS.length - 1)) % TOOL_KEYS.length]);
      document.querySelector(`#tools [data-tool="${state.tool}"]`).focus();
    } else handled = false;
  } else handled = false;
  if (handled) e.preventDefault();
}

// ---------- wire up ----------
function init() {
  rebuildTerrain();
  makeRenderer();
  bindPointer(canvas);
  syncUI();
  setTool('rain');
  setRunning(state.running);

  $('playBtn').addEventListener('click', () => setRunning(!state.running));
  $('stepBtn').addEventListener('click', () => { setRunning(false); advance(state.settings.speed); });
  $('shareBtn').addEventListener('click', copyLink);
  $('snapBtn').addEventListener('click', snapshot);
  $('helpBtn').addEventListener('click', openHelp);
  $('invertBtn').addEventListener('click', () => setInvert(!state.invert));
  $('panelToggle').addEventListener('click', () => setCollapsed($('panel').dataset.collapsed !== 'true'));
  for (const b of document.querySelectorAll('#tools button')) b.addEventListener('click', () => setTool(b.dataset.tool));
  for (const c of document.querySelectorAll('#presets .chip')) c.addEventListener('click', () => choosePreset(c.dataset.preset));
  for (const key of Object.keys(SLIDERS)) {
    $(key).addEventListener('input', (e) => applySettings({ ...state.settings, [key]: Number(e.target.value) }));
  }
  $('brush').addEventListener('input', (e) => { state.brush = Number(e.target.value); syncUI(); });
  $('diceBtn').addEventListener('click', randomSeed);
  $('seedForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = $('seed').value.trim();
    const seed = /^\d+$/.test(raw) ? Math.min(MAX_SEED, Number(raw)) : NaN;
    if (!Number.isFinite(seed)) { toast('Seed must be a whole number'); $('seed').value = String(state.settings.seed); return; }
    applySettings({ ...state.settings, seed }, { rebuild: true });
    $('seed').blur();
    toast(`Built seed ${seed}`);
  });
  $('resetWaterBtn').addEventListener('click', () => { resetWater(sim); state.dirty = true; toast('Water drained'); });
  $('resetBtn').addEventListener('click', () => { rebuildTerrain(); toast('Terrain reset'); });
  window.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', () => {
    if (location.hash === lastHash) return;
    applySettings(decodeHash(location.hash));
  });
  new ResizeObserver(layout).observe($('stage'));
  window.addEventListener('resize', layout);
  canvas.addEventListener('webglcontextlost', () => { toast('Graphics reset, switching renderer'); setTimeout(makeRenderer, 0); });
  layout();
  writeHash();

  if (demo) {
    const frames = Math.max(0, Math.min(20000, Number(query.get('frames')) || 0));
    window.__delta = {
      advance(n) {
        // scripted frames: report real solver and frame cost, measured here
        for (let i = 0; i < n; i++) {
          const t0 = performance.now();
          const ms = advance(state.settings.speed);
          render();
          simMsAvg = i === 0 && state.frame <= 1 ? ms : simMsAvg + (ms - simMsAvg) * 0.1;
          frameMsAvg += (performance.now() - t0 - frameMsAvg) * 0.1;
        }
        if (state.profile) drawProfile();
        updateStats();
        $('stFps').textContent = `scripted demo, ${state.settings.speed} steps/frame`;
        return state.frame;
      },
      setProfile(x0, y0, x1, y1) { state.profile = { x0, y0, x1, y1 }; drawProfile(); render(); },
      setTool,
      sim,
      state,
    };
    window.__delta.advance(frames);
    document.documentElement.dataset.ready = '1';
    if (!state.running) return; // static scene, no animation loop needed
  }
  requestAnimationFrame(loop);
}

function start() {
  try {
    init();
    if (!demo) $('mapHint').hidden = false;
  } catch (err) {
    // say so on the map instead of leaving a blank square
    const msg = document.createElement('p');
    msg.className = 'map-error';
    msg.textContent = `Delta could not start: ${err.message}`;
    mapEl.append(msg);
    throw err;
  }
}

// Let the browser paint the page shell first, then build the terrain and compile shaders.
if (demo) start();
else requestAnimationFrame(() => setTimeout(start, 0));
