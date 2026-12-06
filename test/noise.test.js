import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32, normalizeSeed, createNoise2D, fbm, ridged } from '../docs/js/noise.js';

test('mulberry32 is deterministic for a seed', () => {
  const a = mulberry32(42), b = mulberry32(42);
  for (let i = 0; i < 100; i++) assert.equal(a(), b());
});

test('mulberry32 differs between seeds', () => {
  assert.notEqual(mulberry32(1)(), mulberry32(2)());
});

test('mulberry32 stays in [0, 1)', () => {
  const r = mulberry32(9);
  for (let i = 0; i < 10000; i++) {
    const x = r();
    assert.ok(x >= 0 && x < 1);
  }
});

test('mulberry32 is roughly uniform', () => {
  const r = mulberry32(123);
  const bins = new Array(10).fill(0);
  for (let i = 0; i < 20000; i++) bins[Math.floor(r() * 10)]++;
  for (const c of bins) assert.ok(c > 1700 && c < 2300, `bin count ${c}`);
});

test('normalizeSeed accepts numbers, digit strings and text', () => {
  assert.equal(normalizeSeed(5), 5);
  assert.equal(normalizeSeed('5'), 5);
  assert.equal(normalizeSeed(-5), 5);
  assert.equal(normalizeSeed('4294967296'), 0);
  assert.equal(normalizeSeed('delta'), normalizeSeed('delta'));
  assert.notEqual(normalizeSeed('delta'), normalizeSeed('Delta'));
  assert.ok(Number.isInteger(normalizeSeed(undefined)));
  assert.ok(normalizeSeed(1e20) >= 0);
});

test('noise is deterministic for a seed', () => {
  const a = createNoise2D(2024), b = createNoise2D(2024);
  for (let i = 0; i < 200; i++) {
    const x = i * 0.37, y = i * 0.61 - 20;
    assert.equal(a(x, y), b(x, y));
  }
});

test('noise changes with the seed', () => {
  const a = createNoise2D(1), b = createNoise2D(2);
  let diff = 0;
  for (let i = 0; i < 50; i++) diff += Math.abs(a(i * 0.3 + 0.1, i * 0.7 + 0.2) - b(i * 0.3 + 0.1, i * 0.7 + 0.2));
  assert.ok(diff > 1);
});

test('noise is zero on lattice points and bounded elsewhere', () => {
  const n = createNoise2D(77);
  for (let x = -5; x <= 5; x++) assert.ok(Math.abs(n(x, 3)) < 1e-12);
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < 20000; i++) {
    const v = n(i * 0.0731, i * 0.0517);
    min = Math.min(min, v); max = Math.max(max, v);
  }
  assert.ok(min >= -1.05 && max <= 1.05, `${min} ${max}`);
  assert.ok(max - min > 0.8, 'noise should use most of its range');
});

test('noise is continuous', () => {
  const n = createNoise2D(5);
  for (let i = 0; i < 500; i++) {
    const x = i * 0.113, y = i * 0.071;
    assert.ok(Math.abs(n(x, y) - n(x + 1e-4, y)) < 1e-2);
  }
});

test('noise handles negative and large coordinates', () => {
  const n = createNoise2D(3);
  for (const [x, y] of [[-1000.5, 3.2], [1e6 + 0.3, -1e6 + 0.7], [-0.5, -0.5]]) assert.ok(Number.isFinite(n(x, y)));
});

test('fbm stays in [-1, 1] and is deterministic', () => {
  const n = createNoise2D(11);
  for (let i = 0; i < 2000; i++) {
    const v = fbm(n, i * 0.05, i * 0.031, 6);
    assert.ok(v >= -1 && v <= 1);
    assert.equal(v, fbm(n, i * 0.05, i * 0.031, 6));
  }
});

test('ridged stays in [0, 1]', () => {
  const n = createNoise2D(12);
  for (let i = 0; i < 2000; i++) {
    const v = ridged(n, i * 0.05, i * 0.031, 5);
    assert.ok(v >= 0 && v <= 1, String(v));
  }
});
