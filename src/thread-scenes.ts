/**
 * Purpose: the scenes that prove islands solve the same on any number of workers (plan 008,
 * phases 8.1 to 8.11): the 16-hopper scene and the join-and-separate scene of
 * `core/tests/threads.rs`, built from the same bytes, a recording as a scene, and a B3-sized
 * scene for timing the copy protocol.
 * Value: the Node tests and the browser thread page (`web/threads.ts`) run the very same command
 * bytes, so a hash compared across them means the same scene. No file access here: callers pass
 * the fixture bytes in.
 */

import { CommandBatch, COMMAND_BYTES, SELF_FORCED, SELF_ON } from './commands.ts';
import type { CraftPairView } from './core.ts';
import { roverFixture } from './ground-scenes.ts';
import { decodeRecording } from './recording.ts';
import { SAND } from './surface.ts';

/** A scene as a script: command bytes before each step, and the hash it must end on. */
export interface ThreadScene {
  name: string;
  steps: number;
  /** The state hash after the last step, the same natively on any thread count; null: not pinned. */
  hash: bigint | null;
  /** Command bytes to apply before step `s` (0-based), in order; empty for none. */
  before(s: number): Uint8Array[];
}

/** The 16-hopper scene's hash after 600 steps, natively on any thread count and in WebAssembly (moved in 15.13 by the soft-ground cap). */
export const HOPPERS_HASH = 0xd41584c1b2b2ab2fn;
export const HOPPER_STEPS = 600;

/** The join-and-separate scene's hash after 1,200 steps. */
export const JOIN_HASH = 0xe3422d0a1215b7aen;
export const JOIN_STEPS = 1200;
export const JOIN_SETTLE = 120;
export const JOIN_BACK = 360;
const JOIN_AT: [number, number][] = [[-2.5, 3], [2.5, 3], [-2.7, -3], [2.7, -3]];
const ROVER_DRIVE = 4;

/** The craft pair read folded over every step of `collide-hopper.rcrd` (phase 8.12a), natively
 * (`HOPPER_PAIRS_DIGEST` in `core/tests/collide_scenes.rs`) and in WebAssembly. */
export const HOPPER_PAIRS_DIGEST = 0x96050b7aa79a52e0n; // moved in 16.3 with the re-recorded hopper (activation and the socket rule)

/**
 * FNV-1a (64 bits) over craft pair reads, one `add` per step: the pair count as a little-endian u64,
 * then each pair's ten numbers (kind, a, b, gap, `pa`, `pb`) as little-endian f64 bytes, the row
 * the core writes. Kept in two 32-bit halves so a few hundred thousand pairs fold in milliseconds.
 */
export class PairDigest {
  #hi = 0xcbf29ce4;
  #lo = 0x84222325;
  readonly #row = new Float64Array(10);
  readonly #bytes = new Uint8Array(this.#row.buffer);

  #byte(b: number): void {
    // x ^= b; x *= 2^40 + 0x1b3 (mod 2^64).
    const lo = (this.#lo ^ b) >>> 0;
    const t = lo * 0x1b3;
    const carry = Math.floor(t / 0x1_0000_0000);
    this.#hi = (this.#hi * 0x1b3 + carry + ((lo << 8) >>> 0)) % 0x1_0000_0000;
    this.#lo = t % 0x1_0000_0000;
  }

  add(v: CraftPairView): void {
    const n = v.kind.length;
    for (let k = 0; k < 8; k++) this.#byte(k < 4 ? (n >>> (8 * k)) & 0xff : 0);
    const r = this.#row;
    for (let i = 0; i < n; i++) {
      r[0] = v.kind[i]!;
      r[1] = v.a[i]!;
      r[2] = v.b[i]!;
      r[3] = v.gap[i]!;
      for (let k = 0; k < 3; k++) {
        r[4 + k] = v.pa[3 * i + k]!;
        r[7 + k] = v.pb[3 * i + k]!;
      }
      for (const b of this.#bytes) this.#byte(b);
    }
  }

  get value(): bigint {
    return (BigInt(this.#hi) << 32n) | BigInt(this.#lo);
  }
}

const NONE = 0xffffffff;
const SPOTS = [-12, -4, 4, 12];

const kindOf = (r: Uint8Array) => new DataView(r.buffer, r.byteOffset).getUint32(0, true);

/** One 64-byte record per command. */
function records(bytes: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let o = 0; o < bytes.byteLength; o += COMMAND_BYTES) out.push(bytes.slice(o, o + COMMAND_BYTES));
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of parts) {
    bytes.set(p, o);
    o += p.byteLength;
  }
  return bytes;
}

/** Where copy `k` of a craft goes: its offset and the index bases of its nodes, segments, aero
 * elements and joints. */
interface Shift {
  x: number;
  y: number;
  z: number;
  nodes: number;
  segments: number;
  elements: number;
  joints: number;
  /** Beam and break-group bases (kinds 37 and 38); 0 when left out. */
  beams?: number;
  groups?: number;
}

/** A craft record moved by `s`: positions offset, indices renumbered (the kinds the hopper and the
 * rover use; any other kind throws). */
function shifted(src: Uint8Array, s: Shift): Uint8Array {
  const r = src.slice();
  const v = new DataView(r.buffer);
  const [a, b] = [v.getUint32(4, true), v.getUint32(8, true)];
  const node = (i: number) => (i === NONE ? NONE : i + s.nodes);
  const seg = (i: number) => (i === NONE ? NONE : i + s.segments);
  const f = (i: number) => 16 + 8 * i;
  switch (kindOf(r)) {
    case 1:
      v.setFloat64(f(0), v.getFloat64(f(0), true) + s.x, true);
      // Only a real lift: adding 0 would turn a −0 into +0 and change the scene's bits.
      if (s.y !== 0) v.setFloat64(f(1), v.getFloat64(f(1), true) + s.y, true);
      v.setFloat64(f(2), v.getFloat64(f(2), true) + s.z, true);
      break;
    case 2:
    case 9:
      v.setUint32(4, node(a), true);
      v.setUint32(8, node(b), true);
      break;
    case 15:
      v.setUint32(4, node(a), true);
      v.setUint32(8, node(b), true);
      for (let i = 0; i < 4; i++) v.setFloat64(f(i), node(v.getFloat64(f(i), true)), true);
      break;
    case 11:
      v.setUint32(4, seg(a), true);
      break;
    case 12:
      v.setUint32(4, node(a), true);
      v.setUint32(8, seg(b), true);
      break;
    case 13:
      v.setUint32(4, seg(a), true);
      v.setUint32(8, seg(b), true);
      break;
    case 16:
      v.setUint32(4, a + s.joints, true);
      break;
    case 20:
      break;
    case 36:
    case 49:
      v.setUint32(4, node(a), true);
      break;
    case 37:
      break;
    case 38:
      v.setUint32(4, a + (s.groups ?? 0), true);
      for (let i = 0; i < b; i++) v.setFloat64(f(i), v.getFloat64(f(i), true) + (s.beams ?? 0), true);
      break;
    case 21:
      v.setUint32(4, a + s.elements, true);
      v.setUint32(8, node(b), true);
      break;
    case 22:
      v.setUint32(4, a + s.elements, true);
      v.setUint32(8, node(b), true);
      for (let i = 0; i < 3; i++) v.setFloat64(f(i), node(v.getFloat64(f(i), true)), true);
      break;
    default:
      throw new Error(`a craft has a command kind ${kindOf(r)} the thread scenes do not copy`);
  }
  return r;
}

/** The hopper craft from list 0 of the rigid hard landing: its records without ground, sleeping
 * and air, and the air record. */
function hopperCraft(rigidLanding: Uint8Array): { craft: Uint8Array[]; air: Uint8Array } {
  const all = records(decodeRecording(rigidLanding).lists[0]!);
  return {
    craft: all.filter((r) => ![7, 8, 17, 19].includes(kindOf(r))),
    air: all.find((r) => kindOf(r) === 19)!,
  };
}

const count = (rs: Uint8Array[], k: number) => rs.filter((r) => kindOf(r) === k).length;

/** Flat sand ground with a deform grid, 65 × 65 vertices, 0.5 m cells from −16 m. */
function sandGround(): Uint8Array {
  const ground = new CommandBatch();
  ground.setTerrain(65, 65, -16, -16, 0.5, 0.8);
  ground.setSurface(1, SAND.kp, SAND.cp, SAND.friction, SAND.bearing, SAND.maxDepth);
  ground.allSurfaceCells(new Array<number>(64 * 64).fill(1));
  ground.setDeformGrid(-16, -16);
  return ground.bytes.slice();
}

/** The 16-hopper scene: flat sand with a deform grid, 16 copies of the rigid hopper dropped from
 * 1 m to 4.75 m, air, sleeping. `rigidLanding` is `test/fixtures/hard-landing-rigid.rcrd`. */
export function hopperScene(rigidLanding: Uint8Array, tags: number[] | null = null): Uint8Array {
  const { craft, air } = hopperCraft(rigidLanding);
  const [nodes, segments, elements, beams, groups] = [count(craft, 1), count(craft, 11), count(craft, 20), count(craft, 2), count(craft, 37)];
  const parts: Uint8Array[] = [sandGround()];
  for (let k = 0; k < 16; k++) {
    const s = { x: SPOTS[k % 4]!, y: 1 + 0.25 * k, z: SPOTS[Math.floor(k / 4)]!, nodes: k * nodes, segments: k * segments, elements: k * elements, joints: 0, beams: k * beams, groups: k * groups };
    for (const r of craft) parts.push(shifted(r, s));
  }
  const tail = new CommandBatch();
  tail.setSleeping(true);
  if (tags) {
    if (tags.length !== nodes) throw new Error(`hoppers: ${tags.length} tags for ${nodes} nodes`);
    for (let k = 0; k < 16; k++) tagRuns(tail, k * nodes, tags);
    tail.setSelfCollide(SELF_ON);
  }
  parts.push(air, tail.bytes.slice());
  return concat(parts);
}

/** Copies of the milestone 7 rover at `at`, renumbered after `base`: setup records, and drive
 * records toward `+toward` and back. */
function rovers(at: [number, number][], toward: number[], base: Shift): { setup: Uint8Array[]; go: Uint8Array[]; back: Uint8Array[]; nodes: number; beams: number } {
  const all = records(roverFixture());
  const [nodes, segments, joints, rbeams, rgroups] = [count(all, 1), count(all, 11), count(all, 15), count(all, 2), count(all, 37)];
  const setup: Uint8Array[] = [];
  const go: Uint8Array[] = [];
  const back: Uint8Array[] = [];
  at.forEach(([x, z], k) => {
    const s = { x, y: 0, z, nodes: base.nodes + k * nodes, segments: base.segments + k * segments, elements: 0, joints: base.joints + k * joints, beams: (base.beams ?? 0) + k * rbeams, groups: (base.groups ?? 0) + k * rgroups };
    all.forEach((src, n) => {
      const r = shifted(src, s);
      if (n < all.length - ROVER_DRIVE) {
        setup.push(r);
      } else {
        const [g, h] = [r.slice(), r.slice()];
        const speed = new DataView(r.buffer).getFloat64(16, true);
        new DataView(g.buffer).setFloat64(16, speed * toward[k]!, true);
        new DataView(h.buffer).setFloat64(16, -speed * toward[k]!, true);
        go.push(g);
        back.push(h);
      }
    });
  });
  return { setup, go, back, nodes: at.length * nodes, beams: at.length * count(all, 2) };
}

/** The join-and-separate scene: four rovers on flat rock, every node and beam flagged for craft
 * contact, driven into each other in pairs from step 120 and backed apart from step 360. */
export function joinScene(): { setup: Uint8Array; go: Uint8Array; back: Uint8Array } {
  const ground = new CommandBatch();
  ground.setTerrain(65, 65, -16, -16, 0.5, 0.8);
  const r = rovers(JOIN_AT, [1, -1, 1, -1], { x: 0, y: 0, z: 0, nodes: 0, segments: 0, elements: 0, joints: 0 });
  const flags = new CommandBatch();
  flags.allCollide('nodes', new Array<boolean>(r.nodes).fill(true));
  flags.allCollide('beams', new Array<boolean>(r.beams).fill(true));
  return { setup: concat([ground.bytes.slice(), ...r.setup, flags.bytes.slice()]), go: concat(r.go), back: concat(r.back) };
}

export function hopperThreadScene(rigidLanding: Uint8Array): ThreadScene {
  const setup = hopperScene(rigidLanding);
  return { name: '16 hoppers', steps: HOPPER_STEPS, hash: HOPPERS_HASH, before: (s) => (s === 0 ? [setup] : []) };
}

/** The 16 hoppers of `hopperScene` with part tags and self-collision on (16.6): the break-up. */
export function hopperSelfThreadScene(rigidLanding: Uint8Array, tags: number[], steps = 300): ThreadScene {
  const setup = hopperScene(rigidLanding, tags);
  return { name: '16 hoppers self on', steps, hash: null, before: (s) => (s === 0 ? [setup] : []) };
}

export function joinThreadScene(): ThreadScene {
  const { setup, go, back } = joinScene();
  return {
    name: 'join and separate',
    steps: JOIN_STEPS,
    hash: JOIN_HASH,
    before: (s) => (s === 0 ? [setup] : s === JOIN_SETTLE ? [go] : s === JOIN_BACK ? [back] : []),
  };
}

/** A recording as a scene: list 0 and list 1 before step 0, list `s + 1` before step `s`. */
export function recordingThreadScene(name: string, bytes: Uint8Array): ThreadScene {
  const rec = decodeRecording(bytes);
  return {
    name,
    steps: rec.steps,
    hash: rec.finalHash,
    before: (s) => (s === 0 ? [rec.lists[0]!, rec.lists[1]!] : [rec.lists[s + 1]!]),
  };
}

/** Part tags for B3's forced self-collision run (plan 016, phase 16.1): one tag per node of the
 * hopper and of the rover (-1 untagged), as `partTags` gives them; every copy gets them. */
export interface B3Self {
  hopper: number[];
  rover: number[];
  /** `SELF_FORCED` (the default, 16.1's spike) or `SELF_ON` (activation, 16.3). */
  mode?: number;
  /** Break one beam of every craft (its first) before this step: one active part per craft (16.6). */
  breakAt?: number;
}

/** `CMD_SET_PART` records for `tags` from node `base` on, one per run of equal tags. */
function tagRuns(batch: CommandBatch, base: number, tags: number[]): void {
  for (let i = 0; i < tags.length; ) {
    let j = i + 1;
    while (j < tags.length && tags[j] === tags[i]) j++;
    if (tags[i]! >= 0) batch.setPartTags(base + i, j - i, tags[i]!);
    i = j;
  }
}

/** The B3 benchmark's load (Plan 008, "The performance budget"): 8 hoppers dropped onto sand from
 * 1 m, 8 rovers driving, 40 loose wreck cubes in 20 touching pairs between them, every node and
 * beam flagged for craft contact. For timing the copy protocol; its hash is not pinned. */
export function b3ThreadScene(rigidLanding: Uint8Array, steps = 240, self: B3Self | null = null): ThreadScene {
  const { craft, air } = hopperCraft(rigidLanding);
  const [nodes, segments, elements, beams, groups] = [count(craft, 1), count(craft, 11), count(craft, 20), count(craft, 2), count(craft, 37)];
  const parts: Uint8Array[] = [sandGround()];
  for (let k = 0; k < 8; k++) {
    const s = { x: SPOTS[k % 4]!, y: 1, z: -12 + 8 * Math.floor(k / 4), nodes: k * nodes, segments: k * segments, elements: k * elements, joints: 0, beams: k * beams, groups: k * groups };
    for (const r of craft) parts.push(shifted(r, s));
  }
  const at: [number, number][] = [];
  for (let k = 0; k < 8; k++) at.push([SPOTS[k % 4]!, 4 + 8 * Math.floor(k / 4)]);
  const r = rovers(at, [1, -1, 1, -1, 1, -1, 1, -1], { x: 0, y: 0, z: 0, nodes: 8 * nodes, segments: 8 * segments, elements: 0, joints: 0, beams: 8 * beams, groups: 8 * groups });
  parts.push(...r.setup);
  let node = 8 * nodes + r.nodes;
  let beam = 8 * beams + r.beams;
  const cubes = new CommandBatch();
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7], [0, 7], [1, 6], [2, 5], [3, 4]] as const;
  for (let p = 0; p < 20; p++) {
    for (let c = 0; c < 2; c++) {
      const o = [-15 + 1.5 * p, 0.6, (p % 2 === 0 ? -0.5 : 0.5) + c * 0.496];
      const corner = (i: number) => [o[0]! + 0.4 * (i & 1), o[1]! + 0.4 * ((i >> 1) & 1), o[2]! + 0.4 * ((i >> 2) & 1)];
      for (let i = 0; i < 8; i++) {
        const q = corner(i);
        cubes.addNode(q[0]!, q[1]!, q[2]!, 1, 0.05);
      }
      for (const [a, b] of edges) {
        const [qa, qb] = [corner(a), corner(b)];
        const rest = Math.hypot(qa[0]! - qb[0]!, qa[1]! - qb[1]!, qa[2]! - qb[2]!);
        cubes.addBeam(node + a, node + b, { rest, compliance: 1e-8, damping: 0, yieldStrain: 1, breakStrain: 2 });
      }
      node += 8;
      beam += edges.length;
    }
  }
  const tail = new CommandBatch();
  tail.allCollide('nodes', new Array<boolean>(node).fill(true));
  tail.allCollide('beams', new Array<boolean>(beam).fill(true));
  tail.setSleeping(true);
  if (self) {
    if (self.hopper.length !== nodes) throw new Error(`B3: ${self.hopper.length} hopper tags for ${nodes} nodes`);
    if (self.rover.length !== r.nodes / 8) throw new Error(`B3: ${self.rover.length} rover tags for ${r.nodes / 8} nodes`);
    for (let k = 0; k < 8; k++) tagRuns(tail, k * nodes, self.hopper);
    for (let k = 0; k < 8; k++) tagRuns(tail, 8 * nodes + k * self.rover.length, self.rover);
    tail.setSelfCollide(self.mode ?? SELF_FORCED);
  }
  parts.push(cubes.bytes.slice(), air, tail.bytes.slice());
  const setup = concat(parts);
  const go = concat(r.go);
  let snap: Uint8Array | null = null;
  if (self?.breakAt !== undefined) {
    const b = new CommandBatch();
    for (let k = 0; k < 8; k++) b.breakBeam(k * beams);
    for (let k = 0; k < 8; k++) b.breakBeam(8 * beams + (k * r.beams) / 8);
    snap = b.bytes.slice();
  }
  const name = !self ? 'B3' : self.breakAt !== undefined ? 'B3 one active part per craft' : self.mode === SELF_ON ? 'B3 self on' : 'B3 self forced';
  return { name, steps, hash: null, before: (s) => (s === 0 ? [setup] : s === 30 ? [go] : s === self?.breakAt ? [snap!] : []) };
}

/** The gap between neighbours' node extents in B4's row, found by a scan (B3 follow-up of ER 008):
 * at +0.005 m no pair is listed, at −0.1 m every join is ghosted (spawned too deep), at −0.05 m the
 * row is one island with about 75 craft pairs for all 300 recorded steps. */
const B4_GAP = -0.05;

/** The least and greatest x any node of `rs` reaches (its centre minus or plus its radius). */
function xExtent(rs: Uint8Array[]): [number, number] {
  let [lo, hi] = [Infinity, -Infinity];
  for (const r of rs) {
    if (kindOf(r) !== 1) continue;
    const v = new DataView(r.buffer, r.byteOffset);
    const [x, radius] = [v.getFloat64(16, true), v.getFloat64(16 + 8 * 4, true)];
    lo = Math.min(lo, x - radius);
    hi = Math.max(hi, x + radius);
  }
  return [lo, hi];
}

/** The B4 benchmark's load (Plan 008, "The performance budget"): the same 16 craft as B3 (8 hoppers
 * and 8 rovers) parked in one row along x, hopper and rover alternating, B4_GAP apart, on flat rock (a
 * wider field than the sand's deform grid covers), every node and beam flagged. Each craft is
 * clamped at its first node (pinned), so the row cannot push itself apart and stays one island (B3
 * follow-up of ER 008, phase 8.13; unclamped it had split into 15 islands by step 30). Sleeping is
 * off: a row at rest would sleep and leave nothing to time. Its hash is not fixed: it is for timing. */
export function b4ThreadScene(rigidLanding: Uint8Array, steps = 240): ThreadScene {
  const { craft, air } = hopperCraft(rigidLanding);
  const [nodes, segments, elements, beams, groups] = [count(craft, 1), count(craft, 11), count(craft, 20), count(craft, 2), count(craft, 37)];
  // Each craft's x extent (node centres plus radii), so neighbours are placed B4_GAP apart.
  const hopper = xExtent(craft);
  const rover = xExtent(records(roverFixture()));
  const ground = new CommandBatch();
  ground.setTerrain(161, 65, -40, -16, 0.5, 0.8);
  const parts: Uint8Array[] = [ground.bytes.slice()];
  const hoppersAt: number[] = [];
  const roversAt: [number, number][] = [];
  const width = (e: [number, number]) => e[1] - e[0] + B4_GAP;
  let x = -(8 * width(hopper) + 8 * width(rover)) / 2;
  for (let k = 0; k < 16; k++) {
    const e = k % 2 === 0 ? hopper : rover;
    if (k % 2 === 0) hoppersAt.push(x - e[0]);
    else roversAt.push([x - e[0], 0]);
    x += width(e);
  }
  hoppersAt.forEach((hx, k) => {
    const s = { x: hx, y: 0, z: 0, nodes: k * nodes, segments: k * segments, elements: k * elements, joints: 0, beams: k * beams, groups: k * groups };
    for (const r of craft) parts.push(shifted(r, s));
  });
  const r = rovers(roversAt, new Array<number>(8).fill(0), { x: 0, y: 0, z: 0, nodes: 8 * nodes, segments: 8 * segments, elements: 0, joints: 0, beams: 8 * beams, groups: 8 * groups });
  parts.push(...r.setup);
  const tail = new CommandBatch();
  const roverNodes = r.nodes / 8;
  for (let k = 0; k < 8; k++) {
    tail.setInvMass(k * nodes, 0);
    tail.setInvMass(8 * nodes + k * roverNodes, 0);
  }
  tail.allCollide('nodes', new Array<boolean>(8 * nodes + r.nodes).fill(true));
  tail.allCollide('beams', new Array<boolean>(8 * beams + r.beams).fill(true));
  tail.setSleeping(false);
  parts.push(air, tail.bytes.slice());
  const setup = concat(parts);
  return { name: 'B4', steps, hash: null, before: (s) => (s === 0 ? [setup] : []) };
}
