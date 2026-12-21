// Plan 039, phase 39.8: people and loose things round a helipad, for the rotor wash and blade strikes.
import { type HeliBody, type HeliSceneBuilder } from './helicopter.ts';
import { addCat } from './parts/cat.ts';
import { addHuman } from './parts/human.ts';

/** Where each stands from the pad's centre, metres: the human and the box to the side, the cat in front, a second human far off. */
export const HELIPAD_SPOTS = { human: 7, cat: 5, crate: 4, far: 35 } as const;

/** What the wash pushes on each, m² of frontal area, and each one's mass, kg. */
const HUMAN = { mass: 70, area: 0.6 };
const CAT = { mass: 4, area: 0.06 };
export const CRATE = { mass: 2, size: 0.5 };

/** The node groups a helipad scene made, to watch. */
export interface Helipad {
  human: number[];
  cat: number[];
  far: number[];
  crate: number[];
}

/**
 * The helipad crowd: a human 7 m to one side, a cat 5 m in front, an empty 2 kg box 4 m to the other side
 * and a human 35 m off, outside the wash (8 rotor radii). The wash pushes each torso (and the crate) by its frontal
 * area, shared over the torso nodes. `into` receives the node groups.
 */
export function helipadScene(into: Partial<Helipad> = {}): HeliSceneBuilder {
  return (batch, first) => {
    const bodies: HeliBody[] = [];
    const human = addHuman(batch, first, { x: HELIPAD_SPOTS.human, y: 0, z: 0 });
    let next = { node: first.node + human.nodeCount, segment: first.segment + human.segmentCount, joint: first.joint + human.jointCount, character: first.character + 1 };
    const cat = addCat(batch, next, { x: 0, y: 0, z: HELIPAD_SPOTS.cat });
    next = { node: next.node + cat.nodeCount, segment: next.segment + cat.segmentCount, joint: next.joint + cat.jointCount, character: next.character + 1 };
    const far = addHuman(batch, next, { x: -HELIPAD_SPOTS.far, y: 0, z: 0 });
    let node = next.node + far.nodeCount;
    // The crate: eight corners braced every way, light enough to blow over.
    const s = CRATE.size;
    const at = (k: number): [number, number, number] => [-HELIPAD_SPOTS.crate + (k & 1 ? s / 2 : -s / 2), 0.25 + (k & 2 ? s : 0), k & 4 ? s / 2 : -s / 2];
    const crate: number[] = [];
    for (let k = 0; k < 8; k++) {
      const p = at(k);
      batch.addNode(p[0], p[1], p[2], 8 / CRATE.mass, 0.05);
      crate.push(node++);
    }
    for (let a = 0; a < 8; a++) {
      for (let b = a + 1; b < 8; b++) {
        const pa = at(a);
        const pb = at(b);
        batch.addBeam(crate[a]!, crate[b]!, { rest: Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]), compliance: 1e-7, damping: 0, yieldStrain: 1, breakStrain: 2 });
      }
    }
    const add = (nodes: readonly number[], mass: number, area: number): void => {
      for (const n of nodes) bodies.push({ node: n, mass: mass / nodes.length, radius: 0.08, area: area / nodes.length });
    };
    for (const h of [human, far]) add([...h.torso, h.head], HUMAN.mass, HUMAN.area);
    add(cat.torso, CAT.mass, CAT.area);
    add(crate, CRATE.mass, s * s);
    Object.assign(into, { human: human.torso, cat: cat.torso, far: far.torso, crate });
    return { bodies };
  };
}
