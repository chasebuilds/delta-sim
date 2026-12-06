import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyBrush, falloff, inverseTool, nearestSpring, TOOLS } from '../docs/js/brush.js';
import { createSim } from '../docs/js/sim.js';
import { sum } from './helpers.js';

test('falloff is 1 at the center, 0 at and past the radius, and decreasing', () => {
  assert.equal(falloff(0, 100), 1);
  assert.equal(falloff(100, 100), 0);
  assert.equal(falloff(400, 100), 0);
  let prev = 1;
  for (let d2 = 1; d2 < 100; d2 += 7) { const f = falloff(d2, 100); assert.ok(f < prev); prev = f; }
});

test('rain adds water centered on the brush', () => {
  const sim = createSim(30, 30);
  applyBrush(sim, 'rain', 15, 15, 5, 1);
  assert.ok(sum(sim.d) > 0);
  assert.ok(sim.d[15 * 30 + 15] > sim.d[15 * 30 + 18]);
  assert.equal(sim.d[0], 0);
});

test('dry removes water but never below zero', () => {
  const sim = createSim(20, 20);
  sim.d.fill(1);
  applyBrush(sim, 'dry', 10, 10, 6, 5);
  assert.ok(sum(sim.d) < 400);
  assert.ok(sim.d.every((x) => x >= 0));
});

test('raise and lower change terrain, lower stops at zero', () => {
  const sim = createSim(20, 20);
  applyBrush(sim, 'raise', 10, 10, 4, 1);
  assert.ok(sim.b[210] > 0);
  for (let k = 0; k < 20; k++) applyBrush(sim, 'lower', 10, 10, 4, 1);
  assert.ok(sim.b.every((x) => x >= 0));
  assert.equal(sim.b[210], 0);
});

test('rock paints hardness up to 1 and soften removes it', () => {
  const sim = createSim(20, 20);
  for (let k = 0; k < 20; k++) assert.equal(applyBrush(sim, 'rock', 10, 10, 5, 1), true);
  assert.equal(sim.hard[210], 1);
  assert.ok(sim.hard.every((x) => x <= 1));
  for (let k = 0; k < 20; k++) applyBrush(sim, 'soften', 10, 10, 5, 1);
  assert.equal(sim.hard[210], 0);
});

test('brushes near the edge stay inside the grid', () => {
  const sim = createSim(10, 10);
  applyBrush(sim, 'raise', 0, 0, 30, 1);
  applyBrush(sim, 'raise', 9.9, 9.9, 3, 1);
  assert.ok(sim.b.every(Number.isFinite));
});

test('invalid brush input does nothing', () => {
  const sim = createSim(10, 10);
  assert.equal(applyBrush(sim, 'raise', NaN, 5, 3, 1), false);
  assert.equal(applyBrush(sim, 'raise', 5, 5, 0, 1), false);
  assert.equal(applyBrush(sim, 'raise', 5, 5, 3, -1), false);
  assert.equal(applyBrush(sim, 'teleport', 5, 5, 3, 1), false);
  assert.equal(sum(sim.b), 0);
});

test('inverse tools pair up', () => {
  assert.equal(inverseTool('rain'), 'dry');
  assert.equal(inverseTool('raise'), 'lower');
  assert.equal(inverseTool('lower'), 'raise');
  assert.equal(inverseTool('rock'), 'soften');
  assert.equal(inverseTool('profile'), 'profile');
  assert.equal(TOOLS.length, 6);
});

test('nearestSpring finds the closest spring within range', () => {
  const springs = [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 12, y: 10 }];
  assert.equal(nearestSpring(springs, 11.4, 10, 5), 2);
  assert.equal(nearestSpring(springs, 1, 1, 5), 0);
  assert.equal(nearestSpring(springs, 50, 50, 5), -1);
  assert.equal(nearestSpring([], 1, 1, 5), -1);
});
