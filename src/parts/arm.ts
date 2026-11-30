/**
 * Purpose: the small robotic parts (plan 014, phase 14.6): `armlink`, a rigid block with a hinge
 * pin pair at each end, and `rotorhub`, a rigid hub with four blades and one shaft; `armFragment`
 * chains links into an arm (a base and one link per hinge) with a servo action on each hinge.
 * Value: an arm, a gimbal or a propeller is a handful of blocks joined by hinges in a craft file, and
 * the host works them by name (and holds them with the joint lock), with no joint wired by hand.
 *
 * Frames. A link runs along +x from its base pins (x = 0) to its tip pins (x = `length`); both pin
 * pairs lie along z, and the reference of each port is a node on the top edge (+y), so a chain of
 * links joined at clock 0 lies straight and a hinge's angle of zero is the straight arm. The hub's
 * shaft runs along z through its centre; its blades lie in the plane z = 0.
 *
 * Only `+ − × ÷` and `sqrt` appear in the maths (see `shared.ts`).
 */

import type { ActionTarget, CraftAction } from './actions.ts';
import type { AssemblyJoin } from './assemble.ts';
import type { CraftFile, CraftPartSpec } from './craft-file.ts';
import type { MaterialId } from './material.ts';
import { ZETA_STRUCTURE, emptyPart, type Part } from './part.ts';
import { DEFAULT_NODE_RADIUS, distributeMass, requirePositive } from './shared.ts';

export interface ArmLinkParams {
  /** Distance between the pin pairs along x in metres. */
  length: number;
  /** Distance between the two pins of a pair along z, and the height of the top edge, in metres. */
  width: number;
  height: number;
  /** Height of the pin line above the part's lowest nodes (default 0): above zero the part stands on four feet. */
  rise?: number;
  material: MaterialId;
  memberArea: number;
  mass: number;
  nodeRadius?: number;
}

/**
 * Nodes: base pins 0 (z low) and 1 (z high), tip pins 2 and 3, the base top 4 and the tip top 5.
 * Ports: `base` (pins 0 to 1, reference 4) and `tip` (pins 2 to 3, reference 5). One never-live body.
 */
export function armLink(p: ArmLinkParams): Part {
  requirePositive('an arm link length', p.length);
  requirePositive('an arm link width', p.width);
  requirePositive('an arm link height', p.height);
  requirePositive('an arm link member area', p.memberArea);
  requirePositive('an arm link mass', p.mass);
  const radius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('an arm link node radius', radius);
  const part = emptyPart('armlink');
  part.segments.push({ neverLive: true });
  const h = p.width / 2;
  const node = (x: number, y: number, z: number): void => {
    part.nodes.push({ x, y, z, mass: 0, radius, segment: 0, surface: false });
  };
  const rise = p.rise ?? 0;
  node(0, rise, -h);
  node(0, rise, h);
  node(p.length, rise, -h);
  node(p.length, rise, h);
  node(0, rise + p.height, 0);
  node(p.length, rise + p.height, 0);
  const pairs: [number, number][] = [[0, 1], [2, 3], [0, 2], [1, 3], [0, 3], [1, 2], [4, 0], [4, 1], [5, 2], [5, 3], [4, 5], [4, 2], [5, 0], [4, 3], [5, 1]];
  if (rise > 0) {
    // Four feet under the pins (nodes 6 to 9), braced to them and to each other.
    node(0, 0, -h);
    node(0, 0, h);
    node(p.length, 0, -h);
    node(p.length, 0, h);
    for (let i = 0; i < 4; i++) pairs.push([6 + i, i]);
    pairs.push([6, 7], [8, 9], [6, 8], [7, 9], [6, 9], [7, 8], [6, 2], [7, 3], [8, 0], [9, 1], [6, 1], [7, 0], [8, 3], [9, 2], [6, 4], [8, 5], [7, 4], [9, 5]);
  }
  for (const [a, b] of pairs) {
    part.beams.push({ a, b, material: p.material, area: p.memberArea, zeta: ZETA_STRUCTURE, ring: false, surface: false });
  }
  part.axles = [
    { id: 'base', a: 0, b: 1, ref: 4 },
    { id: 'tip', a: 2, b: 3, ref: 5 },
  ];
  distributeMass(part, p.mass);
  return part;
}

export interface RotorHubParams {
  /** Blade length from the shaft in metres, and the distance between the shaft's two pins along z. */
  radius: number;
  width: number;
  material: MaterialId;
  memberArea: number;
  mass: number;
  nodeRadius?: number;
}

/**
 * Nodes: shaft pins 0 (z low) and 1 (z high), blade tips 2 (+x), 3 (-x), 4 (+y) and 5 (-y).
 * Port: `shaft` (pins 0 to 1, reference 2). One never-live body.
 */
export function rotorHub(p: RotorHubParams): Part {
  requirePositive('a rotor hub radius', p.radius);
  requirePositive('a rotor hub width', p.width);
  requirePositive('a rotor hub member area', p.memberArea);
  requirePositive('a rotor hub mass', p.mass);
  const radius = p.nodeRadius ?? DEFAULT_NODE_RADIUS;
  requirePositive('a rotor hub node radius', radius);
  const part = emptyPart('rotorhub');
  part.segments.push({ neverLive: true });
  const h = p.width / 2;
  const node = (x: number, y: number, z: number): void => {
    part.nodes.push({ x, y, z, mass: 0, radius, segment: 0, surface: false });
  };
  node(0, 0, -h);
  node(0, 0, h);
  node(p.radius, 0, 0);
  node(-p.radius, 0, 0);
  node(0, p.radius, 0);
  node(0, -p.radius, 0);
  for (const [a, b] of [[0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [1, 2], [1, 3], [1, 4], [1, 5], [2, 4], [4, 3], [3, 5], [5, 2]] as const) {
    part.beams.push({ a, b, material: p.material, area: p.memberArea, zeta: ZETA_STRUCTURE, ring: false, surface: false });
  }
  part.axles = [{ id: 'shaft', a: 0, b: 1, ref: 2 }];
  distributeMass(part, p.mass);
  return part;
}

export interface ArmSpec {
  /** Part ids are `<id>Base` and `<id>Link<i>`, the joint of link i is the hinge between it and the one before. */
  id: string;
  /** The base block: length, mass in kilograms (heavy: it stands on the ground). */
  base: { length: number; mass: number };
  /** One entry per hinge: the link's length and mass. */
  links: readonly { length: number; mass: number }[];
  /** Section of every block in metres (width along z, height up). */
  width: number;
  height: number;
  /** The base block's height (default `height`): a tall one holds the arm clear of the ground. */
  baseHeight?: number;
  /** How high the base holds the arm's pin line above the ground (default 0). */
  rise?: number;
  material?: MaterialId;
  memberArea?: number;
  /** Hinge limits in radians (default ±3), the servos' slew rate in rad/s and torque cap per hinge in N·m. */
  limit?: number;
  rate: number;
  caps: readonly number[];
  /** The names of the actions, one per hinge (default `joint0`, `joint1`, ...). */
  names?: readonly string[];
}

export interface ArmFragment {
  parts: CraftPartSpec[];
  joins: AssemblyJoin[];
  /** The part ids of the base and the links in order, and the actions (a servo each: the value is the hinge angle in radians). */
  root: string;
  links: string[];
  actions: CraftAction[];
}

export function armFragment(s: ArmSpec): ArmFragment {
  if (s.caps.length !== s.links.length) throw new Error(`an arm of ${s.links.length} hinges needs ${s.links.length} torque caps, not ${s.caps.length}`);
  const material = s.material ?? 'aluminium';
  const area = s.memberArea ?? 1e-4;
  const limit = s.limit ?? 3;
  const root = `${s.id}Base`;
  const link = (id: string, length: number, mass: number, height: number = s.height, rise = 0): CraftPartSpec => ({ id, type: 'armlink', params: { length, width: s.width, height, rise, material, memberArea: area, mass } });
  const parts: CraftPartSpec[] = [link(root, s.base.length, s.base.mass, s.baseHeight, s.rise)];
  const joins: AssemblyJoin[] = [];
  const links: string[] = [];
  const actions: CraftAction[] = [];
  let parent = root;
  for (const [i, l] of s.links.entries()) {
    const id = `${s.id}Link${i}`;
    parts.push(link(id, l.length, l.mass));
    joins.push({ child: id, childPort: 'base', parent, parentPort: 'tip', clock: 0, hinge: { min: -limit, max: limit } });
    const target: ActionTarget = { joint: id, mode: 'servo', scale: 1, rate: s.rate, cap: s.caps[i]! };
    actions.push({ name: s.names?.[i] ?? `joint${i}`, targets: [target] });
    links.push(id);
    parent = id;
  }
  return { parts, joins, root, links, actions };
}

/** An arm standing at `place` on its base with a payload block (an `armlink`, `payload` kg) fixed on the last link's tip by a hinge held at zero. */
export function armCraftFile(s: ArmSpec, place: { x: number; y: number; z: number }, payload: { mass: number; length: number }): CraftFile {
  const f = armFragment(s);
  const last = f.links[f.links.length - 1]!;
  const block: CraftPartSpec = { id: `${s.id}Block`, type: 'armlink', params: { length: payload.length, width: s.width, height: s.height, material: s.material ?? 'aluminium', memberArea: s.memberArea ?? 1e-4, mass: payload.mass } };
  return {
    root: f.root,
    place: { ...place, yaw: 0 },
    parts: [...f.parts, block],
    joins: [...f.joins, { child: block.id, childPort: 'base', parent: last, parentPort: 'tip', clock: 0, hinge: { min: 0, max: 0 } }],
    actions: f.actions,
  };
}
