/**
 * Purpose: Plan 028, phase 28.9. The Characters page's blast scene (`characterScene('blast')`): a
 * 300 kg charge buried 1 m under the middle tears at least one limb off the robot 3 m away and
 * throws the human 3 m the other way, who is hurt; the cat 3 m to the side is thrown by the same
 * blast and lands on its paws, unhurt. Each body's blast area is its real size: the walkers' floored
 * node footprints add up to about a person's front, the cat's own radii to a cat's side, and each is
 * thrown as fast as a crate of the same mass and area set at its centre of mass.
 * The scene is taped and replays to its own hash in WebAssembly; with `RC_TAPE_DIR` set the tape is
 * saved for `core/tests/planet_threads.rs`, which replays it on 1, 2 and 8 threads.
 * scripts/run-28-9-checks.sh runs both.
 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { BLAST_SCENE, characterScene } from '../src/character-scenes.ts';
import { CommandBatch, NO_SEGMENT, SEG_BLAST_OWN_RADIUS } from '../src/commands.ts';
import { Core, EVENT_CHARACTER_FELL, EVENT_EXPLOSION, EVENT_JOINT_HURT, EVENT_LIMB_LOST, type CoreEvent } from '../src/core.ts';
import { CAT_BLAST_AREA, type Cat } from '../src/parts/cat.ts';
import type { Walker } from '../src/parts/walker.ts';
import { encodeRecording, replayRecording } from '../src/recording.ts';
import { World } from '../src/world.ts';
import { Checkpoints } from './progress.ts';
import { taped } from './tape-world.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const DIR = process.env.RC_TAPE_DIR;
/** The blast law's footprint floor for an unflagged node (core/src/terrain.rs MIN_FOOTPRINT_RADIUS). */
const MIN_FOOTPRINT = 0.05;
/** The cat's paw radius (src/parts/cat.ts). */
const FOOT_R = 0.025;
/** Steps after the blast's command at which the speeds it gave are read: its front has passed by then. */
const READ_AFTER = 4;
const DT = 1 / 60;
/** The scene's end hash in WebAssembly, 2026-12-16. */
const PINNED = 'a6ee849db330e7e7';

/** Keeps each node's mass and radius as the scene adds it, so masses and blast areas can be summed. */
class NodeLog extends CommandBatch {
  mass: number[] = [];
  radius: number[] = [];
  override addNode(x: number, y: number, z: number, invMass: number, radius: number): number {
    this.mass.push(1 / invMass);
    this.radius.push(radius);
    return super.addNode(x, y, z, invMass, radius);
  }
}

interface Body {
  name: string;
  nodes: number[];
  joints: number[];
  mass: number;
  /** The sum over its nodes of π r², r floored at 5 cm unless `own`. */
  area: number;
  /** Mass centre before the blast. */
  centre: [number, number, number];
}

/** Mass-weighted horizontal speed of `nodes` between two position snapshots one step apart. */
function horizontalSpeed(log: NodeLog, nodes: readonly number[], a: Float64Array, b: Float64Array): number {
  let m = 0, vx = 0, vz = 0;
  for (const n of nodes) {
    const k = log.mass[n]!;
    m += k;
    vx += (k * (b[3 * n]! - a[3 * n]!)) / DT;
    vz += (k * (b[3 * n + 2]! - a[3 * n + 2]!)) / DT;
  }
  return Math.hypot(vx, vz) / m;
}

/** The cat's torso up direction's vertical part (corners: bit 1 is y). */
function upOf(p: Float64Array, torso: readonly number[]): number {
  const a = [0, 0, 0];
  for (let k = 0; k < 8; k++) for (let d = 0; d < 3; d++) a[d]! += (k & 2 ? 1 : -1) * p[3 * torso[k]! + d]!;
  return a[1]! / Math.hypot(a[0]!, a[1]!, a[2]!);
}

/** A crate of `mass` whose eight nodes, flagged to their own radii, add up to `area`, centred at `at`; the same blast; its horizontal speed. */
function crateSpeed(mass: number, area: number, at: readonly number[]): number {
  const b = new CommandBatch();
  b.setTerrain(2, 2, -200, -200, 400, 0.8);
  b.addSegment(NO_SEGMENT, SEG_BLAST_OWN_RADIUS, 0.01, 1e-5);
  const r = Math.sqrt(area / (8 * Math.PI));
  for (let k = 0; k < 8; k++) {
    b.addNode(at[0]! + (k & 1 ? 0.2 : -0.2), at[1]! + (k & 2 ? 0.2 : -0.2), at[2]! + (k & 4 ? 0.2 : -0.2), 8 / mass, r);
    b.setNodeSegment(k, 0);
  }
  b.makeRigid(0);
  const w = new World(core);
  assert.equal(w.apply(b).rejected, 0, 'the crate builds');
  let before = w.positions();
  let speed = 0;
  for (let s = 0; s <= READ_AFTER; s++) {
    const c = new CommandBatch();
    if (s === 0) c.blast(0, -BLAST_SCENE.depth, 0, BLAST_SCENE.yieldKg, 30);
    assert.equal(w.apply(c).rejected, 0);
    before = w.positions();
    w.step();
  }
  const after = w.positions();
  let vx = 0, vz = 0;
  for (let k = 0; k < 8; k++) {
    vx += (after[3 * k]! - before[3 * k]!) / DT / 8;
    vz += (after[3 * k + 2]! - before[3 * k + 2]!) / DT / 8;
  }
  speed = Math.hypot(vx, vz);
  w.free();
  return speed;
}

test('a buried blast tears a limb off the robot and hurts the human; the cat lands on its paws, unhurt', () => {
  const cp = new Checkpoints(3, 'parts');
  if (DIR) mkdirSync(DIR, { recursive: true });
  const log = new NodeLog();
  const scene = characterScene('blast', log);
  const [human, robot] = scene.characters.slice(0, 2).map((c) => c.walker as Walker);
  const cat = scene.characters[2]!.walker as Cat;
  const walkerJoints = (w: Walker) => [...w.hips, ...w.knees, ...w.ankles, ...w.shoulders, ...w.elbows];
  let first = 0;
  const bodies: Body[] = [
    { name: 'human', w: human!, n: human!.nodeCount, joints: walkerJoints(human!), own: false },
    { name: 'robot', w: robot!, n: robot!.nodeCount, joints: walkerJoints(robot!), own: false },
    { name: 'cat', w: cat, n: cat.nodeCount, joints: [...cat.hips, ...cat.knees], own: true },
  ].map(({ name, n, joints, own }) => {
    const nodes = Array.from({ length: n }, (_, i) => first + i);
    first += n;
    const mass = nodes.reduce((s, i) => s + log.mass[i]!, 0);
    const area = nodes.reduce((s, i) => s + Math.PI * (own ? log.radius[i]! : Math.max(log.radius[i]!, MIN_FOOTPRINT)) ** 2, 0);
    return { name, nodes, joints, mass, area, centre: [0, 0, 0] as [number, number, number] };
  });
  assert.equal(first, log.mass.length, 'every node belongs to a character');

  const seen: (CoreEvent & { at: number })[] = [];
  const speed = new Map<string, number>();
  let peakHuman = 0;
  let catAir = false, catLowestBody = Infinity;
  let catTouch = null as { step: number; tilt: number; pawsFirst: boolean } | null;
  let finalUp = 0;
  const recs = taped(() => {
    const world = new World(core);
    assert.equal(world.apply(log).rejected, 0, 'the scene builds');
    const start = world.positions();
    for (const b of bodies) {
      for (let d = 0; d < 3; d++) b.centre[d] = b.nodes.reduce((s, i) => s + log.mass[i]! * start[3 * i + d]!, 0) / b.mass;
    }
    let events: CoreEvent[] = [];
    let prev = start;
    for (let step = 0; step < scene.steps; step++) {
      const c = new CommandBatch();
      scene.script(step, c, events);
      assert.equal(world.apply(c).rejected, 0, `step ${step}'s commands`);
      world.step();
      events = world.events().map((e) => ({ ...e }));
      for (const e of events) seen.push({ ...e, at: step });
      const p = world.positions();
      if (step === BLAST_SCENE.step + READ_AFTER) for (const b of bodies) speed.set(b.name, horizontalSpeed(log, b.nodes, prev, p));
      if (step > BLAST_SCENE.step) {
        peakHuman = Math.max(peakHuman, horizontalSpeed(log, bodies[0]!.nodes, prev, p));
        const paw = Math.min(...cat.feet.map((n) => p[3 * n + 1]!));
        const body = Math.min(...cat.torso.map((n) => p[3 * n + 1]!));
        catLowestBody = Math.min(catLowestBody, body);
        if (!catAir && paw > FOOT_R + 0.05) catAir = true;
        if (catAir && catTouch === null && (paw < FOOT_R + 0.01 || body < 0.03)) {
          catTouch = { step, tilt: (Math.acos(upOf(p, cat.torso)) * 180) / Math.PI, pawsFirst: paw - FOOT_R < body - 0.02 };
        }
      }
      prev = p;
    }
    finalUp = upOf(prev, cat.torso);
    return world;
  });
  cp.next('scene');

  const of = (kind: number, b: Body) => seen.filter((e) => e.kind === kind && b.joints.includes(e.index));
  const [h, r, c] = bodies as [Body, Body, Body];
  assert.equal(seen.filter((e) => e.kind === EVENT_EXPLOSION).length, 1, 'one blast');
  const lost = of(EVENT_LIMB_LOST, r);
  const hurt = of(EVENT_JOINT_HURT, h);
  console.log(`28.9 robot limbs lost ${lost.map((e) => `${e.index}@${e.at}`)}; human hurt ${hurt.map((e) => `${e.index}@${e.at}`)}; human peak ${peakHuman.toFixed(1)} m/s`);
  assert.ok(lost.length >= 1, 'the robot loses at least one limb');
  assert.ok(lost.every((e) => [...robot!.shoulders, ...robot!.elbows].includes(e.index)), 'what it loses is an arm');
  assert.ok(hurt.length >= 1, 'the human is hurt');
  assert.ok(peakHuman > 8, `the human is thrown, ${peakHuman.toFixed(1)} m/s`);
  assert.equal(of(EVENT_LIMB_LOST, h).length, 0, 'the human keeps its limbs');

  console.log(`28.9 cat touch ${JSON.stringify(catTouch)}, lowest body ${catLowestBody.toFixed(3)} m, final up ${finalUp.toFixed(4)}`);
  assert.ok(catAir, 'the cat is thrown off the ground');
  assert.ok(catTouch !== null && catTouch.pawsFirst, 'the cat comes down paws first');
  assert.ok(catTouch!.tilt < 30, `the cat is near upright when it touches, ${catTouch!.tilt.toFixed(1)}°`);
  assert.equal(seen.filter((e) => e.kind === EVENT_CHARACTER_FELL && e.index === cat.character).length, 0, 'the cat never falls');
  assert.equal(of(EVENT_JOINT_HURT, c).length + of(EVENT_LIMB_LOST, c).length, 0, 'the cat is unhurt');
  assert.ok(finalUp > Math.cos((10 * Math.PI) / 180), 'the cat ends upright');

  const rec = recs[0]!;
  assert.equal(recs.length, 1, 'one world');
  const replay = replayRecording(() => new World(core), rec);
  const hex = rec.finalHash.toString(16).padStart(16, '0');
  console.log(`28.9 tape character-blast: ${rec.steps} steps, hash ${hex}, replay ${replay.ok && replay.hash === rec.finalHash ? 'ok' : 'DIFFERS'}`);
  assert.ok(replay.ok, 'the replay keeps to the recording');
  assert.equal(replay.hash, rec.finalHash, "the replay's hash");
  assert.equal(hex, PINNED, 'the pinned hash (1, 2 and 8 threads give it too: core/tests/planet_threads.rs)');
  if (DIR) writeFileSync(join(DIR, 'character-blast.rcrd'), encodeRecording(rec));
  cp.next('replay');

  // Body size: a person's front is about 0.7 m², a cat's side about 0.05 m².
  assert.ok(h.area > 0.5 && h.area < 0.9 && r.area > 0.5 && r.area < 0.9, `walker areas ${h.area.toFixed(2)}, ${r.area.toFixed(2)} m²`);
  assert.ok(Math.abs(c.area - CAT_BLAST_AREA) < 1e-9 && c.area > 0.03 && c.area < 0.07, `cat area ${c.area.toFixed(3)} m²`);
  for (const b of bodies) {
    const crate = crateSpeed(b.mass, b.area, b.centre);
    const got = speed.get(b.name)!;
    console.log(`28.9 ${b.name}: ${b.mass.toFixed(1)} kg, blast area ${b.area.toFixed(3)} m², thrown ${got.toFixed(2)} m/s, crate of the same mass and area ${crate.toFixed(2)} m/s`);
    assert.ok(Math.abs(got / crate - 1) < 0.25, `${b.name} is thrown as a crate of its mass and area is`);
  }
  cp.next('crates');
});
