/**
 * Purpose: plan 014, phase 14.8: the catch tower. A 1.5 t booster is dropped onto two hinged catch
 * arms on a pinned launch tower, which close under it (a scripted close, no autopilot) and lock;
 * the booster is held for 60 s with no arm yielding and the tower standing. A booster dropped
 * beyond the arms is not held. The final hashes are pinned, so a change of the scene, the parts or
 * the core shows up here.
 * Value: the demo scene is a regression test, run headless, with the numbers the plan names.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { catchScene, closeAngle, STOCK, type CatchScene } from '../src/catch-scenes.ts';
import { runScene } from '../src/collision-scenes.ts';
import { Core, EVENT_BREAK, EVENT_JOINT_BROKEN, EVENT_YIELD } from '../src/core.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));

const SIXTY_SECONDS = 3600;

interface Result {
  cs: CatchScene;
  yields: number;
  breaks: number;
  jointBroken: number;
  hash: bigint;
  /** Booster nodes' mean y, and the fastest booster node speed, over the last second (m, m/s). */
  boosterY: number;
  boosterSpeed: number;
  /** The booster's x and y extent at the end (m): upright is about 4.4 wide and 12 tall. */
  boosterWidth: number;
  boosterHeight: number;
  /** Largest tower node move from its start, m, and the pinned base's move. */
  towerDrift: number;
  baseDrift: number;
  angles: number[];
  /** The speed the booster first touches the arms at (m/s, the fall of the booster's mean y in the step before contact). */
  contactStep: number;
}

function run(x: number): Result {
  const cs = catchScene(STOCK, x, SIXTY_SECONDS);
  const tower = cs.scene.spans[0]!;
  const booster = cs.scene.spans[1]!;
  const towerNodes = Array.from({ length: tower.nodes }, (_, i) => tower.node0 + i);
  let start: Float64Array | undefined;
  let yields = 0;
  let breaks = 0;
  let jointBroken = 0;
  let towerDrift = 0;
  let baseDrift = 0;
  let boosterY = 0;
  let boosterSpeed = 0;
  let boosterWidth = 0;
  let boosterHeight = 0;
  let angles: number[] = [];
  let before: Float64Array | undefined;
  const r = runScene(core, cs.scene, (w, step) => {
    const p = w.positions();
    start ??= Float64Array.from(p);
    for (const e of w.events()) {
      if (e.kind === EVENT_YIELD) yields++;
      if (e.kind === EVENT_BREAK) breaks++;
      if (e.kind === EVENT_JOINT_BROKEN) jointBroken++;
    }
    for (const n of towerNodes) {
      const d = Math.hypot(p[3 * n]! - start[3 * n]!, p[3 * n + 1]! - start[3 * n + 1]!, p[3 * n + 2]! - start[3 * n + 2]!);
      if (cs.base.includes(n)) baseDrift = Math.max(baseDrift, d);
      else if (n < 40) towerDrift = Math.max(towerDrift, d);
    }
    if (step === SIXTY_SECONDS - 61) before = Float64Array.from(p);
    if (step === SIXTY_SECONDS - 1) {
      let sum = 0;
      for (let i = 0; i < booster.nodes; i++) {
        const n = booster.node0 + i;
        sum += p[3 * n + 1]!;
        boosterSpeed = Math.max(boosterSpeed, Math.hypot(p[3 * n]! - before![3 * n]!, p[3 * n + 1]! - before![3 * n + 1]!, p[3 * n + 2]! - before![3 * n + 2]!));
      }
      boosterY = sum / booster.nodes;
      const xs = Array.from({ length: booster.nodes }, (_, i) => p[3 * (booster.node0 + i)]!);
      const ys = Array.from({ length: booster.nodes }, (_, i) => p[3 * (booster.node0 + i) + 1]!);
      boosterWidth = Math.max(...xs) - Math.min(...xs);
      boosterHeight = Math.max(...ys) - Math.min(...ys);
      angles = Array.from(w.joints().angle).slice(0, 2);
    }
  });
  return { cs, yields, breaks, jointBroken, hash: r.metrics.hash, boosterY, boosterSpeed, boosterWidth, boosterHeight, towerDrift, baseDrift, angles, contactStep: r.metrics.contactStep };
}

test('the stock booster is caught by the closing arms and held for 60 s', () => {
  const r = run(0);
  const closed = closeAngle(STOCK);
  assert.ok(r.contactStep > 30, `the arms close before the booster touches them (first contact at step ${r.contactStep})`);
  assert.equal(r.yields, 0, 'no member yields');
  assert.equal(r.breaks, 0, 'no member breaks');
  assert.equal(r.jointBroken, 0, 'neither arm lock gives way');
  for (const a of r.angles) assert.ok(Math.abs(a - closed) < 0.03, `an arm holds its angle (${a}) near closed (${closed})`);
  assert.ok(r.boosterY > 30 && r.boosterY < 36, `the booster hangs from the arms (mean y ${r.boosterY})`);
  assert.ok(r.boosterHeight > 11.5 && r.boosterWidth < 5, `the booster hangs upright, not tipped over (${r.boosterWidth} m wide, ${r.boosterHeight} m tall)`);
  assert.ok(r.boosterSpeed < 0.05, `the booster is at rest over the last second (${r.boosterSpeed} m moved)`);
  assert.ok(r.baseDrift < 1e-9, 'the pinned base does not move');
  assert.ok(r.towerDrift < 0.15, `the tower stands (column and head moved ${r.towerDrift} m)`);
  assert.equal(r.hash, 2634873910989643172n);
});

test('a booster dropped beyond the arms is rejected', () => {
  const r = run(6);
  assert.ok(r.boosterY < 5, `the booster is on the ground (mean y ${r.boosterY})`);
  assert.equal(r.jointBroken, 0);
  assert.ok(r.towerDrift < 0.15, `the tower stands (column and head moved ${r.towerDrift} m)`);
  assert.equal(r.hash, 18181879690373331530n);
});
