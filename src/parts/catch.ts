/**
 * Purpose: the parts of a catch tower (plan 014, phase 14.8): a tower with a head that carries two
 * vertical hinge axles, a catch arm hinged on each, and the pin that a booster wears on its wall.
 * Value: the arms are craft-file hinges (opened and closed by named actions, held by the 14.1 joint
 * lock), so the demo is parts and joins, not a hand-wired scene; the booster is a tank with two pins.
 *
 * Frames. The tower stands on y = 0 with its head's front face in the plane z = 0, and the two hinge
 * axles run along y on that face at x = ±`armGap` (the open-arm hinge line), spanning `hingeSpan`
 * about the head's middle. An arm is built closed, running along +z from its hinge axle with its
 * width outboard (+x), and its top carries a trough of three surface rails along z; the right
 * axle is written top to bottom, so the same arm part hinged on it lies mirrored (width toward -x).
 * A hinge angle of zero is the closed pose, and a positive angle swings the arm tip outward.
 * A pin's mount patch is in the plane x = 0 with +x outward, as a leg bracket's, and the pin runs
 * out from it along +x to two tip nodes spaced along z.
 *
 * Only `+ − × ÷` and `sqrt` appear in the maths (see `shared.ts`).
 */

import type { MaterialId } from './material.ts';
import { ZETA_STRUCTURE, emptyPart, type Part } from './part.ts';
import { DEFAULT_NODE_RADIUS, distributeMass, requirePositive } from './shared.ts';

export interface CatchTowerParams {
  /** Height of the hinge axles' middle above the ground, in metres. */
  height: number;
  /** Side of the square column in metres (its x extent; its z extent, back from the head's face, is the same). */
  width: number;
  /** Half the distance between the two hinge lines, in metres (the closed arms' inner gap is twice this). */
  armGap: number;
  /** Length of each hinge axle along y in metres (also the head's height). */
  hingeSpan: number;
  /** Half the head's width in metres: at least the arm gap plus the arm width. */
  headHalfWidth: number;
  /** Column bays (rings are `bays + 1`, the base one first). */
  bays: number;
  material: MaterialId;
  /** Section area of the legs and the head frame, m^2 (the chords that carry the load). */
  memberArea: number;
  /** Section area of the bracing (ring struts and diagonals), m^2; the chord area when left out. */
  braceArea?: number;
  mass: number;
  nodeRadius?: number;
  /** 1 makes every node and member a skin one, so other craft hit the lattice (default 0: the tower does not collide with other craft). */
  skin?: number;
}

/**
 * The tower, live nodes and beams (plan 014, 14.8 reopened): nothing is rigid, so the legs stretch,
 * the column bends, and any member can yield or break. Only the base ring is held, by the scene. Nodes: the column rings 0 to `bays` (four corners each,
 * the base ring `0..3` is what a scene pins), the head's eight corners, then the four axle nodes
 * and the two references. Ports: `hingeL` (axle on the +x side, running up) and `hingeR` (on the
 * -x side, written top to bottom, so an arm on it is the mirror).
 */
export function catchTower(p: CatchTowerParams): Part {
  requirePositive('a catch tower height', p.height);
  requirePositive('a catch tower width', p.width);
  requirePositive('a catch tower arm gap', p.armGap);
  requirePositive('a catch tower hinge span', p.hingeSpan);
  requirePositive('a catch tower member area', p.memberArea);
  requirePositive('a catch tower mass', p.mass);
  if (!(Number.isInteger(p.bays) && p.bays >= 1)) throw new Error(`a catch tower has a whole number of bays, at least 1, not ${p.bays}`);
  if (!(p.headHalfWidth > p.armGap)) throw new Error('a catch tower head is wider than its arm gap');
  const radius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a catch tower node radius', radius);
  const lo = p.height - p.hingeSpan / 2;
  const hi = p.height + p.hingeSpan / 2;
  if (!(lo > 0)) throw new Error('a catch tower head stands above the ground');
  const skin = p.skin === 1;
  const part = emptyPart('catchtower');
  part.segments.push({ neverLive: false });
  const node = (x: number, y: number, z: number): number => {
    part.nodes.push({ x, y, z, mass: 0, radius, segment: 0, surface: skin });
    return part.nodes.length - 1;
  };
  const braceArea = p.braceArea ?? p.memberArea;
  const beam = (a: number, b: number, chord = false): void => {
    part.beams.push({ a, b, material: p.material, area: chord ? p.memberArea : braceArea, zeta: ZETA_STRUCTURE, ring: false, surface: skin });
  };
  const h = p.width / 2;
  const corners: [number, number][] = [[h, 0], [-h, 0], [-h, -p.width], [h, -p.width]];
  const ring: number[][] = [];
  for (let k = 0; k <= p.bays; k++) {
    const y = (lo * k) / p.bays;
    ring.push(corners.map(([x, z]) => node(x, y, z)));
  }
  for (let k = 0; k <= p.bays; k++) {
    const r = ring[k]!;
    for (let j = 0; j < 4; j++) beam(r[j]!, r[(j + 1) % 4]!);
    beam(r[0]!, r[2]!);
    beam(r[1]!, r[3]!);
    if (k === 0) continue;
    const q = ring[k - 1]!;
    for (let j = 0; j < 4; j++) {
      beam(q[j]!, r[j]!, true);
      beam(q[j]!, r[(j + 1) % 4]!);
      beam(q[(j + 1) % 4]!, r[j]!);
    }
  }
  // The head: a box from `lo` to `hi`, its front face (z = 0) wider than the column.
  const w = p.headHalfWidth;
  const headCorners: [number, number][] = [[w, 0], [-w, 0], [-w, -p.width], [w, -p.width]];
  const low = headCorners.map(([x, z]) => node(x, lo, z));
  const high = headCorners.map(([x, z]) => node(x, hi, z));
  for (let j = 0; j < 4; j++) {
    beam(low[j]!, low[(j + 1) % 4]!, true);
    beam(high[j]!, high[(j + 1) % 4]!, true);
    beam(low[j]!, high[j]!, true);
    beam(low[j]!, high[(j + 1) % 4]!);
    beam(low[(j + 1) % 4]!, high[j]!);
  }
  beam(low[0]!, low[2]!);
  beam(low[1]!, low[3]!);
  beam(high[0]!, high[2]!);
  beam(high[1]!, high[3]!);
  // The column's top ring is on the head's floor: tie it to the head's low corners.
  const top = ring[p.bays]!;
  // The low ring alone lies in the top ring's plane, which gives the box no stiffness against tipping
  // (a flat fan of ties); the same ties to the high ring lift the box out of that plane.
  for (let j = 0; j < 4; j++) {
    for (const i of low) beam(top[j]!, i, true);
    for (const i of high) beam(top[j]!, i, true);
  }
  const axle = (x: number): [number, number] => [node(x, lo, 0), node(x, hi, 0)];
  const [la, lb] = axle(p.armGap);
  const [ra, rb] = axle(-p.armGap);
  for (const n of [la, lb, ra, rb]) for (const i of [...low, ...high]) beam(n, i, true);
  beam(la, lb, true);
  beam(ra, rb, true);
  part.axles = [
    { id: 'hingeL', a: la, b: lb, ref: low[0]! },
    { id: 'hingeR', a: rb, b: ra, ref: low[1]! },
  ];
  distributeMass(part, p.mass);
  return part;
}

export interface CatchArmParams {
  /** Length of the arm along z from its hinge axle, in metres. */
  length: number;
  /** Width outboard of the hinge axle (x), in metres. */
  width: number;
  /** Height of the arm and length of its hinge axle (y), in metres: the tower's hinge span. */
  height: number;
  /** How far the rail's floor lies below the rail lips, in metres. */
  trough: number;
  /** Bays along the arm. */
  bays: number;
  /** Collision radius of the rail's three lines in metres. */
  railRadius: number;
  material: MaterialId;
  /** Section area of the chords (the lips, the floor line and the hinge edge), m^2. */
  memberArea: number;
  /** Section area of the webs (stations' struts and faces' diagonals), m^2; the chord area when left out. */
  webArea?: number;
  mass: number;
  nodeRadius?: number;
  /** 1 builds the arm upside down (width toward -x and the hinge axle written top to bottom, for the arm on `hingeR`, which is written top to bottom: a part is only turned, never mirrored, so the right arm needs its own mirrored build to land trough up). */
  inverted?: number;
}

/**
 * A catch arm, live nodes and beams (14.8 reopened): it carries the booster as a truss and can bend or yield. Each station (`bays + 1` of them, 0 at the hinge) has five
 * nodes: 0 bottom inboard, 1 top inboard (a rail lip), 2 bottom outboard, 3 top outboard (the other
 * lip), 4 the trough floor between the lips and `trough` below them. The three top lines are surface
 * rails of radius `railRadius`. Port `hinge`: nodes 0 to 1 (up the inboard edge), reference 3.
 */
export function catchArm(p: CatchArmParams): Part {
  requirePositive('a catch arm length', p.length);
  requirePositive('a catch arm width', p.width);
  requirePositive('a catch arm height', p.height);
  requirePositive('a catch arm trough', p.trough);
  requirePositive('a catch arm rail radius', p.railRadius);
  requirePositive('a catch arm member area', p.memberArea);
  requirePositive('a catch arm mass', p.mass);
  if (!(Number.isInteger(p.bays) && p.bays >= 1)) throw new Error(`a catch arm has a whole number of bays, at least 1, not ${p.bays}`);
  const radius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a catch arm node radius', radius);
  const part = emptyPart('catcharm');
  part.segments.push({ neverLive: false });
  const hh = p.height / 2;
  for (let k = 0; k <= p.bays; k++) {
    const z = (p.length * k) / p.bays;
    const at = (x: number, y: number, rail: boolean): void => {
      part.nodes.push({ x: p.inverted ? -x : x, y, z, mass: 0, radius: rail ? p.railRadius : radius, segment: 0, surface: rail });
    };
    at(0, -hh, false);
    at(0, hh, true);
    at(p.width, -hh, false);
    at(p.width, hh, true);
    at(p.width / 2, hh - p.trough, true);
  }
  const id = (k: number, j: number): number => 5 * k + j;
  const webArea = p.webArea ?? p.memberArea;
  const beam = (a: number, b: number, surface = false, chord = false): void => {
    part.beams.push({ a, b, material: p.material, area: chord ? p.memberArea : webArea, zeta: ZETA_STRUCTURE, ring: false, surface });
  };
  for (let k = 0; k <= p.bays; k++) {
    beam(id(k, 0), id(k, 1), false, true);
    beam(id(k, 2), id(k, 3));
    beam(id(k, 0), id(k, 2));
    beam(id(k, 1), id(k, 3));
    beam(id(k, 0), id(k, 3));
    beam(id(k, 1), id(k, 2));
    beam(id(k, 4), id(k, 1));
    beam(id(k, 4), id(k, 3));
    beam(id(k, 4), id(k, 0));
    beam(id(k, 4), id(k, 2));
    if (k === 0) continue;
    for (let j = 0; j < 5; j++) beam(id(k - 1, j), id(k, j), j === 1 || j === 3 || j === 4, true);
    // Faces: inboard, outboard, bottom and top, crossed once each way.
    for (const [a, b] of [[0, 1], [2, 3], [0, 2], [1, 3]] as const) {
      beam(id(k - 1, a), id(k, b));
      beam(id(k - 1, b), id(k, a));
    }
  }
  part.axles = [p.inverted ? { id: 'hinge', a: 1, b: 0, ref: 3 } : { id: 'hinge', a: 0, b: 1, ref: 3 }];
  distributeMass(part, p.mass);
  return part;
}

export interface CatchPinParams {
  /** The wall quad's own width (along the tangent, z) and height (along the wall's axis, y), in metres. */
  mountWidth: number;
  mountHeight: number;
  /** How far the pin stands out from the wall, in metres. */
  offset: number;
  /** Half the distance between the two tip nodes along z, in metres. */
  tip: number;
  /** Collision radius of the tip nodes in metres. */
  tipRadius: number;
  material: MaterialId;
  memberArea: number;
  mass: number;
  nodeRadius?: number;
}

/**
 * A pin, live nodes and beams: a stub truss on the booster's wall that can bend, yield or tear off. Nodes: the patch corners 0 to 3 (low-low, low-high, high-high,
 * high-low; first sign along y, second along z), the tip nodes 4 (z low) and 5 (z high) at `offset`.
 * Port: the patch `mount`.
 */
export function catchPin(p: CatchPinParams): Part {
  requirePositive('a catch pin mount width', p.mountWidth);
  requirePositive('a catch pin mount height', p.mountHeight);
  requirePositive('a catch pin offset', p.offset);
  requirePositive('a catch pin tip', p.tip);
  requirePositive('a catch pin tip radius', p.tipRadius);
  requirePositive('a catch pin member area', p.memberArea);
  requirePositive('a catch pin mass', p.mass);
  const radius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a catch pin node radius', radius);
  const part = emptyPart('catchpin');
  part.segments.push({ neverLive: false });
  for (const [first, second] of [[-1, -1], [-1, 1], [1, 1], [1, -1]] as const) {
    part.nodes.push({ x: 0, y: (first * p.mountHeight) / 2, z: (second * p.mountWidth) / 2, mass: 0, radius, segment: 0, surface: false });
  }
  for (const s of [-1, 1]) part.nodes.push({ x: p.offset, y: 0, z: s * p.tip, mass: 0, radius: p.tipRadius, segment: 0, surface: true });
  // A spine node above the tips: with it the pin's own nodes are not collinear, so it has an inertia.
  part.nodes.push({ x: p.offset, y: p.mountHeight / 4, z: 0, mass: 0, radius, segment: 0, surface: false });
  const beam = (a: number, b: number, surface = false): void => {
    part.beams.push({ a, b, material: p.material, area: p.memberArea, zeta: ZETA_STRUCTURE, ring: false, surface });
  };
  for (const [a, b] of [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2], [1, 3]] as const) beam(a, b);
  for (let k = 0; k < 4; k++) {
    beam(4, k);
    beam(5, k);
    beam(6, k);
  }
  beam(4, 5, true);
  beam(6, 4);
  beam(6, 5);
  part.patches.push({ id: 'mount', nodes: [0, 1, 3, 2] });
  distributeMass(part, p.mass);
  return part;
}
