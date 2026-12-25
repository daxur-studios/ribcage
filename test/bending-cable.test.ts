// A tow cable that bends: it carries what a straight one does, and also lies on the ground, goes over a rock and pulls round a post.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { BendingCable } from '../src/bending-cable.ts';
import { CommandBatch, type SolidShape } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { World } from '../src/world.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
type Loose = readonly [number, number, number, number];

/** Loose weights given as [x, y, z, kg]; 0 kg is pinned. */
function weights(nodes: readonly Loose[], ground = false, solid?: SolidShape): World {
  const world = new World(core), batch = new CommandBatch();
  if (ground) batch.setTerrain(33, 33, -32, -32, 2, 0.8);
  batch.setAir(0, 0, [0, 0, 0], 340);
  for (const [x, y, z, kg] of nodes) batch.addNode(x, y, z, kg && 1 / kg, 0.3);
  if (solid) batch.addSolid([solid], { fixed: true });
  assert.equal(world.apply(batch).rejected, 0);
  return world;
}
const run = (world: World, cable: BendingCable, seconds: number, reelMs = 0, each?: () => void): void => {
  for (let i = 0; i < seconds * 60; i++) { cable.tick(reelMs / 60); each?.(); world.step(); }
};
const place = (world: World, node: number): number[] => [...world.positions().slice(node * 3, node * 3 + 3)];

test('it holds a heavy weight steadily, and its pull is the weight', () => {
  const world = weights([[0, 30, 0, 0], [0, 18, 0, 2000]]);
  const cable = new BendingCable(world, 0, [1], { strengthN: 60e3 });
  run(world, cable, 6);
  const heights: number[] = [];
  run(world, cable, 2, 0, () => heights.push(place(world, 1)[1]!));
  const { tensionN, lengthM } = cable.state()!;
  assert.ok(Math.abs(tensionN / (2012 * 9.81) - 1) < 0.15, `pull ${tensionN}`);
  assert.ok(Math.abs(lengthM - 12) < 1e-9);
  assert.ok(Math.max(...heights) - Math.min(...heights) < 0.05, `bobs ${Math.max(...heights) - Math.min(...heights)} m`);
  world.free();
});

test('a winch lifts a weight and pays out again, and gives back what it used', () => {
  const world = weights([[0, 30, 0, 0], [0, 18, 0, 1000]]);
  const cable = new BendingCable(world, 0, [1], { strengthN: 60e3 });
  const [nodes, beams] = [cable.path.length, world.beamCount];
  run(world, cable, 8, 1);
  run(world, cable, 2);
  assert.ok(Math.abs(place(world, 1)[1]! - 26) < 0.2, `up at ${place(world, 1)[1]}`);
  assert.ok(cable.path.length <= nodes - 15, `${cable.path.length} nodes left of ${nodes}`);
  run(world, cable, 8, -1);
  run(world, cable, 2);
  assert.ok(Math.abs(place(world, 1)[1]! - 18) < 0.25, `down at ${place(world, 1)[1]}`);
  assert.equal(cable.path.length, nodes);
  assert.equal(world.beamCount, beams, 'reeling reuses its beams');
  run(world, cable, 20, 1);
  assert.ok(cable.state()!.lengthM > 0.4, 'it stops before it is all in');
  world.free();
});

test('slack, it lies on the ground and over a rock', () => {
  const world = weights([[-6, 0.3, 0, 1300], [6, 0.3, 0, 2500]], true, { kind: 'box', half: [1, 0.6, 1], at: [0, 0, 0] });
  const cable = new BendingCable(world, 0, [1], { strengthN: 60e3, slackM: 2 });
  run(world, cable, 8);
  const p = world.positions(), own = cable.path.slice(1, -1);
  for (const n of own) {
    const [x, y] = [p[n * 3]!, p[n * 3 + 1]!];
    assert.ok(y > (Math.abs(x) < 0.95 ? 0.6 : 0) + 0.02, `sunk at ${x}, ${y}`);
  }
  assert.ok(own.filter((n) => p[n * 3 + 1]! < 0.05).length > own.length / 2, 'most of it lies on the ground');
  assert.ok(cable.state()!.tensionN < 500, `pull ${cable.state()!.tensionN}`);
  world.free();
});

test('it pulls a weight round a post', () => {
  const pull = (post: boolean): { x: number; bend: number } => {
    const world = weights([[-6, 0.3, 0, 1300], [6, 0.3, 0, 2500]], true, post ? { kind: 'capsule', radius: 0.8, halfLength: 3, at: [0, 1, -1] } : undefined);
    const cable = new BendingCable(world, 0, [1], { strengthN: 60e3 });
    let bend = Infinity;
    run(world, cable, 3, 0, () => {
      const [x, , z] = place(world, 1) as [number, number, number], away = Math.hypot(x, z + 14) || 1, batch = new CommandBatch();
      batch.addForce(1, -x / away * 30e3, 0, (-14 - z) / away * 30e3);
      world.apply(batch);
      const p = world.positions();
      for (const n of cable.path.slice(1, -1)) bend = Math.min(bend, Math.hypot(p[n * 3]!, p[n * 3 + 2]! + 1));
    });
    assert.ok(cable.state(), 'it holds');
    const x = place(world, 0)[0]!;
    world.free();
    return { x, bend };
  };
  const round = pull(true);
  assert.ok(round.x > -5, `the weight moved to ${round.x}`);
  assert.ok(round.bend > 0.5, `it went ${0.835 - round.bend} m into the post`);
  assert.ok(pull(false).bend < 0.4, 'with no post it passes through there');
});

test('a sling holds several nodes; too much weight snaps it, and letting go leaves nothing behind', () => {
  const world = weights([[0, 10, 0, 0], [-0.5, 5, 0, 100], [0.5, 5, 0, 100]]);
  const cable = new BendingCable(world, 0, [1, 2], { strengthN: 20e3 });
  run(world, cable, 5);
  assert.ok(Math.abs(cable.state()!.tensionN / (205 * 9.81) - 1) < 0.2, `pull ${cable.state()!.tensionN}`);
  cable.release();
  cable.release();
  assert.equal(cable.state(), null);
  assert.deepEqual([cable.to, cable.path], [[], []]);
  run(world, cable, 1);
  assert.ok(place(world, 1)[1]! < 2);
  world.free();

  const heavy = weights([[0, 10, 0, 0], [0, 5, 0, 2000]]);
  const weak = new BendingCable(heavy, 0, [1], { strengthN: 8e3 });
  run(heavy, weak, 2);
  assert.equal(weak.state(), null);
  assert.throws(() => new BendingCable(heavy, 0, [0], { strengthN: 1 }), RangeError);
  assert.throws(() => new BendingCable(heavy, 0, [1], { strengthN: 0 }), RangeError);
  heavy.free();
});
