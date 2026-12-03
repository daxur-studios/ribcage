/**
 * Plan 016, phase 16.4: the fold sweep. The seam fixture's lower block is a wing folded into the
 * upper block, its fuselage. All six seam beams break at step 0 (so both parts activate; self
 * collision is the assembler's `SELF_ON`), a soft non-colliding tether keeps one vessel, and the
 * lower block gets the velocity of a rotation of `omega` rad/s about the edge of its top face, the
 * far side going up into the upper block (one impulse at step 0, then gravity and the contact).
 *
 * The host reads the side of every (sphere, capsule) pair of different blocks each step. A crossing
 * is the side flipping between two steps while the closest point stays inside the capsule; a pair
 * is on the far side at the end when it is within 0.3 m of the axis, on the opposite side to the
 * first one seen.
 */
import { CommandBatch, SELF_ON } from '../src/commands.ts';
import type { Core } from '../src/core.ts';
import { World } from '../src/world.ts';
import { SelfPenetration } from './self-collision-oracle.ts';
import { seamFixture } from './self-collision-scenes.ts';

/** What `foldSweep` measured. */
export interface FoldRun {
  /** Deepest excess over the rest overlap, over the run, metres (oracle). */
  excess: number;
  /** Sphere-against-capsule crossings of the capsule's axis between two steps, over the run. */
  crossings: number;
  /** Pairs on the far side of their first-seen side at the end. */
  farSide: number;
  /** Most self pairs the core listed on any step. */
  pairs: number;
  /** Largest per-step self impulse, N s. */
  selfImpulse: number;
  hash: string;
}

type V3 = [number, number, number];

export function foldSweep(core: Core, omega: number, steps = 150): FoldRun {
  const fx = seamFixture();
  const world = new World(core);
  try {
    if (world.apply(fx.scene.setup).rejected > 0) throw new Error('fold: setup refused');
    const craft = fx.scene.craft;
    const p0 = world.positions();
    const tether = new CommandBatch();
    const len = Math.hypot(p0[6]! - p0[24]!, p0[7]! - p0[25]!, p0[8]! - p0[26]!);
    tether.addBeam(2, 8, { rest: len, compliance: 1e-2, damping: 0.5, yieldStrain: 0.5, breakStrain: 0.9 });
    tether.setCollide('beams', craft.beams.length, [false]);
    tether.setPartTags(0, 8, 0);
    tether.setPartTags(8, 8, 1);
    tether.setSelfCollide(SELF_ON);
    if (world.apply(tether).rejected > 0) throw new Error('fold: tether or self-collision setup refused');
    const oracle = new SelfPenetration(craft);
    oracle.baseline(world.positions(), world.vessels().nodeVessel);
    const broken = new Set(fx.seam);
    // The hinge line: the lower block's top face (node 10 is on it), at its lowest z (node 8's).
    const pivotY = p0[3 * 10 + 1]!;
    const pivotZ = p0[3 * 8 + 2]!;
    const cut = new CommandBatch();
    for (const k of fx.seam) cut.breakBeam(k);
    world.apply(cut);
    const launch = new CommandBatch();
    for (let i = 8; i < 16; i++) {
      const dy = p0[3 * i + 1]! - pivotY;
      const dz = p0[3 * i + 2]! - pivotZ;
      // v = omega x r with omega = (-w, 0, 0): vy = w dz, vz = -w dy. Five kilograms a node.
      launch.addForce(i, 0, (5 * omega * dz) / (1 / 60), (5 * -omega * dy) / (1 / 60));
    }
    world.apply(launch);
    const caps: [number, number, number][] = [];
    for (const [k, b] of craft.beams.entries()) if (!fx.seam.includes(k) && b.surface) caps.push([k, b.a, b.b]);
    const first = new Map<string, V3>();
    let prev = new Map<string, V3>();
    let last = new Map<string, [number, number, number, number]>();
    let excess = 0;
    let crossings = 0;
    let pairs = 0;
    let selfImpulse = 0;
    for (let s = 0; s < steps; s++) {
      world.step();
      const pos = world.positions();
      excess = Math.max(excess, oracle.read(pos, world.vessels().nodeVessel, broken).deepestExcess);
      const st = world.selfStats();
      pairs = Math.max(pairs, st.pairs);
      selfImpulse = Math.max(selfImpulse, st.impulse);
      const now = new Map<string, [number, number, number, number]>();
      for (let i = 0; i < 16; i++) {
        for (const [k, a, b] of caps) {
          if (i < 8 === a < 8) continue;
          const P: V3 = [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!];
          const A: V3 = [pos[3 * a]!, pos[3 * a + 1]!, pos[3 * a + 2]!];
          const B: V3 = [pos[3 * b]!, pos[3 * b + 1]!, pos[3 * b + 2]!];
          const ab: V3 = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
          const t = ((P[0] - A[0]) * ab[0] + (P[1] - A[1]) * ab[1] + (P[2] - A[2]) * ab[2]) / (ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2]);
          if (!(t > 0.02 && t < 0.98)) continue;
          const d: V3 = [P[0] - (A[0] + ab[0] * t), P[1] - (A[1] + ab[1] * t), P[2] - (A[2] + ab[2] * t)];
          const dist = Math.hypot(d[0], d[1], d[2]);
          if (dist > 0.6) continue;
          const key = `${i}/${k}`;
          now.set(key, [d[0], d[1], d[2], dist]);
          const before = prev.get(key);
          if (before && before[0] * d[0] + before[1] * d[1] + before[2] * d[2] < 0) crossings++;
          if (!first.has(key)) first.set(key, [d[0], d[1], d[2]]);
        }
      }
      last = now;
      prev = new Map([...now].map(([key, v]) => [key, [v[0], v[1], v[2]] as V3]));
    }
    let farSide = 0;
    for (const [key, v] of last) {
      const f = first.get(key)!;
      if (v[3] < 0.3 && f[0] * v[0] + f[1] * v[1] + f[2] * v[2] < 0) farSide++;
    }
    return { excess, crossings, farSide, pairs, selfImpulse, hash: world.stateHash.toString(16) };
  } finally {
    world.free();
  }
}
