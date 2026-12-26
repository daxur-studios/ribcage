/**
 * Plan 034, 34.7: the anchor line lies on the ground, lifts and drags, and the four ways to stay
 * somewhere cost what they should.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { chainSpec } from '../src/parts/cable.ts';
import { groundHeight, holdPower, SKY, SkyBase, type SkyBaseOptions } from '../src/sky-base.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

/** Runs a base, and watches it once the first ten seconds have settled it. */
function fly(options: SkyBaseOptions, seconds: number) {
  const s = new SkyBase(core, options), lying: number[] = [];
  let far = 0, lowest = Infinity, moved = 0, start: [number, number] | undefined;
  for (let i = 0; i < 60 * seconds; i++) {
    s.step();
    if (i < 600) continue;
    far = Math.max(far, s.fromTarget);
    if (!s.line) continue;
    lying.push(s.lying);
    for (const n of s.line.nodes) lowest = Math.min(lowest, s.p[3 * n + 1]! - groundHeight(s.p[3 * n]!, s.p[3 * n + 2]!));
    const k = 3 * s.line.anchor;
    start ??= [s.p[k]!, s.p[k + 2]!];
    moved = Math.max(moved, Math.hypot(s.p[k]! - start[0], s.p[k + 2]! - start[1]));
  }
  const used = s.used[s.mode], hash = s.world.stateHash;
  s.free();
  return { far, lying, lowest, moved, hash, kW: used.joules / used.seconds / 1000 };
}

test('holding still against twice the wind takes about eight times the power', () => {
  const ratio = holdPower(16) / holdPower(8);
  assert.ok(ratio > 7.5 && ratio < 8.5, `${ratio}`);
  const hold = fly({ mode: 'hold', windMps: 8 }, 30);
  assert.ok(hold.far < 2, `${hold.far} m off`);
});

test('a zone is cheap in a wind that turns and nearly the price of holding in one that does not', () => {
  const run = (mode: 'zone' | 'hold', steady: boolean) => fly({ mode, windMps: 12, steady }, 90);
  const turning = run('zone', false), steady = run('zone', true);
  const [holdTurning, holdSteady] = [run('hold', false), run('hold', true)];
  console.log(`12 m/s: turning zone ${turning.kW.toFixed(0)} kW of ${holdTurning.kW.toFixed(0)}, steady ${steady.kW.toFixed(0)} of ${holdSteady.kW.toFixed(0)}`);
  for (const zone of [turning, steady]) assert.ok(zone.far < SKY.zoneM * 1.1, `${zone.far} m out`);
  assert.ok(turning.kW < 0.6 * holdTurning.kW);
  assert.ok(steady.kW > 0.6 * holdSteady.kW);
});

test('the anchor chain lies on the ground, lifts in more wind and lets the anchor drag in a storm', () => {
  const calm = fly({ mode: 'anchor', windMps: 5, steady: true }, 40);
  const fresh = fly({ mode: 'anchor', windMps: 12, steady: true }, 40);
  const storm = fly({ mode: 'anchor', windMps: 24, steady: true }, 40);
  // Gusts lift all of it now and then, so compare the average.
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  console.log(`lying ${[calm, fresh, storm].map((r) => mean(r.lying).toFixed(1))}, lowest ${[calm, fresh, storm].map((r) => r.lowest.toFixed(2))} m; anchor moved ${calm.moved.toFixed(2)}, ${fresh.moved.toFixed(2)}, ${storm.moved.toFixed(1)} m`);
  assert.ok(mean(calm.lying) > mean(fresh.lying) + 0.5 && mean(fresh.lying) > mean(storm.lying) + 0.5);
  assert.ok(calm.moved < 0.5);
  assert.ok(storm.moved > 20);
  // The ground is drawn from the same heights the engine has, so a point under it by more than the
  // difference between a curve and its 16 m triangles would be sinking.
  for (const run of [calm, fresh, storm]) assert.ok(run.lowest > -1, `${run.lowest}`);
  assert.equal(calm.kW, 0);
});

test('letting go leaves the line behind and a new one can be dropped', () => {
  const s = new SkyBase(core, { mode: 'anchor', windMps: 8, steady: true });
  const run = (seconds: number) => { for (let i = 0; i < 60 * seconds; i++) s.step(); };
  run(15);
  s.setMode('drift');
  const loose = s.position[0];
  run(30);
  console.log(`drifted ${(s.position[0] - loose).toFixed(1)} m in 30 s after letting go`);
  // It starts from rest and is heavy: 1.7 kN of wind on 20 t.
  assert.ok(s.position[0] - loose > 20, 'the base flies off');
  const old = s.dropped[0]!;
  // All but the end that hung from the base.
  for (const n of old.nodes.slice(0, -1)) assert.ok(s.p[3 * n + 1]! < groundHeight(s.p[3 * n]!, s.p[3 * n + 2]!) + 1.5, 'the old line falls');
  s.setMode('anchor');
  run(15);
  assert.ok(s.lying > 0);
  assert.ok(s.line!.anchor > old.anchor);
  s.free();
});

test('one run repeats exactly', () => {
  const once = () => fly({ mode: 'anchor', windMps: 14 }, 12).hash;
  assert.equal(once(), once());
});

test('a chain needs a weight', () => assert.throws(() => chainSpec(0), /weight/));
