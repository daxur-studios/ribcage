/** Vessel interiors: things sleep until it matters, leave only through a real opening, and no kilogram or push goes missing. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { Interior, OUTSIDE, type Gone, type Hull, type RoomPlan, type Thing } from '../src/interior.ts';

const DT = 1 / 60;
/** `rooms` boxes in a row along x, each 10 m long, 6 m high and wide, moved by hand. */
class Boxes implements Hull {
  readonly built: Float64Array;
  pos: Float64Array; was: Float64Array;
  dt = DT; gravity = 0; outsidePa = 0;
  v = [0, 0, 0];
  readonly pushed = [0, 0, 0];
  readonly plan: RoomPlan[];
  constructor(rooms: number, pressure = 0) {
    this.built = Float64Array.from(Array.from({ length: rooms + 1 }, (_, i) => [[-3, -3], [3, -3], [3, 3], [-3, 3]].flatMap(([y, z]) => [i * 10, y!, z!])).flat());
    this.pos = this.built.slice(); this.was = this.built.slice();
    this.plan = Array.from({ length: rooms }, (_, i): RoomPlan => {
      const a = i * 4, ring = (o: number): number[] => [o, o + 1, o + 2, o + 3];
      return { joints: [...ring(a), ...ring(a + 4)], pressure, walls: [
        ...[0, 1, 2, 3].map(j => ({ joints: [a + j, a + (j + 1) % 4, a + 4 + (j + 1) % 4, a + 4 + j], to: OUTSIDE })),
        { joints: ring(a), to: i ? i - 1 : OUTSIDE }, { joints: ring(a + 4), to: i < rooms - 1 ? i + 1 : OUTSIDE }] };
    });
  }
  push(_: number, x: number, y: number, z: number): void { this.pushed[0]! += x; this.pushed[1]! += y; this.pushed[2]! += z; }
  move(): void { this.was.set(this.pos); for (let i = 0; i < this.pos.length; i++) this.pos[i]! += this.v[i % 3]! * DT; }
}
const crate = (room: number, x: number, more: Partial<Thing> = {}): Thing => ({ room, x, y: -2, z: 0, kg: 1000, radius: 0.8, kind: 'solid', grip: 50, ...more });
function setup(rooms: number, things: Thing[], pressure = 0): { h: Boxes; i: Interior; gone: Gone[]; run: (s: number, each?: () => void) => void } {
  const h = new Boxes(rooms, pressure), gone: Gone[] = [], i = new Interior(h.built, h.plan, things, t => gone.push(t));
  return { h, i, gone, run: (s, each) => { for (let k = 0; k < Math.round(s / DT); k++) { each?.(); h.move(); i.step(h); } } };
}

test('fixed things are only weight, and follow a hull that turns', () => {
  const { h, i, run } = setup(2, [crate(0, 5), crate(1, 14, { kg: 500 })]);
  run(1);
  const load = new Float64Array(12);
  i.weigh(load);
  assert.ok(Math.abs(load.reduce((a, v) => a + v, 0) - 1500) < 1e-9);
  // A quarter turn about x takes y to z.
  for (let n = 0; n < 12; n++) { const [y, z] = [h.built[n * 3 + 1]!, h.built[n * 3 + 2]!]; h.pos[n * 3 + 1] = -z; h.pos[n * 3 + 2] = y; }
  const at = i.where(i.things[0]!, h.pos);
  assert.ok(Math.abs(at[0]! - 5) < 1e-9 && Math.abs(at[1]!) < 1e-9 && Math.abs(at[2]! + 2) < 1e-9, String(at));
  assert.equal(i.loose, 0);
});

test('a hard shove breaks weak fixings only, and what comes loose stays aboard and settles again', () => {
  const { h, i, gone, run } = setup(1, [crate(0, 5, { grip: 20 }), crate(0, 5, { z: 2, grip: 200 })]);
  h.gravity = 9.81;
  run(1);
  assert.equal(i.loose, 0);
  run(0.5, () => { h.v[0]! += 40 * DT; });
  assert.equal(i.loose, 1);
  run(20);
  assert.equal(gone.length, 0);
  assert.equal(i.loose, 0, 'it sleeps again');
  const at = i.where(i.things[0]!, h.pos);
  assert.ok(at[1]! > -2.3 && at[1]! < -2.1, `on the floor at ${at[1]}`);
});

test('walls take exactly the push a loose thing loses', () => {
  const { h, i, run } = setup(1, [crate(0, 5, { grip: 20 })]);
  h.v = [30, 0, 0]; h.move(); i.step(h);
  // The hull stops dead and the crate does not.
  h.v = [0, 0, 0];
  run(0.1);
  const t = i.things[0]!;
  assert.ok(t.loose);
  const before = t.speed.map((v, k) => v * t.kg + h.pushed[k]!), fast = t.speed[0]!;
  assert.ok(t.speed[0]! > 20, `it keeps going at ${t.speed[0]} m/s`);
  run(1);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(h.pushed[k]! + t.speed[k]! * t.kg - before[k]!) < 1e-6);
  assert.ok(fast - t.speed[0]! > 10, 'it hit the far wall');
});

test('air rushing out of a torn wall takes loose things through that hole and no other', () => {
  const { h, i, gone, run } = setup(2, [crate(0, 5), crate(0, 3, { y: 0, z: -2, kg: 200, grip: 5 }), crate(1, 15)], 100_000);
  run(0.5);
  i.tear(0, 0);
  // Wall 0 is the one at z = -3.
  run(3);
  assert.ok(i.pressure(0) < 1000 && i.pressure(1) > 99_999, `${i.pressure(0)} and ${i.pressure(1)} Pa`);
  assert.ok(gone.length >= 1, 'something left');
  for (const g of gone) assert.ok(g.speed[2]! < -1 || g.speed[1]! < -1, `left at ${g.speed}`);
  assert.equal(gone.length + i.things.length, 3);
  assert.equal(i.things.find(t => t.room === 1)!.loose, false, 'the next room never woke');
  assert.equal(h.gravity, 0);
});

test('a torn wall between rooms shares their air and lets things through', () => {
  const { h, i, gone, run } = setup(2, [crate(0, 8.5, { y: 0 })], 100_000);
  const all = i.pressure(0) + i.pressure(1);
  i.tear(0, 5);
  run(0.05);
  h.v = [-3, 0, 0];
  run(3);
  assert.equal(i.things[0]!.room, 1);
  assert.ok(Math.abs(i.pressure(0) + i.pressure(1) - all) < 1e-3);
  i.tear(1, 5);
  run(2);
  assert.ok(i.pressure(0) < 5000, `both rooms empty through one hole, ${i.pressure(0)} Pa`);
  assert.equal(gone.length, 1);
});

test('a hole that is too small holds things back', () => {
  const { i, gone, run } = setup(1, [crate(0, 5, { radius: 2.9, y: 0, grip: 0.1 })], 100_000);
  i.tear(0, 4);
  run(8);
  assert.equal(gone.length, 1);
  const tight = setup(1, [crate(0, 5, { radius: 3.05, y: 0, grip: 0.1 })], 100_000);
  tight.i.tear(0, 4);
  tight.run(8);
  assert.equal(tight.gone.length, 0);
});

test('a tank that bursts and a room that is lost keep every kilogram', () => {
  const { i, gone, run } = setup(1, [crate(0, 5, { kind: 'liquid', grip: 20 }), crate(0, 2)], 100_000);
  const h = new Boxes(1);
  const kg = (): number => [...i.things, ...gone].reduce((a, t) => a + t.kg, 0);
  i.blast(0, 5, 0, 0, 5000, h);
  assert.ok(i.loose >= 8, `${i.loose} loose`);
  run(1);
  assert.ok(Math.abs(kg() - 2000) < 1e-6);
  for (const wall of [0, 1, 2]) i.tear(0, wall);
  run(0.1);
  assert.ok(i.isLost(0));
  assert.equal(i.things.length, 0);
  assert.ok(Math.abs(kg() - 2000) < 1e-6);
});

test('a belted passenger carries what they went through', () => {
  const { h, i, run } = setup(1, [crate(0, 5, { kind: 'person', kg: 80, radius: 0.4, grip: 150 })], 100_000);
  h.gravity = 9.81;
  run(1);
  assert.ok(Math.abs(i.harm(i.things[0]!).peak - 9.81) < 0.01);
  run(0.5, () => { h.v[0]! += 60 * DT; });
  assert.equal(i.loose, 0);
  assert.ok(i.harm(i.things[0]!).peak > 50 && i.harm(i.things[0]!).peak < 65);
  i.tear(0, 4);
  run(5);
  const { airless } = i.harm(i.things[0]!);
  assert.equal(i.loose, 0, 'the belt holds');
  assert.ok(airless > 4 && airless < 5, `${airless} s without air`);
});

test('the same accident happens twice', () => {
  const once = (): number[] => {
    const { i, run, gone } = setup(2, [crate(0, 5), crate(0, 2, { kind: 'liquid' }), crate(1, 15)], 100_000);
    i.tear(0, 5); i.tear(1, 0);
    run(3);
    return [...i.things.flatMap(t => t.at), ...gone.flatMap(t => t.speed)];
  };
  assert.deepEqual(once(), once());
});
