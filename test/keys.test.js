// Holding a key should not re-fire toggles (Space, I) or one-shot actions (R, S, L, W).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'js', 'app.js'), 'utf8');
const hold = new Set(JSON.parse(app.match(/const HOLD_KEYS = new Set\((\[.*?\])\);/)[1].replace(/'/g, '"')));

test('auto-repeat is dropped before any key action runs', () => {
  const body = app.slice(app.indexOf('function onKey'));
  assert.ok(body.indexOf('e.repeat && !HOLD_KEYS.has(k)') < body.indexOf('setRunning('));
});

test('only stepping, brush size and speed keys may repeat', () => {
  for (const k of ['n', '.', '[', ']', '-', '=']) assert.ok(hold.has(k), k);
  for (const k of [' ', 'r', 'R', 's', 'l', 'i', 'w', 'Backspace', '1']) assert.ok(!hold.has(k), k);
});
