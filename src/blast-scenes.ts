/**
 * Purpose: "Blast near a tower" (plan 022, phase 22.2): two clad towers on flat ground and one
 * blast between them, as command lists like `scenes3d.ts`. The near tower loses its near side;
 * the far one only sways.
 * Value: the headless test (`test/blast-scenes.test.ts`) and, later, the Explosions page (22.6)
 * start the very same world and set off the very same blast.
 *
 * **The walls.** A bare frame of thin members barely feels a blast: each node catches only its
 * own footprint, a few hundredths of a square metre. Real walls catch it. Each tower is the
 * standard braced frame plus one node in the middle of every storey's four wall panels, tied to
 * the panel's four corners. The panel node carries the panel's mass and an aero plate
 * (`AERO_PLATE`, deployed fully, one-sided). The core gives a plate `I · A · |n · r̂|` along its
 * normal, away from the blast (phase 22.2), so a face square on to the blast takes its whole area
 * and a face edge on takes nothing. A wall pushed in hard tears its ties and leaves the frame; a
 * light push only bends the frame. The plates are also drag in wind, as any wall is.
 *
 * **The bare tower** (phase 22.2c, "Blast near a bare tower"): the same frame with no walls,
 * each member given a blast width as wide as the member, `MEMBER_BLAST_WIDTH`. The core gives a
 * beam `I · width · length · facing` square to it, half on each end node, so the frame itself
 * catches the blast. `buildBareBlastTowers` builds it; `walls: false` and `beamWidth` are the
 * options underneath.
 *
 * Numbers are **[assumption]**s of a test bed: the frame is `scenes3d.ts`'s standard tower and
 * member (`EA` 2e8 N, 100 kg a node, break strain 1%), the walls a light curtain wall hung on the
 * frame by its four corners.
 */

import { CommandBatch } from './commands.ts';
import type { Material } from './design.ts';
import { STRUCT_DAMP_DEFAULT } from './parts/part.ts';
import { ACTION_START_STEP, MEMBER, STANDARD_TOWER, towerStruct, type Point3, type TowerSpec } from './scenes3d.ts';
import { compileTerrain, flatTerrain, type Terrain } from './terrain.ts';

/** Aero element kind of a plate (`core/src/aero.rs`). */
const AERO_PLATE = 3;
/** Plate coefficient slot 2: a wall that takes a blast only on its outer face (`BLAST_ONE_SIDED`). */
const ONE_SIDED = 1;

/** Kilograms a square metre of wall weighs, all of it on its panel node (**[assumption]**). */
export const CLAD_KG_PER_M2 = 50;

/** How wide a bare member is to a blast (phase 22.2c): the member's own diameter. */
export const MEMBER_BLAST_WIDTH = 2 * MEMBER.radius;

/** The tower's frame member: the standard tower's. */
export const BLAST_MEMBER: Material = { ...MEMBER };
/** The ties that hang a wall panel on the frame: the frame member itself (phase 22.2 chose it; see the engineering record). */
export const BLAST_TIE: Material = { ...MEMBER };

/** The blast: kilograms of TNT, its centre's height above the ground, and its cut-off radius. */
export const BLAST_YIELD_KG = 400;
export const BLAST_HEIGHT = 1;
export const BLAST_RADIUS = 200;
/** The two towers' centres along `x`, the blast at `x = 0`. */
export const NEAR_TOWER_X = 6;
export const FAR_TOWER_X = -80;

export interface BlastTower {
  /** First node and first beam of this tower in the world. */
  node0: number;
  beam0: number;
  nodeCount: number;
  beamCount: number;
  /** Centre of the plan along `x`. */
  x: number;
  /** World node index of corner `c` (0 to 3) at level `l`. */
  node: (level: number, corner: number) => number;
  /** World node index of the wall panel of storey `s` on face `c` (corner `c` to corner `c + 1`); a bare tower has none. */
  panel: (storey: number, face: number) => number;
  /** First tie beam: panel `4s + c` owns the four ties from `tie0 + 4(4s + c)`; a bare tower's is `beam0 + beamCount`. */
  tie0: number;
  /** The face whose outer side looks at the blast centre (`x = 0`). */
  blastFace: number;
}

export interface BlastLayout {
  spec: TowerSpec;
  terrain: Terrain;
  near: BlastTower;
  far: BlastTower;
  nodeCount: number;
  beamCount: number;
}

export interface BlastSceneOptions {
  spec: TowerSpec;
  nearX: number;
  farX: number;
  member: Material;
  /** The ties that hold a wall panel to its four corners. */
  tie: Material;
  /** The feet are pinned (a foundation); without it the towers rest on the ground by friction. */
  pinFeet: boolean;
  /** Clad walls on every face (the default); `false` builds the bare frame (phase 22.2c). */
  walls: boolean;
  /** Blast width given to every frame member, metres; 0 (the default) catches nothing. */
  beamWidth: number;
}

/** Appends the flat ground and the two clad towers to `batch` (an empty world). */
export function buildBlastTowers(batch: CommandBatch, options: Partial<BlastSceneOptions> = {}): BlastLayout {
  const {
    spec = STANDARD_TOWER,
    nearX = NEAR_TOWER_X,
    farX = FAR_TOWER_X,
    member = BLAST_MEMBER,
    tie = BLAST_TIE,
    pinFeet = true,
    walls = true,
    beamWidth = 0,
  } = options;
  // Two points a side: the edge heights continue flat past the grid, so this is flat everywhere.
  const terrain = flatTerrain(2, 2, -60, -30, 60);
  compileTerrain(batch, terrain);
  const { struct } = towerStruct(spec);
  const frameNodes = struct.nodes.length;
  const panels = walls ? 4 * spec.storeys : 0;
  const nodeCount = frameNodes + panels;
  const beamCount = struct.beams.length + 4 * panels;
  const make = (x: number, k: number): BlastTower => {
    const node0 = k * nodeCount;
    const beam0 = k * beamCount;
    return {
      node0,
      beam0,
      nodeCount,
      beamCount,
      x,
      node: (l, c) => node0 + 4 * l + (c & 3),
      panel: (s, c) => node0 + frameNodes + 4 * s + (c & 3),
      tie0: beam0 + struct.beams.length,
      // Face 3 is the -x face, face 1 the +x face (corner signs as `towerStruct`).
      blastFace: x > 0 ? 3 : 1,
    };
  };
  const near = make(nearX, 0);
  const far = make(farX, 1);
  const towers = [near, far];
  // The middle of the wall of storey `s` on face `c`, in the tower's own frame.
  const mid = (s: number, c: number): Point3 => {
    const a = struct.nodes[4 * s + c]!;
    const b = struct.nodes[4 * s + ((c + 1) & 3)]!;
    return { x: (a.x + b.x) / 2, y: a.y + spec.storey / 2, z: (a.z + b.z) / 2 };
  };
  // All nodes first, then all beams, so each tower's nodes and beams are one run each.
  for (const t of towers) {
    struct.nodes.forEach((p, i) => batch.addNode(p.x + t.x, p.y, p.z, pinFeet && i < 4 ? 0 : 1 / member.nodeMass, member.radius));
    for (let s = 0; s < (walls ? spec.storeys : 0); s++) {
      for (let c = 0; c < 4; c++) {
        const m = mid(s, c);
        batch.addNode(m.x + t.x, m.y, m.z, 1 / panelMass(spec), member.radius);
      }
    }
  }
  for (const t of towers) {
    addBeams(batch, struct.beams.map((b) => [struct.nodes[b.a]!, struct.nodes[b.b]!, b.a + t.node0, b.b + t.node0] as const), member);
    const ties: (readonly [Point3, Point3, number, number])[] = [];
    for (let s = 0; s < (walls ? spec.storeys : 0); s++) {
      for (let c = 0; c < 4; c++) {
        for (const n of [t.node(s, c), t.node(s, c + 1), t.node(s + 1, c + 1), t.node(s + 1, c)]) {
          ties.push([mid(s, c), struct.nodes[n - t.node0]!, t.panel(s, c), n]);
        }
      }
    }
    addBeams(batch, ties, tie);
  }
  batch.setStructDamp(0, 2 * nodeCount, STRUCT_DAMP_DEFAULT);
  if (walls) clad(batch, spec, far, clad(batch, spec, near, 0));
  if (beamWidth > 0) {
    for (const t of towers) {
      for (let k = 0; k < struct.beams.length; k++) batch.setBeamBlastWidth(t.beam0 + k, beamWidth);
    }
  }
  return { spec, terrain, near, far, nodeCount: 2 * nodeCount, beamCount: 2 * beamCount };
}

/** The bare towers of "Blast near a bare tower" (phase 22.2c): no walls, every member as wide as itself to the blast. */
export function buildBareBlastTowers(batch: CommandBatch, options: Partial<BlastSceneOptions> = {}): BlastLayout {
  return buildBlastTowers(batch, { walls: false, beamWidth: MEMBER_BLAST_WIDTH, ...options });
}

/** A wall panel's mass: its area times the wall's mass a square metre. */
export function panelMass(spec: TowerSpec): number {
  return spec.width * spec.storey * CLAD_KG_PER_M2;
}

/**
 * Clads every storey's four faces of tower `t`: one one-sided plate per face on its panel node,
 * its frame on the face's corners with the normal `A × B` pointing out of the tower, so a wall
 * takes the blast on its outer face only and the far side is not hit through the near side.
 */
function clad(batch: CommandBatch, spec: TowerSpec, t: BlastTower, firstElement: number): number {
  let e = firstElement;
  const area = spec.width * spec.storey;
  for (let s = 0; s < spec.storeys; s++) {
    for (let c = 0; c < 4; c++) {
      batch.addAeroElement(AERO_PLATE, [area, 0, ONE_SIDED]);
      batch.addAeroNode(e, t.panel(s, c), 1);
      // A runs c+1 to c and B up: A × B points out of the tower, the wall's outer face.
      batch.setAeroFrame(e, [t.node(s, c + 1), t.node(s, c), t.node(s, c), t.node(s + 1, c)]);
      batch.setAeroDeflection(e, 1);
      e++;
    }
  }
  return e;
}

/** Beams `[p, q, nodeP, nodeQ]` made of `m` as `compileStruct` makes them, rest length from `p` to `q`. */
function addBeams(batch: CommandBatch, list: readonly (readonly [Point3, Point3, number, number])[], m: Material): void {
  for (const [p, q, a, b] of list) {
    // sqrt is exactly rounded everywhere; Math.hypot is not, and engines differ.
    const rest = Math.sqrt((q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y) + (q.z - p.z) * (q.z - p.z));
    batch.addBeam(a, b, {
      rest,
      compliance: rest / m.ea,
      damping: m.damping,
      yieldStrain: m.yieldStrain,
      breakStrain: m.breakStrain,
    });
  }
}

/** Appends the blast at `ACTION_START_STEP` (after the towers settle on their feet). */
export function blastAction(batch: CommandBatch, step: number, yieldKg = BLAST_YIELD_KG, height = BLAST_HEIGHT): void {
  if (step === ACTION_START_STEP) batch.blast(0, height, 0, yieldKg, BLAST_RADIUS);
}
