/**
 * Purpose: the Rubble page's world (Plan 038, phase 38.5): a field covered in loose blocks and rocks,
 * a rover to drive through it, two more waiting to meet head-on, and a sand bed for craters.
 * Value: every piece is a live, breakable node-beam body that sleeps until touched, or its rocks are
 * rigid solids of the same shape, weight and place, so the page shows what a covered world costs, what
 * a cheaper rock saves and what each wreckage policy does. The page and its test build
 * the same world from here; the same drive replays to one hash.
 */
import { append, at, compiled, contactBytes, counts, flagsAll, joinBytes, type Counts, type Span } from './collision-scenes.ts';
import { CommandBatch, COMMAND_BYTES, JOINT_ROTOR, type LooseRest } from './commands.ts';
import { onePartCraft } from './dock-scenes.ts';
import { ROVER_PARAMS } from './ground-scenes.ts';
import { compileRover, rover, type RoverParams } from './parts/rover.ts';
import { CRATER_PRESETS, SAND, setCraterRow } from './surface.ts';
import { compileTerrain, flatTerrain, smoothstep, type Terrain } from './terrain.ts';

export const RUBBLE_PIECES = 900;
/** Metres between the pieces' places. */
export const RUBBLE_SPACING = 2;
/** The crash rovers' speed each, m/s. */
export const RUBBLE_CRASH_SPEED = 25;
export const RUBBLE_BLAST_KG = 50;
/** How far a blast is felt, m. */
export const RUBBLE_BLAST_REACH = 25;
/** The deform grid's half side, m: craters and ruts are dug inside it. */
export const RUBBLE_SAND = 16;

/** The player's rover: heavier and stronger than the test rover, to push through the field. */
export const RUBBLE_ROVER: RoverParams = {
  ...ROVER_PARAMS,
  length: 3,
  width: 1.8,
  height: 0.8,
  axleHeight: 0.76,
  chassisMass: 1800,
  wheel: { ...ROVER_PARAMS.wheel, radius: 0.7, memberArea: 6e-4, mass: 120 },
};
/** Its torque cap a wheel, N·m, and its top speed, m/s. */
const ROVER_TORQUE = 3500;
export const RUBBLE_TOP_SPEED = 9;

/** A rover in the scene and how to drive it. */
export interface RubbleRover {
  span: Span;
  joint0: number;
  sides: number[];
  radius: number;
}

/** A rock made as one rigid solid. */
export interface SolidRock {
  /** Its body's slot, and its segment. */
  body: number;
  /** Its eight corners where it is placed. */
  corners: [number, number, number][];
}

export interface RubbleScene {
  terrain: Terrain;
  setup: CommandBatch;
  /** The loose pieces; `rock` says which are rocks. Each has eight nodes, two rings of four, but for a solid rock, which has none. */
  pieces: (Span & { rock: boolean; solid?: SolidRock })[];
  player: RubbleRover;
  crash: [RubbleRover, RubbleRover];
  nodes: number;
  beams: number;
  /** Wheels turn at `speed` m/s forwards, the sides apart by `turn` (-1 to 1, positive to the left). */
  drive(batch: CommandBatch, forward: number, turn: number): void;
  /** Sends the two waiting rovers at each other. */
  launch(batch: CommandBatch): void;
  /** Their motors off and brakes on. */
  brake(batch: CommandBatch): void;
}

/** A repeatable random number in 0 to 1 (xorshift, integers only). */
function dice(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/** Flat under the field, low hills round it. */
function groundOf(half: number): Terrain {
  const edge = Math.min(64, Math.ceil(half) + 38); // 64 m is the most a grid of half-metre cells reaches
  const t = flatTerrain(4 * edge + 1, 4 * edge + 1, -edge, -edge, 0.5);
  const roll = dice(77);
  const bumps = Array.from({ length: 26 }, (_, k) => {
    const far = half + 22 + roll() * 16;
    const [x, z] = k % 2 === 0 ? [(roll() * 2 - 1) * edge, roll() < 0.5 ? far : -far] : [roll() < 0.5 ? far : -far, (roll() * 2 - 1) * edge];
    return { x: x!, z: z!, r: 9 + roll() * 9, h: 1.5 + roll() * 3 };
  });
  for (let j = 0; j < t.nz; j++) {
    for (let i = 0; i < t.nx; i++) {
      const x = t.x0 + i * t.cell;
      const z = t.z0 + j * t.cell;
      let y = 0;
      for (const b of bumps) y += b.h * smoothstep(1 - Math.sqrt((x - b.x) * (x - b.x) + (z - b.z) * (z - b.z)) / b.r);
      const out = Math.max(Math.abs(x), Math.abs(z)) - half - 10;
      t.heights[i + j * t.nx] = y * smoothstep(out / 6);
    }
  }
  return t;
}

/** A block's records turned into a rock: every corner pushed about, every beam as long as it is now. */
function rockOf(block: Uint8Array, size: number, roll: () => number): Uint8Array {
  const out = block.slice();
  const v = new DataView(out.buffer);
  const at3: [number, number, number][] = [];
  for (let o = 0; o < out.byteLength; o += COMMAND_BYTES) {
    const kind = v.getUint32(o, true);
    if (kind === 1) {
      const p: [number, number, number] = [0, 0, 0];
      for (let a = 0; a < 3; a++) {
        // The bottom stays flat, so a rock rests as it is placed; the top comes down by up to 0.42.
        const by = a === 1 ? (at3.length < 4 ? 0 : -0.42 * roll()) : 0.6 * (roll() - 0.5);
        p[a] = v.getFloat64(o + 16 + 8 * a, true) + by * size;
        v.setFloat64(o + 16 + 8 * a, p[a]!, true);
      }
      at3.push(p);
    } else if (kind === 2) {
      const p = at3[v.getUint32(o + 4, true)]!;
      const q = at3[v.getUint32(o + 8, true)]!;
      const d = [p[0] - q[0], p[1] - q[1], p[2] - q[2]] as const;
      v.setFloat64(o + 16, Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]), true);
    }
  }
  return out;
}

/** A rock's records as one solid: the hull of its corners, resting where its round corners did. */
function solidOf(rock: Uint8Array, n: Counts): { record: Uint8Array; solid: SolidRock } {
  const v = new DataView(rock.buffer, rock.byteOffset, rock.byteLength);
  const corners: SolidRock['corners'] = [];
  for (let o = 0; o < rock.byteLength; o += COMMAND_BYTES) {
    if (v.getUint32(o, true) !== 1) continue;
    const [x, y, z, , r] = [0, 1, 2, 3, 4].map((i) => v.getFloat64(o + 16 + 8 * i, true)) as [number, number, number, number, number];
    corners.push([x, y - r, z]);
  }
  const at = corners[0]!;
  const b = new CommandBatch();
  b.addSolid([{ kind: 'hull', at, mass: massesOf(rock).reduce((a, m) => a + m, 0), points: corners.map((c) => [c[0] - at[0], c[1] - at[1], c[2] - at[2]] as const) }]);
  return { record: b.bytes.slice(), solid: { body: n.segments++, corners } };
}

/** Each node's mass, kg, in the order the records add them. */
function massesOf(records: Uint8Array): number[] {
  const v = new DataView(records.buffer, records.byteOffset, records.byteLength);
  const m: number[] = [];
  for (let o = 0; o < records.byteLength; o += COMMAND_BYTES) {
    if (v.getUint32(o, true) !== 1) continue;
    const inv = v.getFloat64(o + 40, true);
    m.push(inv > 0 ? 1 / inv : 0);
  }
  return m;
}

function addRover(records: Uint8Array[], n: Counts, name: string, p: RoverParams, x: number, z: number): RubbleRover {
  const r = rover({ ...p, x, z });
  const b = new CommandBatch();
  compileRover(b, r);
  const joint0 = n.joints;
  const span = append(records, b.bytes, n, name);
  records.push(flagsAll(n, span));
  return { span, joint0, sides: r.wheels.map((w) => w.side), radius: r.rollingRadius };
}

/** The crates in the crash rovers' way: four deep, six wide, this size in metres. */
export const RUBBLE_CRATES = 24;
const CRATE = 0.7;

/** A crate: 200 kg a cubic metre, its members thin enough to smash. */
function crate(size: number): string {
  return onePartCraft('truss', { section: 'square', length: size, width: size, bays: 1, material: 'aluminium', memberArea: 0.000025 * size, mass: Math.max(8, 200 * size * size * size) });
}

/** How the field's loose pieces rest (38.6), as in the busy scene, and that they stay whole until hurt (38.10). */
export const RUBBLE_LOOSE: LooseRest = { settleSteps: 15, nudge: 0.04, whole: true };

/** What the field's rocks are: node-beam bodies that can break, or rigid solids that cannot. */
export type RubbleRocks = 'breakable' | 'solid';

export function rubbleScene(count = RUBBLE_PIECES, loose: LooseRest = RUBBLE_LOOSE, rocks: RubbleRocks = 'breakable'): RubbleScene {
  const side = Math.ceil(Math.sqrt(count));
  const half = Math.max(RUBBLE_SAND, (side * RUBBLE_SPACING) / 2);
  const terrain = groundOf(half);
  const ground = new CommandBatch();
  compileTerrain(ground, terrain);
  ground.setSurface(1, SAND.kp, SAND.cp, SAND.friction, SAND.bearing, SAND.maxDepth);
  const cells = new Uint8Array((terrain.nx - 1) * (terrain.nz - 1));
  for (let j = 0; j < terrain.nz - 1; j++) {
    for (let i = 0; i < terrain.nx - 1; i++) {
      const x = Math.abs(terrain.x0 + (i + 0.5) * terrain.cell);
      const z = Math.abs(terrain.z0 + (j + 0.5) * terrain.cell);
      if (x < RUBBLE_SAND - 0.5 && z < RUBBLE_SAND - 0.5) cells[i + j * (terrain.nx - 1)] = 1;
    }
  }
  ground.allSurfaceCells(cells);
  ground.setDeformGrid(-RUBBLE_SAND, -RUBBLE_SAND);
  setCraterRow(ground, 1, CRATER_PRESETS.sand);
  ground.setSleeping('park', loose);

  const n = counts();
  const records: Uint8Array[] = [];
  // The player's rover is first and starts west of the field, looking east (+x).
  const player = addRover(records, n, 'player', RUBBLE_ROVER, -half - 6, 0);
  records.unshift(ground.bytes.slice(), contactBytes(0.5, 2));
  const lane = half + 5;
  const crash: RubbleScene['crash'] = [
    addRover(records, n, 'crash a', ROVER_PARAMS, -7, lane),
    addRover(records, n, 'crash b', ROVER_PARAMS, 7, lane),
  ];

  const roll = dice(38);
  const pieces: RubbleScene['pieces'] = [];
  // Crates packed where the two rovers meet. One layer: a crate has no solid faces to stack on.
  for (let k = 0; k < RUBBLE_CRATES; k++) {
    const [i, j] = [k % 4, Math.floor(k / 4)];
    pieces.push({ ...append(records, compiled(at(crate(CRATE), (i - 1.5) * CRATE * 1.8, 0.002, lane + (j - 2.5) * CRATE * 1.8)), n, `crate${k}`), rock: false });
  }
  for (let k = 0; k < count; k++) {
    const rock = roll() < 0.7;
    // Mostly small: one piece in eight is big.
    const size = roll() < 0.125 ? 0.7 + 0.25 * roll() : 0.35 + 0.3 * roll();
    const x = RUBBLE_SPACING * (Math.floor(k / side) + 0.5 - side / 2) + (roll() - 0.5) * 0.4;
    const z = RUBBLE_SPACING * ((k % side) + 0.5 - side / 2) + (roll() - 0.5) * 0.4;
    const mass = Math.max(12, 600 * size * size * size);
    const craft = rock ? onePartCraft('truss', { section: 'square', length: size, width: size, bays: 1, material: 'aluminium', memberArea: 0.0001 * size, mass }) : crate(size);
    const block = compiled(at(craft, x, 0.002, z, Math.floor(roll() * 360)));
    const made = rock ? rockOf(block, size, roll) : block;
    if (rock && rocks === 'solid') {
      const { record, solid } = solidOf(made, n);
      records.push(record);
      pieces.push({ ...append(records, new Uint8Array(0), n, `piece${k}`), rock, solid });
    } else pieces.push({ ...append(records, made, n, `piece${k}`), rock });
  }

  const setup = CommandBatch.fromBytes(joinBytes(records));
  const mass = massesOf(setup.bytes);
  const wheels = (batch: CommandBatch, r: RubbleRover, left: number, right: number, cap: number): void => {
    // The wheels on +z are the right side of a rover facing +x.
    r.sides.forEach((s, k) => batch.setJointTarget(r.joint0 + k, JOINT_ROTOR, s > 0 ? -right / r.radius : left / r.radius, 0, cap));
  };
  return {
    terrain, setup, pieces, player, crash, nodes: n.nodes, beams: n.beams,
    drive(batch, forward, turn) {
      const v = forward * RUBBLE_TOP_SPEED;
      const t = turn * RUBBLE_TOP_SPEED * 0.55;
      wheels(batch, player, v - t, v + t, ROVER_TORQUE);
    },
    launch(batch) {
      crash.forEach((r, k) => {
        const v = k === 0 ? RUBBLE_CRASH_SPEED : -RUBBLE_CRASH_SPEED;
        for (let i = r.span.node0; i < r.span.node0 + r.span.nodes; i++) batch.addForce(i, mass[i]! * v * 60, 0, 0);
        wheels(batch, r, v, v, 150);
      });
    },
    brake(batch) {
      for (const r of crash) wheels(batch, r, 0, 0, 600);
    },
  };
}
