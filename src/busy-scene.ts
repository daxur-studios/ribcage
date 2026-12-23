/**
 * Purpose: one repeatable scene that puts the engine's features together (Plan 038, phase 38.1): a
 * field covered in small breakable blocks on rock and sand, a plane steered overhead, a raft on a
 * pond, two rovers meeting head-on, a hopper falling on the field, a rover ploughing into it, a blast
 * that digs a crater, and a new block dropped in at the end.
 * Value: every feature was timed alone; a frame has to hold them all. The frame budget is set on
 * this scene, and a later feature that takes it over budget does not land.
 *
 * The same commands every run, so it replays to one hash. Any feature can be left out: the
 * difference is what that feature costs.
 */
import { append, at, compiled, contactBytes, counts, flagsAll, joinBytes, type Span } from './collision-scenes.ts';
import { CommandBatch, COMMAND_BYTES, JOINT_ROTOR, type LooseRest } from './commands.ts';
import { onePartCraft } from './dock-scenes.ts';
import { ROVER_CAP, ROVER_PARAMS } from './ground-scenes.ts';
import { compileRover, rover } from './parts/rover.ts';
import { planeCommands, preparePlaneFlight, type ControlKey, type PlaneFlight } from './plane-flight.ts';
import { CRATER_PRESETS, SAND, setCraterRow } from './surface.ts';
import { compileTerrain, flatTerrain, smoothstep, type Terrain } from './terrain.ts';

export const BUSY_FEATURES = ['plane', 'raft', 'crash', 'blast'] as const;
export type BusyFeature = (typeof BUSY_FEATURES)[number];

/** One block of the field: a one-bay truss cube, 0.8 m and 150 kg, 8 nodes and 24 live beams. */
export const BUSY_BLOCK = { section: 'square', length: 0.8, width: 0.8, bays: 1, material: 'aluminium', memberArea: 0.0001, mass: 150 } as const;
export const BUSY_SPACING = 1.6;
export const BUSY_CRASH_STEP = 540;
export const BUSY_BLAST_STEP = 780;
/** The rovers' brakes go on. */
export const BUSY_BRAKE_STEP = 900;
/** One more block is dropped beside the field: building something must not wake the rest. */
export const BUSY_SPAWN_STEP = 1560;
export const BUSY_STEPS = 1800;
export const BUSY_BLAST_KG = 50;
/** The spans of steps the budget reads: `from` up to but not including `to`. */
export const BUSY_WINDOWS = [
  { name: 'calm', from: 300, to: BUSY_CRASH_STEP },
  { name: 'crash', from: BUSY_CRASH_STEP, to: BUSY_BLAST_STEP },
  { name: 'blast', from: BUSY_BLAST_STEP, to: 1020 },
  { name: 'settling', from: 1020, to: 1500 },
  { name: 'after', from: 1500, to: BUSY_STEPS },
] as const;

/** Each head-on rover's speed, m/s: both frames break (`HEAD_ON_SPEED`). */
const CRASH_SPEED = 25;
/** The third rover's launch into the field, m/s. */
const PLOUGH_SPEED = 8;
/** The hopper is thrown up at this, m/s, and lands on the field about as fast. */
const HOPPER_SPEED = 15;
/** The plane's stick moves this often, steps, by this much each way, radians. */
const STEER = { every: 15, by: 0.003 };
/** The pond: its still level, the x of its middle, its half width and depth, m. */
const POND = { level: -1.5, x: 52, half: 14, depth: 6 };

export interface BusyScene {
  terrain: Terrain;
  /** The commands before the first step. */
  setup: CommandBatch;
  /** Adds step `step`'s commands to `batch`. */
  script(step: number, batch: CommandBatch): void;
  /** Where each thing's nodes and beams are. */
  spans: { blocks: Span[]; plane?: Span; raft?: Span; headOn?: [Span, Span]; plough?: Span; deck?: Span; hopper?: Span };
  nodes: number;
  beams: number;
}

/** The craft files the scene flies: `test/fixtures/` holds all three. */
export interface BusyCrafts {
  plane: string;
  raft: string;
  hopper: string;
}

/** Flat ground reaching 12 m past the field, with the pond dug east of it. */
function groundOf(half: number): Terrain {
  const edge = Math.ceil(half) + 12;
  const t = flatTerrain(2 * (edge + 72) + 1, 4 * edge + 1, -edge, -edge, 0.5);
  for (let j = 0; j < t.nz; j++) {
    for (let i = 0; i < t.nx; i++) {
      const d = Math.max(Math.abs(t.x0 + i * t.cell - POND.x), Math.abs(t.z0 + j * t.cell));
      t.heights[i + j * t.nx] = -POND.depth * (1 - smoothstep((d - POND.half + 6) / 6));
    }
  }
  return t;
}

/** Each node's mass, kg, in the order the records add them. */
function massesOf(records: Uint8Array): number[] {
  const v = new DataView(records.buffer, records.byteOffset, records.byteLength);
  const m: number[] = [];
  for (let o = 0; o < records.byteLength; o += COMMAND_BYTES) {
    if (v.getUint32(o, true) !== 1) continue;
    const inv = v.getFloat64(o + 16 + 24, true);
    m.push(inv > 0 ? 1 / inv : 0);
  }
  return m;
}

/** How the scene's loose pieces rest (38.6): a quarter of a second of stillness, and a 40 mm nudge.
 * The rule guesses long: what it leaves asleep here would have slid 5 mm in the middle case, 12 at most. */
export const BUSY_LOOSE: LooseRest = { settleSteps: 15, nudge: 0.04 };

/** The scene with `count` blocks, without the features in `without`; `loose` is how pieces rest. */
export function busyScene(crafts: BusyCrafts, count = 900, without: readonly BusyFeature[] = [], loose: LooseRest = BUSY_LOOSE): BusyScene {
  const has = (f: BusyFeature): boolean => !without.includes(f);
  const side = Math.ceil(Math.sqrt(count));
  const half = Math.max(16, (side * BUSY_SPACING) / 2);
  const terrain = groundOf(half);
  const ground = new CommandBatch();
  compileTerrain(ground, terrain);
  // Sand under the deformable grid (32 m square) in the middle of the field, for the crater.
  ground.setSurface(1, SAND.kp, SAND.cp, SAND.friction, SAND.bearing, SAND.maxDepth);
  const cells = new Uint8Array((terrain.nx - 1) * (terrain.nz - 1));
  for (let j = 0; j < terrain.nz - 1; j++) {
    for (let i = 0; i < terrain.nx - 1; i++) {
      const x = terrain.x0 + (i + 0.5) * terrain.cell;
      const z = terrain.z0 + (j + 0.5) * terrain.cell;
      if (Math.abs(x) < 15.5 && Math.abs(z) < 15.5) cells[i + j * (terrain.nx - 1)] = 1;
    }
  }
  ground.allSurfaceCells(cells);
  ground.setDeformGrid(-16, -16);
  setCraterRow(ground, 1, CRATER_PRESETS.sand);
  if (has('raft')) {
    ground.setWater(POND.level);
    ground.addWave(1, 0, 20, 0.12, 1);
    ground.addWave(0.6, 0.8, 9, 0.05, 1);
  }
  ground.setSleeping('park', loose);

  const records: Uint8Array[] = [];
  const n = counts();
  const spans: BusyScene['spans'] = { blocks: [] };
  // The plane goes first: `append` renumbers a later craft's structure, not its wings and tanks.
  let flight: PlaneFlight | undefined;
  const stick: ControlKey[] = [];
  if (has('plane')) {
    flight = preparePlaneFlight(crafts.plane, { sleeping: false, collide: true });
    spans.plane = append(records, flight.setup.bytes, n, 'plane');
    for (let s = STEER.every; s < BUSY_STEPS; s += STEER.every) stick.push({ step: s, aileron: s % (2 * STEER.every) === 0 ? STEER.by : -STEER.by });
  }
  records.push(ground.bytes.slice(), contactBytes(0.5, 2));
  if (has('raft')) spans.raft = append(records, compiled(crafts.raft), n, 'raft', [POND.x, POND.level, 0]);

  const wheels = new Map<Span, { joint0: number; sides: number[] }>();
  const addRover = (name: string, x: number, z: number): Span => {
    const r = rover({ ...ROVER_PARAMS, x, z });
    const b = new CommandBatch();
    compileRover(b, r);
    const joint0 = n.joints;
    const span = append(records, b.bytes, n, name);
    records.push(flagsAll(n, span));
    wheels.set(span, { joint0, sides: r.wheels.map((w) => w.side) });
    return span;
  };
  const block = onePartCraft('truss', BUSY_BLOCK);
  if (has('crash')) {
    spans.headOn = [addRover('head-on a', -5, half + 5), addRover('head-on b', 5, half + 5)];
    spans.plough = addRover('plough', -half - 4, 0);
    // A block riding on the ploughing rover: does it park with the rover, and again afterwards?
    spans.deck = append(records, compiled(at(block, -half - 4, 1, 0)), n, 'deck');
    spans.hopper = append(records, compiled(at(crafts.hopper, half - 8, 0.02, -half - 6)), n, 'hopper');
  }
  for (let k = 0; k < count; k++) {
    const i = Math.floor(k / side);
    const j = k % side;
    const x = BUSY_SPACING * (i + 0.5 - side / 2);
    const z = BUSY_SPACING * (j + 0.5 - side / 2);
    spans.blocks.push(append(records, compiled(at(block, x, 0.002, z, (i * 7 + j * 13) % 360)), n, `block${k}`));
  }

  const built = { nodes: n.nodes, beams: n.beams };
  const late: Uint8Array[] = [];
  append(late, compiled(at(block, 0, 1, -half - 5)), n, 'late');
  const setup = CommandBatch.fromBytes(joinBytes(records));
  const mass = massesOf(setup.bytes);
  const launch = (batch: CommandBatch, s: Span, vx: number, vy: number, vz: number): void => {
    for (let k = s.node0; k < s.node0 + s.nodes; k++) batch.addForce(k, mass[k]! * vx * 60, mass[k]! * vy * 60, mass[k]! * vz * 60);
  };
  const drive = (batch: CommandBatch, s: Span, speed: number, cap: number): void => {
    const w = wheels.get(s)!;
    const turn = speed / ROVER_PARAMS.wheel.radius;
    w.sides.forEach((out, k) => batch.setJointTarget(w.joint0 + k, JOINT_ROTOR, out > 0 ? -turn : turn, 0, cap));
  };
  const { headOn, plough, deck, hopper } = spans;
  return {
    terrain,
    setup,
    spans,
    ...built,
    script(step, batch) {
      if (flight) planeCommands(batch, flight, stick, step);
      if (step === BUSY_SPAWN_STEP) batch.append(joinBytes(late));
      if (step === BUSY_CRASH_STEP && headOn && plough && deck && hopper) {
        launch(batch, headOn[0], CRASH_SPEED, 0, 0);
        launch(batch, headOn[1], -CRASH_SPEED, 0, 0);
        drive(batch, headOn[0], CRASH_SPEED, ROVER_CAP);
        drive(batch, headOn[1], -CRASH_SPEED, ROVER_CAP);
        launch(batch, plough, PLOUGH_SPEED, 0, 0);
        launch(batch, deck, PLOUGH_SPEED, 0, 0);
        drive(batch, plough, PLOUGH_SPEED, ROVER_CAP * 4);
        launch(batch, hopper, 0, HOPPER_SPEED, 6);
      }
      if (step === BUSY_BLAST_STEP && has('blast')) batch.blast(0, 0.3, 0, BUSY_BLAST_KG, 60);
      if (step === BUSY_BRAKE_STEP && headOn && plough) for (const s of [...headOn, plough]) drive(batch, s, 0, ROVER_CAP * 4);
    },
  };
}
