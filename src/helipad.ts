// Plan 039, phases 39.8 and 39.9: people and loose things round a helipad, behind a propeller and on
// a crash site, for the rotor wash and blade strikes.
import { type RotorSceneBuilder, type SceneBody } from './rotor-rig.ts';
import { addCat, type Cat } from './parts/cat.ts';
import { addDamage, HUMAN_DAMAGE } from './parts/damage.ts';
import { addHuman } from './parts/human.ts';
import type { Walker } from './parts/walker.ts';

/** Where each stands from the pad's centre, metres: the human and the box to the side, the cat in front, a second human far off. */
export const HELIPAD_SPOTS = { human: 7, cat: 5, crate: 4, far: 35 } as const;

/** What the wash pushes on each, m² of frontal area, and each one's mass, kg. */
const HUMAN = { mass: 70, area: 0.6 };
const CAT = { mass: 4, area: 0.06 };
export const CRATE = { mass: 2, size: 0.5 };

/** One thing to place: what it is and where it stands, metres. */
export interface CrowdSpot {
  kind: 'human' | 'cat' | 'crate';
  x: number;
  z: number;
}

/** One placed thing: the nodes to watch (a torso, or a crate's corners) and, for a human, the head. */
export interface CrowdMember extends CrowdSpot {
  nodes: number[];
  head: number;
  /** The human or cat as built, for drawing; none for a box. */
  walker: Walker | Cat | null;
}

/**
 * Places people, cats and empty 2 kg boxes. The wash pushes each torso (and box) by its frontal area,
 * shared over its nodes, and blades can hit them. `collide` lets the craft and its wreckage hit them,
 * and hurts the humans. `into` receives the members in order.
 */
export function crowdRound(spots: readonly CrowdSpot[], into: CrowdMember[] = [], collide = false): RotorSceneBuilder {
  return (batch, first) => {
    const bodies: SceneBody[] = [];
    const next = { ...first };
    const add = (nodes: readonly number[], mass: number, area: number): void => {
      for (const n of nodes) bodies.push({ node: n, mass: mass / nodes.length, radius: 0.08, area: area / nodes.length });
    };
    for (const spot of spots) {
      if (spot.kind === 'crate') {
        // Eight corners braced every way, light enough to blow over.
        const s = CRATE.size;
        const at = (k: number): [number, number, number] => [spot.x + (k & 1 ? s / 2 : -s / 2), 0.25 + (k & 2 ? s : 0), spot.z + (k & 4 ? s / 2 : -s / 2)];
        const crate: number[] = [];
        for (let k = 0; k < 8; k++) {
          const p = at(k);
          batch.addNode(p[0], p[1], p[2], 8 / CRATE.mass, 0.05);
          crate.push(next.node++);
        }
        for (let a = 0; a < 8; a++) {
          for (let b = a + 1; b < 8; b++) {
            const pa = at(a);
            const pb = at(b);
            batch.addBeam(crate[a]!, crate[b]!, { rest: Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]), compliance: 1e-7, damping: 0, yieldStrain: 1, breakStrain: 2 });
          }
        }
        add(crate, CRATE.mass, s * s);
        into.push({ ...spot, nodes: crate, head: -1, walker: null });
        continue;
      }
      const where = { x: spot.x, y: 0, z: spot.z };
      const human = spot.kind === 'human' ? addHuman(batch, { ...next }, where) : null;
      const walker = human ?? addCat(batch, { ...next }, where);
      if (human) {
        if (collide) addDamage(batch, human, HUMAN_DAMAGE);
        add([...human.torso, human.head], HUMAN.mass, HUMAN.area);
      } else add(walker.torso, CAT.mass, CAT.area);
      into.push({ ...spot, nodes: walker.torso, head: human?.head ?? -1, walker });
      next.node += walker.nodeCount;
      next.segment += walker.segmentCount;
      next.joint += walker.jointCount;
      next.character++;
    }
    return { bodies, collide, nodeEnd: next.node };
  };
}

/** The node groups a helipad scene made, to watch. */
export interface Helipad {
  human: number[];
  cat: number[];
  far: number[];
  crate: number[];
}

/**
 * The helipad crowd: a human 7 m to one side, a cat 5 m in front, an empty 2 kg box 4 m to the other side
 * and a human 35 m off, outside the wash (8 rotor radii). `into` receives the node groups.
 */
export function helipadScene(into: Partial<Helipad> = {}, members: CrowdMember[] = []): RotorSceneBuilder {
  const place = crowdRound([
    { kind: 'human', x: HELIPAD_SPOTS.human, z: 0 },
    { kind: 'cat', x: 0, z: HELIPAD_SPOTS.cat },
    { kind: 'human', x: -HELIPAD_SPOTS.far, z: 0 },
    { kind: 'crate', x: -HELIPAD_SPOTS.crate, z: 0 },
  ], members);
  return (batch, first) => {
    const scene = place(batch, first);
    const [human, cat, far, crate] = members.map((m) => m.nodes);
    Object.assign(into, { human, cat, far, crate });
    return scene;
  };
}

/** On the page's helipad: people, a cat and boxes close enough to feel the wash. */
export const PAD_CROWD: readonly CrowdSpot[] = [
  { kind: 'human', x: 7, z: 0 },
  { kind: 'human', x: -6, z: -6 },
  { kind: 'cat', x: 1, z: 6 },
  { kind: 'crate', x: -4, z: 3 },
  { kind: 'crate', x: 4, z: -4 },
  { kind: 'crate', x: 5, z: 5 },
];

/** Where the diving plane of `CRASH_DIVE` slides, and one person off to the side. */
export const CRASH_CROWD: readonly CrowdSpot[] = [
  { kind: 'human', x: 66, z: 1 },
  { kind: 'crate', x: 68, z: 0 },
  { kind: 'human', x: 45, z: 1.5 },
  { kind: 'human', x: 95, z: 6 },
];
/** The dive that ends there: the air start, and the step and climb angle the pilot pushes over to. */
export const CRASH_DIVE = { x: -100, height: 40, step: 30, slope: -0.5 } as const;

/** Behind a held plane at x = 0: a human and a box in the blast, and a human beside the nose, out of it. */
export const PROP_BLAST_SPOTS: readonly CrowdSpot[] = [
  { kind: 'human', x: -7.5, z: 0 },
  { kind: 'crate', x: -9.5, z: 0.3 },
  { kind: 'human', x: 2, z: 7 },
];
