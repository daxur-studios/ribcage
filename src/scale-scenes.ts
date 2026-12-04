/**
 * Purpose: the scale scenes S1 to S8 of plan 015 (phase 15.0): the load of the game's workloads
 * grown from one craft to many, each as command bytes (a setup list and a per-step script), so one
 * recording per scene and point replays natively, in WebAssembly and in the browser.
 *   S1 bench columns (1 to 64 islands) | S2 hoppers, rovers and wreck pieces (B3's pattern)
 *   S3 wheel-unit rover fleet driving circles | S4 hoppers on compact legs, awake then asleep
 *   S5 catch towers each holding a booster | S6 arms with blocks and spinning rotor hubs
 *   S7 a contact pile of tanks and wreck cubes | S8 one connected chain of unit rovers (one island)
 * Value: the scaling sweep (15.1) measures real parts and craft files, not synthetic beams; a point
 * that does not build or is refused says why. No file access: callers pass the hopper's craft text.
 */

import { CommandBatch } from './commands.ts';
import { at, collideFrom, contactBytes, rockBytes } from './collision-scenes.ts';
import { ROVER_CAP, ROVER_PARAMS, ROVER_ROTOR } from './ground-scenes.ts';
import { dropHeight, placeCraft } from './landing.ts';
import { ARM, ARM_BLOCK, ARM_REACH, HOPPER_LOCK_BREAK, UNIT_ROVER, UNIT_SPEED, compactHopperText } from './mech-scenes.ts';
import { lockJoint, sendAction } from './parts/actions.ts';
import { armCraftFile } from './parts/arm.ts';
import { compileCraft, type Craft } from './parts/assemble.ts';
import { loadCraft, saveCraft, type CraftFile } from './parts/craft-file.ts';
import { roverCraftFile } from './parts/rover.ts';
import { unitRoverCraftFile } from './parts/unit.ts';
import { STOCK, FULL, boosterFile, towerFile, type CatchSpec } from './catch-scenes.ts';
import { TANK, onePartCraft } from './dock-scenes.ts';
import { Merger, type Bases } from './scale-merge.ts';

export type SceneId = 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8';

/** What a scene needs from files: the hopper craft file's text. */
export interface ScaleInputs {
  hopper: string;
}

/** One scene at one point: bytes to record, the timed window, and the counts the curves are drawn against. */
export interface ScaleScene {
  id: SceneId;
  /** The sweep's number: columns, craft, rovers, towers or pieces, per scene. */
  point: number;
  /** `awake`, `asleep` or `full` where a scene has variants; otherwise ''. */
  variant: string;
  setup: Uint8Array;
  script(step: number): Uint8Array | undefined;
  steps: number;
  /** The timed window is steps `from` up to (not including) `limit`. */
  from: number;
  limit: number;
  nodes: number;
  beams: number;
  craft: number;
  joints: number;
  wheels: number;
}

export interface SceneRow {
  id: SceneId;
  points: number[];
  variants: string[];
}

/** The sweep: every scene, its points and its variants (`''` for none). Awake and asleep are separate rows. */
export const SWEEP: readonly SceneRow[] = [
  { id: 'S1', points: [1, 2, 4, 8, 16, 32, 64], variants: [''] },
  { id: 'S2', points: [2, 4, 8, 16, 32, 64], variants: [''] },
  { id: 'S3', points: [4, 8, 16, 32, 64], variants: [''] },
  { id: 'S4', points: [4, 8, 16, 32, 64], variants: ['awake', 'asleep', 'asleep-std'] },
  { id: 'S5', points: [1, 2, 4, 8], variants: ['stock'] },
  { id: 'S5', points: [1], variants: ['full'] },
  { id: 'S6', points: [4, 8, 16, 32, 64], variants: [''] },
  { id: 'S7', points: [25, 50, 100, 200, 400], variants: [''] },
  { id: 'S8', points: [8, 16, 32, 64, 128, 160], variants: [''] },
];

/** Steps recorded per scene, and the earliest step timed (settling is skipped). */
const PLAN = { S1: [200, 40], S2: [240, 40], S3: [360, 120], S5: [600, 0], S6: [240, 60], S7: [240, 60], S8: [300, 100] } as const;

/** Commands per step, keyed by step; `script` is the lookup. */
class Script {
  readonly #by = new Map<number, CommandBatch>();
  at(step: number): CommandBatch {
    let b = this.#by.get(step);
    if (b === undefined) this.#by.set(step, (b = new CommandBatch()));
    return b;
  }
  lookup = (step: number): Uint8Array | undefined => {
    const b = this.#by.get(step);
    return b === undefined || b.bytes.length === 0 ? undefined : b.bytes.slice();
  };
}

/** Flat rock `n` points across, `cell` metres, centred on the origin (n at most 257). */
function ground(n: number, cell: number): Uint8Array {
  const b = new CommandBatch();
  const half = ((n - 1) * cell) / 2;
  b.setTerrain(n, n, -half, -half, cell, 0.8);
  return b.bytes.slice();
}

interface Piece {
  craft: Craft;
  at: Bases;
  nodes0: number;
  positions: number[][];
  invMass: number[];
}

/** The positions (x, y, z) of the add-node records in `bytes`, in order. */
function nodePositions(bytes: Uint8Array): number[][] {
  const out: number[][] = [];
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let o = 0; o < bytes.byteLength; o += 64) {
    if (v.getUint32(o, true) === 1) out.push([v.getFloat64(o + 16, true), v.getFloat64(o + 24, true), v.getFloat64(o + 32, true)]);
  }
  return out;
}

type Options = Parameters<typeof compileCraft>[2];

/** Compiles craft file `text` alone and merges it after what `m` holds. */
function piece(m: Merger, text: string, options: Options): Piece {
  const { craft } = loadCraft(text);
  const b = new CommandBatch();
  compileCraft(b, craft, options);
  const bytes = b.bytes.slice();
  const positions = nodePositions(bytes);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const invMass: number[] = [];
  for (let o = 0; o < bytes.byteLength; o += 64) if (dv.getUint32(o, true) === 1) invMass.push(dv.getFloat64(o + 40, true));
  const base = m.add(bytes);
  return { craft, at: base, nodes0: base.nodes, positions, invMass };
}

const FLIGHT: Options = { rigid: true, segments: true, aero: true };
const ROVER: Options = { rigid: true, structDamp: 0, breakGroups: false };
const UNIT: Options = { rigid: true, structDamp: 0, breakGroups: false, wheelContact: true };
const WRECK: Options = { rigid: true, hull: true, collide: true, selfCollide: true };

/** Grid position `k` of `n`, `pitch` apart, centred. */
function cell(k: number, n: number, pitch: number): [number, number, number] {
  const cols = Math.ceil(Math.sqrt(n));
  const [i, j] = [k % cols, Math.floor(k / cols)];
  return [(i - (cols - 1) / 2) * pitch, (j - (cols - 1) / 2) * pitch, cols];
}

/** A wreck cube (8 nodes, 16 beams, 1 kg a node) with its low corner at `o`, as B3's loose pieces. */
function cube(o: readonly [number, number, number]): Uint8Array {
  const b = new CommandBatch();
  const corner = (i: number): number[] => [o[0] + 0.4 * (i & 1), o[1] + 0.4 * ((i >> 1) & 1), o[2] + 0.4 * ((i >> 2) & 1)];
  for (let i = 0; i < 8; i++) {
    const q = corner(i);
    b.addNode(q[0]!, q[1]!, q[2]!, 1, 0.05);
  }
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7], [0, 7], [1, 6], [2, 5], [3, 4]] as const;
  for (const [a, c] of edges) {
    const [qa, qb] = [corner(a), corner(c)];
    b.addBeam(a, c, { rest: Math.hypot(qa[0]! - qb[0]!, qa[1]! - qb[1]!, qa[2]! - qb[2]!), compliance: 1e-8, damping: 0, yieldStrain: 1, breakStrain: 2 });
  }
  return b.bytes.slice();
}

function build(id: SceneId, point: number, variant: string, m: Merger, script: Script, steps: number, from: number, limit: number, extra: { craft: number; wheels: number }, sleeping: boolean, flags: 'all' | 'none' | { nodes: number; count: number }[]): ScaleScene {
  const tail = new CommandBatch();
  if (flags === 'all') {
    collideFrom(tail, 'nodes', 0, m.n.nodes);
    collideFrom(tail, 'beams', 0, m.n.beams);
  } else if (flags !== 'none') {
    for (const r of flags) collideFrom(tail, 'nodes', r.nodes, r.count);
  }
  if (sleeping) tail.setSleeping(true);
  m.raw(tail.bytes);
  return { id, point, variant, setup: m.bytes(), script: script.lookup, steps, from, limit, nodes: m.n.nodes, beams: m.n.beams, craft: extra.craft, joints: m.n.joints, wheels: extra.wheels };
}

// --- S1 -------------------------------------------------------------------------------------

/** The bench column scene (`core/src/bench.rs`) built from commands: `columns` islands of 30 rings of 12 nodes. */
function s1(columns: number): ScaleScene {
  const [rings, sides, ea, radius, spacing, gap] = [30, 12, 5e5, 2, 0.5, 6];
  const per = rings * sides;
  const b = new CommandBatch();
  const tops: number[] = [];
  for (let c = 0; c < columns; c++) {
    const cx = c * (2 * radius + gap);
    const pos: number[][] = [];
    for (let r = 0; r < rings; r++) {
      for (let k = 0; k < sides; k++) {
        const t = (2 * Math.PI * k) / sides;
        const p = [cx + radius * Math.cos(t), r * spacing, radius * Math.sin(t)];
        pos.push(p);
        b.addNode(p[0]!, p[1]!, p[2]!, r === 0 ? 0 : r + 1 === rings ? 1 / 8 : 1 / 2, 0.05);
        if (r + 1 === rings) tops.push(c * per + r * sides + k);
      }
    }
    const node = (r: number, k: number): number => c * per + r * sides + (k % sides);
    const beam = (x: number, y: number): void => {
      const [p, q] = [pos[x - c * per]!, pos[y - c * per]!];
      const rest = Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!);
      b.addBeam(x, y, { rest, compliance: rest / ea, damping: 50, yieldStrain: 0.01, breakStrain: 0.05 });
    };
    for (let r = 0; r < rings; r++) {
      for (let k = 0; k < sides; k++) {
        if (r > 0) beam(node(r, k), node(r, k + 1));
        if (r + 1 < rings) {
          beam(node(r, k), node(r + 1, k));
          beam(node(r, k), node(r + 1, k + 1));
          beam(node(r, k + 1), node(r + 1, k));
        }
      }
    }
  }
  const script = new Script();
  const [steps, from] = PLAN.S1;
  for (let s = 0; s < steps; s++) {
    const f = 10 * Math.sin((2 * Math.PI * (s % 120)) / 120);
    const sb = script.at(s);
    for (const n of tops) sb.addForce(n, f, 0, 0);
  }
  const setup = b.bytes.slice();
  return { id: 'S1', point: columns, variant: '', setup, script: script.lookup, steps, from, limit: steps, nodes: columns * per, beams: columns * (rings - 1) * sides * 4, craft: columns, joints: 0, wheels: 0 };
}

// --- S2 -------------------------------------------------------------------------------------

function s2(n: number, inputs: ScaleInputs): ScaleScene {
  const m = new Merger();
  m.raw(ground(257, 0.5));
  const script = new Script();
  const pitch = 8;
  for (let k = 0; k < n; k++) {
    const [x, z] = cell(k, n, pitch);
    if (k % 2 === 0) {
      piece(m, at(inputs.hopper, x, 1, z), FLIGHT);
    } else {
      const text = saveCraft(roverCraftFile({ ...ROVER_PARAMS, x, z }, ROVER_CAP));
      const p = piece(m, text, ROVER);
      const toward = k % 4 === 1 ? 1 : -1;
      sendAction(script.at(30), p.craft, 'throttle', ROVER_ROTOR * toward, p.at.joints);
    }
  }
  const cols = Math.ceil(Math.sqrt(n));
  const pairs = Math.ceil(1.25 * n);
  const first = m.n.nodes;
  for (let p = 0; p < pairs; p++) {
    const strip = p % cols;
    const idx = Math.floor(p / cols);
    const x = -(cols * pitch) / 2 + 1.5 * idx;
    const z = pitch * strip - (cols * pitch) / 2;
    for (let c = 0; c < 2; c++) m.add(cube([x, 0.6, z - 0.5 + (p % 2 === 0 ? 0 : 1) + c * 0.496]));
  }
  void first;
  const [steps, from] = PLAN.S2;
  return build('S2', n, '', m, script, steps, from, steps, { craft: n + 2 * pairs, wheels: 4 * Math.floor(n / 2) }, true, 'all');
}

// --- S3 -------------------------------------------------------------------------------------

function s3(n: number): ScaleScene {
  const m = new Merger();
  m.raw(ground(257, 1));
  const script = new Script();
  for (let k = 0; k < n; k++) {
    const [x, z] = cell(k, n, 20);
    const file = unitRoverCraftFile({ ...UNIT_ROVER, rover: { ...ROVER_PARAMS, x, z } });
    const p = piece(m, saveCraft(file), UNIT);
    sendAction(script.at(0), p.craft, 'steer', 0, p.at.joints);
    sendAction(script.at(100), p.craft, 'steer', 1, p.at.joints);
    sendAction(script.at(100), p.craft, 'throttle', UNIT_SPEED, p.at.joints);
  }
  const [steps, from] = PLAN.S3;
  return build('S3', n, '', m, script, steps, from, steps, { craft: n, wheels: 4 * n }, false, 'all');
}

// --- S4 -------------------------------------------------------------------------------------

function s4(n: number, variant: string, inputs: ScaleInputs): ScaleScene {
  const m = new Merger();
  m.raw(ground(257, 1));
  const script = new Script();
  const plain = variant === 'asleep-std';
  const text = plain ? inputs.hopper : compactHopperText(inputs.hopper);
  for (let k = 0; k < n; k++) {
    const [x, z] = cell(k, n, 10);
    const p = piece(m, at(text, x, dropHeight(3), z), FLIGHT);
    const struts = plain ? [] : p.craft.joints.filter((j) => j.kind !== 'slider').map((j) => p.craft.tree[j.child]!.id).filter((id) => id.endsWith('Strut'));
    for (const id of struts) lockJoint(script.at(0), p.craft, id, true, HOPPER_LOCK_BREAK, p.at.joints);
  }
  // Awake: sleeping off, timed through the landing and its settling. Asleep: sleeping on, timed once the craft rest.
  const asleep = variant.startsWith('asleep');
  const [steps, from, limit] = asleep ? [600, 450, 600] : [240, 20, 140];
  return build('S4', n, variant, m, script, steps, from, limit, { craft: n, wheels: 0 }, asleep, 'all');
}

// --- S5 -------------------------------------------------------------------------------------

function s5(n: number, spec: CatchSpec, variant: string): ScaleScene {
  const m = new Merger();
  m.raw(ground(257, 0.5));
  m.raw(contactBytes(0.5, 2));
  const script = new Script();
  const pitch = 14;
  const shift = (text: string, dx: number): string => {
    const f = JSON.parse(text) as { place: { x: number; y: number; z: number; yaw: number } };
    return placeCraft(text, { ...f.place, x: f.place.x + dx });
  };
  const hold = new CommandBatch();
  const release: { node: number; inv: number }[] = [];
  for (let k = 0; k < n; k++) {
    const dx = (k - (n - 1) / 2) * pitch;
    const tower = piece(m, shift(towerFile(spec), dx), WRECK);
    for (let i = 0; i < 4; i++) hold.setInvMass(tower.nodes0 + i, 0);
    const booster = piece(m, shift(boosterFile(spec), dx), WRECK);
    const count = m.n.nodes - booster.nodes0;
    const inv = booster.invMass;
    for (let i = 0; i < count; i++) {
      hold.setInvMass(booster.nodes0 + i, 0);
      release.push({ node: booster.nodes0 + i, inv: inv[i]! });
    }
    sendAction(script.at(spec.closeAt), tower.craft, 'close', 1, tower.at.joints);
    sendAction(script.at(spec.seatAt), tower.craft, 'seat', 1, tower.at.joints);
    for (const id of ['armL', 'armR']) lockJoint(script.at(spec.lockAt), tower.craft, id, true, spec.lockBreak, tower.at.joints);
  }
  m.raw(hold.bytes);
  const rel = script.at(spec.releaseAt);
  for (const r of release) rel.setInvMass(r.node, r.inv);
  const [steps, from] = PLAN.S5;
  return build('S5', n, variant, m, script, steps, from, steps, { craft: 2 * n, wheels: 0 }, false, 'none');
}

// --- S6 -------------------------------------------------------------------------------------

function s6(n: number): ScaleScene {
  const m = new Merger();
  m.raw(ground(257, 0.5));
  const script = new Script();
  const hold = ARM_REACH;
  for (let k = 0; k < n; k++) {
    const [x, z] = cell(k, n, 6);
    const base = armCraftFile(ARM, { x, y: 0.06, z }, ARM_BLOCK);
    if (k % 2 === 0) {
      const p = piece(m, saveCraft(base), ROVER);
      ARM.names!.forEach((name, i) => sendAction(script.at(20), p.craft, name, hold[i]!, p.at.joints));
    } else {
      const file: CraftFile = {
        ...base,
        parts: [...base.parts.filter((q) => q.id !== 'armBlock'), { id: 'hub', type: 'rotorhub', params: { radius: 0.3, width: 0.3, material: 'aluminium', memberArea: 1e-4, mass: 4 } }],
        joins: [...base.joins.filter((j) => j.child !== 'armBlock'), { child: 'hub', childPort: 'shaft', parent: 'armLink2', parentPort: 'tip', clock: 0, hinge: {} }],
        actions: [...(base.actions ?? []), { name: 'spin', targets: [{ joint: 'hub', mode: 'rotor', scale: 1, rate: 0, cap: 200 }] }],
      };
      const p = piece(m, saveCraft(file), ROVER);
      ARM.names!.forEach((name) => sendAction(script.at(0), p.craft, name, 0, p.at.joints));
      sendAction(script.at(20), p.craft, 'spin', 6, p.at.joints);
    }
  }
  const [steps, from] = PLAN.S6;
  return build('S6', n, '', m, script, steps, from, steps, { craft: n, wheels: 0 }, false, 'all');
}

// --- S7 -------------------------------------------------------------------------------------

function s7(n: number): ScaleScene {
  const m = new Merger();
  m.raw(ground(129, 1));
  const tank = onePartCraft('tank', TANK);
  const side = Math.ceil(Math.sqrt(n / 4));
  const flagged: { nodes: number; count: number }[] = [];
  let made = 0;
  for (let layer = 0; made < n; layer++) {
    for (let j = 0; j < side && made < n; j++) {
      for (let i = 0; i < side && made < n; i++) {
        const [x, z] = [(i - (side - 1) / 2) * 1.6, (j - (side - 1) / 2) * 1.6];
        const first = m.n.nodes;
        if ((i + j + layer) % 2 === 0) {
          const f = JSON.parse(tank) as { place: { x: number; y: number; z: number; yaw: number } };
          piece(m, placeCraft(tank, { x: f.place.x + x, y: 0.05 + 2 * layer, z: f.place.z + z, yaw: 0 }), WRECK);
        } else {
          m.add(cube([x - 0.2, 0.05 + 2 * layer, z - 0.2]));
          flagged.push({ nodes: first, count: m.n.nodes - first });
        }
        made++;
      }
    }
  }
  const [steps, from] = PLAN.S7;
  return build('S7', n, '', m, new Script(), steps, from, steps, { craft: n, wheels: 0 }, false, flagged);
}

// --- S8 -------------------------------------------------------------------------------------

function s8(rovers: number): ScaleScene {
  const m = new Merger();
  m.raw(ground(257, 2));
  const script = new Script();
  const pitch = 3.2;
  const made: Piece[] = [];
  for (let k = 0; k < rovers; k++) {
    const x = (k - (rovers - 1) / 2) * pitch;
    const p = piece(m, saveCraft(unitRoverCraftFile({ ...UNIT_ROVER, rover: { ...ROVER_PARAMS, x, z: 0 } })), UNIT);
    made.push(p);
    sendAction(script.at(0), p.craft, 'steer', 0, p.at.joints);
    sendAction(script.at(60), p.craft, 'cruise', UNIT_SPEED, p.at.joints);
  }
  // Join neighbouring chassis with stiff beams (+x side of one to the -x side of the next): one island.
  const link = new CommandBatch();
  const pairs: [number, number][] = [[0, 1], [3, 2], [4, 5], [7, 6], [4, 6], [7, 5]];
  for (let k = 0; k + 1 < rovers; k++) {
    for (const [a, b] of pairs) {
      const [pa, pb] = [made[k]!.positions[a]!, made[k + 1]!.positions[b]!];
      const rest = Math.hypot(pa[0]! - pb[0]!, pa[1]! - pb[1]!, pa[2]! - pb[2]!);
      if (!(rest > 0.5 && rest < 4)) throw new Error(`S8: a chain beam of ${rest} m between chassis ${k} and ${k + 1}`);
      link.addBeam(made[k]!.nodes0 + a, made[k + 1]!.nodes0 + b, { rest, compliance: 1e-8, damping: 0, yieldStrain: 1, breakStrain: 2 });
      m.n.beams++;
    }
  }
  m.raw(link.bytes);
  const [steps, from] = PLAN.S8;
  return build('S8', rovers, '', m, script, steps, from, steps, { craft: rovers, wheels: 4 * rovers }, false, 'all');
}

/** Builds scene `id` at `point` (and `variant`). Throws what a craft or the merge throws, with the reason. */
export function buildScale(id: SceneId, point: number, variant: string, inputs: ScaleInputs): ScaleScene {
  switch (id) {
    case 'S1':
      return s1(point);
    case 'S2':
      return s2(point, inputs);
    case 'S3':
      return s3(point);
    case 'S4':
      return s4(point, variant, inputs);
    case 'S5':
      return s5(point, variant === 'full' ? FULL : STOCK, variant);
    case 'S6':
      return s6(point);
    case 'S7':
      return s7(point);
    case 'S8':
      return s8(point);
  }
}
