import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeHash, decodeHash, normalizeSettings, defaultSettings, SPEC, MAX_SEED } from '../docs/js/state.js';
import { PRESETS, PRESET_IDS } from '../docs/js/terrain.js';

test('encode then decode round-trips every field', () => {
  const s = { seed: 123456, preset: 'canyon', rain: 0.37, erosion: 2.25, sea: 0.315, speed: 9 };
  assert.deepEqual(decodeHash(encodeHash(s)), s);
  assert.deepEqual(decodeHash(`#${encodeHash(s)}`), s);
});

test('round trip holds for many random settings', () => {
  let x = 1;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let k = 0; k < 200; k++) {
    const s = normalizeSettings({
      seed: Math.floor(rnd() * MAX_SEED), preset: PRESET_IDS[k % PRESET_IDS.length],
      rain: rnd(), erosion: rnd() * 3, sea: rnd() * 0.7, speed: 1 + Math.floor(rnd() * 12),
    });
    assert.deepEqual(decodeHash(encodeHash(s)), s);
  }
});

test('the hash is compact and readable', () => {
  const h = encodeHash({ seed: 7, preset: 'range', rain: 0.25, erosion: 1, sea: 0.2, speed: 4 });
  assert.equal(h, 's=7&p=range&r=0.25&e=1&sl=0.2&t=4');
});

test('empty hash gives defaults', () => {
  const d = decodeHash('');
  assert.deepEqual(d, defaultSettings());
  assert.equal(d.preset, SPEC.preset.def);
});

test('missing rain and sea come from the preset', () => {
  const d = decodeHash('p=volcano&s=5');
  assert.equal(d.rain, PRESETS.volcano.rain);
  assert.equal(d.sea, PRESETS.volcano.sea);
  assert.equal(d.seed, 5);
});

test('out of range values are clamped', () => {
  const d = decodeHash('s=-4&r=9&e=-2&sl=5&t=99');
  assert.equal(d.seed, 0);
  assert.equal(d.rain, 1);
  assert.equal(d.erosion, 0);
  assert.equal(d.sea, 0.7);
  assert.equal(d.speed, 12);
  assert.equal(decodeHash('s=99999999999').seed, MAX_SEED);
});

test('junk values fall back to defaults', () => {
  const d = decodeHash('s=abc&p=moon&r=&e=NaN&t=Infinity&sl=%E0%A4%A');
  assert.deepEqual(d, defaultSettings());
});

test('unknown keys and stray separators are ignored', () => {
  const d = decodeHash('&&x=1&s=8&&evil=<script>&p=plateau&');
  assert.equal(d.seed, 8);
  assert.equal(d.preset, 'plateau');
  assert.equal(Object.keys(d).length, 6);
});

test('integers are rounded and decimals trimmed', () => {
  const d = normalizeSettings({ seed: 12.7, speed: 3.4, rain: 0.123456 });
  assert.equal(d.seed, 13);
  assert.equal(d.speed, 3);
  assert.equal(d.rain, 0.12);
});

test('decode is total: it never throws', () => {
  for (const h of [null, undefined, 42, '%', '#%%%', '=&=&=', 's=1=2', 'p=__proto__']) {
    assert.doesNotThrow(() => decodeHash(h));
  }
  assert.equal(decodeHash('p=__proto__').preset, SPEC.preset.def);
});
