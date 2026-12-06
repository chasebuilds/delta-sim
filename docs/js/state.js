// Shareable settings: encode to and decode from the URL hash. Pure.
import { PRESETS, PRESET_IDS } from './terrain.js';

export const MAX_SEED = 4294967295;

export const SPEC = Object.freeze({
  seed: { key: 's', type: 'int', min: 0, max: MAX_SEED, def: 2024 },
  preset: { key: 'p', type: 'enum', values: PRESET_IDS, def: 'range' },
  rain: { key: 'r', type: 'num', min: 0, max: 1, def: null, digits: 2 },
  erosion: { key: 'e', type: 'num', min: 0, max: 3, def: 1, digits: 2 },
  sea: { key: 'sl', type: 'num', min: 0, max: 0.7, def: null, digits: 3 },
  speed: { key: 't', type: 'int', min: 1, max: 12, def: 4 },
});

/** Defaults for a preset (rain and sea level come from the preset). */
export function defaultSettings(preset = SPEC.preset.def) {
  const id = PRESETS[preset] ? preset : SPEC.preset.def;
  return { seed: SPEC.seed.def, preset: id, rain: PRESETS[id].rain, erosion: SPEC.erosion.def, sea: PRESETS[id].sea, speed: SPEC.speed.def };
}

function clampValue(spec, raw) {
  if (spec.type === 'enum') return spec.values.includes(raw) ? raw : undefined;
  if (typeof raw === 'string' && raw.trim() === '') return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num)) return undefined;
  let v = Math.min(spec.max, Math.max(spec.min, num));
  if (spec.type === 'int') v = Math.round(v);
  else v = Number(v.toFixed(spec.digits));
  return v;
}

/** Normalize a partial settings object: fill defaults, clamp ranges, drop junk. */
export function normalizeSettings(input = {}) {
  const preset = clampValue(SPEC.preset, input.preset) ?? SPEC.preset.def;
  const out = defaultSettings(preset);
  for (const [name, spec] of Object.entries(SPEC)) {
    if (name === 'preset') continue;
    const v = clampValue(spec, input[name]);
    if (v !== undefined) out[name] = v;
  }
  return out;
}

/** Settings to a compact hash string, without the leading '#'. */
export function encodeHash(settings) {
  const s = normalizeSettings(settings);
  return Object.entries(SPEC)
    .map(([name, spec]) => `${spec.key}=${encodeURIComponent(String(s[name]))}`)
    .join('&');
}

/** Parse a hash (with or without '#'); unknown keys are ignored, bad values fall back. */
export function decodeHash(hash = '') {
  const str = String(hash).replace(/^#/, '');
  const raw = {};
  for (const part of str.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const k = eq < 0 ? part : part.slice(0, eq);
    let val = eq < 0 ? '' : part.slice(eq + 1);
    try { val = decodeURIComponent(val); } catch { continue; }
    const entry = Object.entries(SPEC).find(([, spec]) => spec.key === k);
    if (entry) raw[entry[0]] = val;
  }
  return normalizeSettings(raw);
}
