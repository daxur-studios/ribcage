/**
 * Plan 016, phase 16.5: mechanisms with self-collision on. The gear swings through its whole
 * stroke with no contact at its own socket (and moves exactly as it does with self-collision off),
 * and a broken leg slides down a hull wall without snagging on the wall's nodes and beams.
 * (The stalled servo is `core/tests/self_mechanisms.rs`.)
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { World } from '../src/world.ts';
import { GEAR, SLIDE, gearStroke, slideScene } from './self-collision-l6.ts';
import { loadCore } from './stability-support.ts';

const core = await loadCore();

test('the gear swings through its stroke with self-collision on: no contact at the socket, same motion as off', () => {
  const off = gearStroke(core, false);
  const on = gearStroke(core, true);
  assert.equal(on.broken, 0);
  assert.equal(on.pairs, 0, 'a self pair formed during the stroke');
  assert.equal(on.impulse, 0, 'self-collision pushed something');
  assert.equal(on.angles.length, off.angles.length);
  assert.ok(on.angles.length >= GEAR.steps / GEAR.sample);
  for (let i = 0; i < on.angles.length; i++) for (let j = 0; j < on.angles[i]!.length; j++) assert.equal(on.angles[i]![j], off.angles[i]![j], `angle ${j} at sample ${i}`);
  // the stroke really moved: some joint's angle changed by more than a quarter turn
  let span = 0;
  for (let j = 0; j < on.angles[0]!.length; j++) {
    const v = on.angles.map((a) => a[j]!);
    span = Math.max(span, Math.max(...v) - Math.min(...v));
  }
  assert.ok(span > Math.PI / 4, `the gear barely moved: ${span}`);
});

test('a broken leg slides down a hull wall without snagging', () => {
  const sc = slideScene();
  const w = new World(core);
  assert.equal(w.apply(sc.setup).rejected, 0);
  const lowest = sc.leg[SLIDE.leg - 1]!;
  const wallX = 0;
  const radius = 0.1;
  let touched = 0;
  let minGap = Infinity;
  let passed = -1;
  for (let s = 0; s < SLIDE.steps; s++) {
    const b = new CommandBatch();
    sc.script(b, s);
    w.apply(b);
    w.step();
    const p = w.positions();
    const y = p[3 * lowest + 1]!;
    const x = p[3 * lowest]!;
    const st = w.selfStats();
    if (st.pairs > 0) touched++;
    if (y > sc.wallBottom) minGap = Math.min(minGap, x - wallX);
    if (passed < 0 && y < sc.wallBottom - 0.5) passed = s;
  }
  assert.ok(touched > 0, 'the leg never touched the wall');
  assert.ok(passed >= 0 && passed <= 70, `the leg was held up: passed the wall's foot at step ${passed}`);
  assert.ok(minGap > 2 * radius - 0.05, `the leg sank into the wall: ${minGap}`);
});
