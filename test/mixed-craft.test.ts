// Plan 031, phase 31.7: craft with solid parts. The reference plane with a solid fuselage, nose, tail
// and engine and live wings (test/fixtures/plane-solid.craft.json) flies the circuit of phase 6.10,
// clips a static rock, loses a wing and glances off; a rigid, soft, rigid chain hangs and
// swings; a solid tank rests and parks; the craft file says `solid` and refuses what cannot be.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, REJECTED } from '../src/commands.ts';
import { BEAM_BROKEN, BEAM_YIELDED, Core, NODE_FROZEN, NODE_PARKED } from '../src/core.ts';
import { compileCraft } from '../src/parts/assemble.ts';
import { CraftFileError, loadCraft, parseCraft, saveCraft, type CraftFile } from '../src/parts/craft-file.ts';
import { CIRCUIT, planeState, preparePlaneFlight, recordCircuit, SOLID_TRIM_DEGREES, START_HEIGHT, trimFromDegrees } from '../src/plane-flight.ts';
import { replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const PLANE = readFileSync(new URL('./fixtures/plane-solid.craft.json', import.meta.url), 'utf8');
const TRIM = trimFromDegrees(SOLID_TRIM_DEGREES);
const loadCore = () => Core.load(new Uint8Array(readFileSync(WASM_PATH)));

const refused = (file: unknown, code: string, reason: RegExp) =>
  assert.throws(() => parseCraft(JSON.stringify(file)), (e) => e instanceof CraftFileError && e.code === code && reason.test(e.message));

test('31.7: a craft file says which parts are solid, and refuses what cannot be', () => {
  assert.equal(saveCraft(parseCraft(PLANE)), PLANE.replaceAll('\r\n', '\n'));
  const raw = JSON.parse(PLANE);
  assert.equal(raw.version, 6);
  refused({ ...raw, version: 5 }, 'unknown-field', /solid/);
  refused({ ...raw, parts: raw.parts.map((p: object) => ({ ...p, solid: true })) }, 'bad-value', /wing, which cannot be solid/);
  refused({ ...raw, parts: raw.parts.map((p: { solid?: true }) => (p.solid ? { ...p, solid: false } : p)) }, 'bad-value', /true or left out/);
  const { craft } = loadCraft(PLANE);
  assert.equal(craft.skins!.length, 4);
  const plain = loadCraft(readFileSync(new URL('./fixtures/plane.craft.json', import.meta.url), 'utf8')).craft;
  const bare = (nodes: typeof craft.nodes) => nodes.map((n) => ({ ...n, segment: 0 }));
  assert.deepEqual(bare(craft.nodes), bare(plain.nodes), 'solid moves no node and changes no mass');
  assert.equal(plain.skins, undefined);
});

test('31.7: the mixed plane flies the circuit, its core one body and its wings live', async () => {
  const core = await loadCore();
  const flight = preparePlaneFlight(PLANE, { trim: TRIM });
  const world = new World(core);
  const { recording, pilot, maxSubsteps } = recordCircuit(world, flight, CIRCUIT, 12000, 0.5);
  const end = planeState(world, flight);
  const miss = Math.hypot(end.centre[0], end.centre[2]);
  const snap = world.snapshot();
  const { nodeBody } = world.bodies();
  console.log(`  circuit: ${recording.steps} steps, heading ${pilot.heading.toFixed(1)} deg, ends ${miss.toFixed(1)} m from its start at ${end.height.toFixed(1)} m, substeps ${maxSubsteps}`);
  assert.equal(pilot.done, true, 'the pilot did not finish the circuit');
  assert.ok(Math.abs(pilot.heading - 360) < 10, `heading flown ${pilot.heading}`);
  assert.ok(miss < 60, `ends ${miss} m from its start`);
  assert.ok(Math.abs(end.height - START_HEIGHT) < 10, `ends at ${end.height} m`);
  assert.equal(snap.nodeFlags.filter((f) => f & NODE_FROZEN).length, 0);
  assert.equal(snap.beams.flags.filter((f) => f & (BEAM_YIELDED | BEAM_BROKEN)).length, 0);
  const segments = flight.craft.segments;
  const bodies = new Set(flight.craft.nodes.flatMap((n, i) => (segments[n.segment]!.neverLive ? [nodeBody[i]] : [])));
  assert.equal(bodies.size, 1, 'the solid parts are one body');
  assert.ok(flight.craft.nodes.every((n, i) => segments[n.segment]!.neverLive || nodeBody[i] === 0xffff_ffff), 'the wings are live');
  world.free();
  assert.equal(replayRecording(() => new World(core), recording).mismatch, null);
});

test('31.7: the plane hits a rock: a wing tears off, the fuselage keeps its shape and glances off', async () => {
  const world = new World(await loadCore());
  const flight = preparePlaneFlight(PLANE, { trim: TRIM, collide: true, selfCollide: true });
  const { craft } = flight;
  const nose = craft.nodes[flight.marks.nose]!;
  const setup = world.apply(flight.setup);
  assert.equal(setup.rejected, 0);
  // A rock 14 m ahead and to the right: its left edge is in the nose's way, the rest in the wing's.
  const R = 2;
  const at = [nose.x + 2, nose.y, nose.z + 14 + R] as const;
  const points = [[1, 0.2, 0], [-1, 0.1, 0.1], [0, 1, 0], [0.1, -1, 0], [0, 0, 1], [0.2, 0, -1], [-0.7, 0.4, -0.7], [0.8, -0.3, -0.6], [-0.6, -0.5, -0.7]].map(([x, y, z]) => [x! * R, y! * R, z! * R] as const);
  const rock = new CommandBatch();
  rock.addSolid([{ kind: 'hull', at, points }], { fixed: true });
  assert.equal(world.apply(rock).rejected, 0);
  const solid = craft.nodes.flatMap((n, i) => (craft.segments[n.segment]!.neverLive ? [i] : []));
  const spans = () => {
    const p = world.positions();
    const o = solid[0]!;
    return solid.map((i) => Math.hypot(p[3 * i]! - p[3 * o]!, p[3 * i + 1]! - p[3 * o + 1]!, p[3 * i + 2]! - p[3 * o + 2]!));
  };
  const before = spans();
  for (let s = 0; s < 240; s++) world.step();
  const b = world.bodies();
  const core = 3 * b.nodeBody[solid[0]!]!;
  const [aside, onward] = [b.vel[core]!, b.vel[core + 2]!];
  const { nodeVessel } = world.vessels();
  const own = new Set(solid.map((i) => nodeVessel[i]));
  const wing = (id: string): number[] => craft.tree.find((t) => t.id === id)!.nodeOf.filter((i) => !solid.includes(i));
  const torn = ['wingR', 'wingL'].filter((id) => wing(id).some((i) => !own.has(nodeVessel[i])));
  const bent = Math.max(...spans().map((d, k) => Math.abs(d - before[k]!)));
  console.log(`  rock: torn ${torn.join(', ')}; fuselage leaves at ${(-aside).toFixed(1)} m/s to the left and ${onward.toFixed(1)} m/s onward; its shape changed by ${bent.toExponential(1)} m`);
  assert.equal(own.size, 1, 'the fuselage stays one piece');
  assert.deepEqual(torn, ['wingR'], 'the wing on the rock\'s side comes off, the other stays');
  assert.ok(bent < 1e-9, `the fuselage bent by ${bent} m`);
  // Contacts have no restitution until 31.5, so it glances off rather than springing back.
  assert.ok(aside < -3 && onward < 60, `the rock did not turn the fuselage: ${aside}, ${onward} m/s`);
  assert.equal(world.snapshot().nodeFlags.filter((f) => f & NODE_FROZEN).length, 0);
  world.free();
});

test('31.7: a rigid, soft, rigid chain hangs and swings', async () => {
  const link = (id: string, solid: boolean) => ({ id, type: 'truss', ...(solid ? { solid: true } : {}), params: { section: 'square', length: 2, width: 0.5, bays: 2, material: 'aluminium', memberArea: 0.0004, mass: 60 } });
  const file = {
    root: 'top', place: { x: 0, y: 0, z: 0, yaw: 0 }, parts: [link('top', true), link('mid', false), link('low', true)],
    joins: [{ child: 'mid', childPort: 'top', parent: 'top', parentPort: 'bottom', clock: 0 }, { child: 'low', childPort: 'top', parent: 'mid', parentPort: 'bottom', clock: 0 }],
  } as unknown as CraftFile;
  const { craft } = loadCraft(saveCraft(file));
  const world = new World(await loadCore());
  const batch = new CommandBatch();
  // Structural damping brakes a piece tied to a fixed point as a whole, so a swing needs it off.
  compileCraft(batch, craft, { structDamp: 0 });
  // Hung from one fixed point over the middle of its top ring, and pushed sideways at 0.5 m/s.
  const hook = craft.nodes.length;
  const y = 3;
  batch.addNode(0, y, 0, 0, 0.05);
  const top = craft.nodes.flatMap((n, i) => (Math.abs(n.y - 2) < 1e-6 ? [i] : []));
  assert.equal(top.length, 4);
  for (const i of top) {
    const n = craft.nodes[i]!;
    batch.addBeam(i, hook, { rest: Math.hypot(n.x, y - n.y, n.z), compliance: 1e-7, damping: 200, yieldStrain: 1, breakStrain: 2 });
  }
  for (const [i, n] of craft.nodes.entries()) batch.addForce(i, n.mass * 0.5 * 60, 0, 0);
  const made = world.apply(batch);
  assert.equal(made.rejected, 0, `record ${made.results.indexOf(REJECTED)} of ${made.results.length}`);
  // The pendulum it would be if it were all rigid: ω² = g Σ m d / Σ m d².
  let first = 0;
  let second = 0;
  for (const n of craft.nodes) {
    first += n.mass * (y - n.y);
    second += n.mass * ((y - n.y) ** 2 + n.x ** 2);
  }
  const period = 2 * Math.PI * Math.sqrt(second / (9.81 * first));
  const tip = craft.nodes.findIndex((n) => Math.abs(n.y + 4) < 1e-6);
  const x0 = craft.nodes[tip]!.x;
  const crossings: number[] = [];
  let last = 0;
  let widest = 0;
  for (let s = 1; s <= 1200; s++) {
    world.step();
    const x = world.positions()[3 * tip]! - x0;
    if (last < 0 && x >= 0) crossings.push(s - x / (x - last));
    last = x;
    widest = Math.max(widest, Math.abs(x));
  }
  const measured = (crossings.at(-1)! - crossings[0]!) / (crossings.length - 1) / 60;
  const b = world.bodies();
  const live = craft.nodes.filter((_, i) => b.nodeBody[i] === 0xffff_ffff).length;
  console.log(`  chain: swings ${widest.toFixed(2)} m each way with a period of ${measured.toFixed(3)} s; as one rigid piece ${period.toFixed(3)} s; ${live} live nodes`);
  assert.ok(Math.abs(measured / period - 1) < 0.03, `period ${measured} s, not ${period} s`);
  assert.ok(widest > 0.3, 'it hardly swung');
  assert.equal(live, 4, 'only the middle ring of the soft link is live: the solid links are rigid from end to end');
  assert.equal(world.snapshot().beams.flags.filter((f) => f & (BEAM_YIELDED | BEAM_BROKEN)).length, 0);
  assert.equal(world.vessels().ids, 1);
  // Jerked hard enough, the soft link gives way and the solid one leaves in one piece.
  const low = craft.tree.find((t) => t.id === 'low')!.nodeOf;
  const jerk = new CommandBatch();
  for (const i of low) jerk.addForce(i, 0, -craft.nodes[i]!.mass * 400 * 60, 0);
  assert.equal(world.apply(jerk).rejected, 0);
  for (let s = 0; s < 60; s++) world.step();
  const { nodeVessel } = world.vessels();
  assert.equal(new Set(low.map((i) => nodeVessel[i])).size, 1, 'the solid link stays whole');
  assert.notEqual(nodeVessel[low[0]!], nodeVessel[0], 'and comes off');
  assert.equal(new Set(low.map((i) => world.bodies().nodeBody[i])).size, 1);
  world.free();
});

test('31.7: a solid tank dropped on a slab comes to rest on its skin and parks', async () => {
  const { craft } = loadCraft(saveCraft({
    root: 'tank', place: { x: 0, y: 1, z: 0, yaw: 0, pitch: 1 }, joins: [],
    parts: [{ id: 'tank', type: 'tank', solid: true, params: { radius: 0.5, length: 2, ringNodes: 8, rings: 3, material: 'aluminium', wallArea: 0.0004, mass: 200, turn: 3 } }],
  }));
  const world = new World(await loadCore());
  const batch = new CommandBatch();
  compileCraft(batch, craft, { collide: true });
  batch.addSolid([{ kind: 'box', half: [5, 0.5, 5], at: [0, -0.5, 1] }], { fixed: true });
  batch.setSleeping('park');
  assert.equal(world.apply(batch).rejected, 0);
  for (let s = 0; s < 600; s++) world.step();
  const rest = world.positions().slice();
  let low = Infinity;
  for (let i = 1; i < 3 * craft.nodes.length; i += 3) low = Math.min(low, rest[i]!);
  assert.ok(Math.abs(low) < 2e-3, `its lowest corners are ${low} m off the slab`);
  assert.ok(world.snapshot().nodeFlags.every((f) => f & NODE_PARKED), 'it parks');
  for (let s = 0; s < 60; s++) world.step();
  assert.deepEqual(world.positions(), rest);
  world.free();
});
