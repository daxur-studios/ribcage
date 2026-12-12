/**
 * Purpose: the custom part (plan 018, phase 18.5): a part whose skeleton is data instead of a
 * generator. A converter from a CAD model writes the points (named nodes with their masses), the
 * members between them, the weld rings and mount patches it joins by, the air elements and the
 * surface quads, and the engine builds it with the same compiler and the same refusals as a
 * generated part.
 * Value: a part nobody wrote a generator for (a grid fin, a bracket, a fairing) can enter a craft
 * file, and a bad export is refused with a reason before the core ever sees it, never as a beam that
 * breaks seconds into a flight.
 *
 * Params, in the order a file writes them:
 * - `material`: the members' material unless a member names its own.
 * - `points`: each `{id, at: [x, y, z], mass, radius?, segment?, surface?}`; the order is the node
 *   order. Metres in the part's own frame (y up), kilograms, radius default 0.05 m, segment default
 *   0, surface default false.
 * - `members`: each `{a, b, area, material?, zeta?, surface?}` naming two points; square metres,
 *   damping ratio default `ZETA_STRUCTURE`.
 * - `rings` (optional): each `{id, points}`, a ring count of points in order round the ring; its
 *   centre, axis and radius are computed and checked (flat, round and evenly spaced to 1 mm).
 * - `patches` (optional): each `{id, points}`, four points: two side by side, then the two beside
 *   them on the next row, as a generator's wall quad.
 * - `aero` (optional): each `{kind, segment, coef, nodes, frame, control?}`, `kind` one of
 *   `station`, `strip` or `plate` with the core's five coefficients (`aero.ts`), `nodes` each
 *   `{point, weight}`, `frame` points (two or four for a station, four for a strip or a plate).
 *   A segment with no element gets the bounding-cylinder fallback, as every part does.
 * - `quads` (optional): surface quads of four points, measured by the gap rule.
 * - `thrusters` (optional; plan 023, phase 23.2): each a tail point, a head point and a maximum
 *   thrust in newtons, pushing along tail to head as an engine's does. Thruster `k` of the part is
 *   its `k`-th in the craft's list among its own; the throttle starts at zero.
 *
 * Refusals: a point named twice or not at all, a member of no length or named twice, a point no
 * member reaches, a ring or patch out of shape, a segment with no point, points lighter than their
 * members, and anything the part budget refuses (substeps, node mass ratio, aero rate, buoyancy,
 * the gap rule). No seams (a custom part's segments are cut where the file says), no skin panels,
 * no hull: those stay with the generators until a part needs them from data.
 */

import { AERO_PLATE, AERO_STATION, AERO_STRIP } from './aero.ts';
import { MATERIALS, type MaterialId } from './material.ts';
import { emptyPart, partBudget, ZETA_STRUCTURE, type AeroElement, type Part, type V3 } from './part.ts';
import { isRingCount, RING_COUNTS } from './shared.ts';

export interface CustomPoint {
  id: string;
  at: V3;
  mass: number;
  radius?: number;
  segment?: number;
  surface?: boolean;
}

export interface CustomMember {
  a: string;
  b: string;
  area: number;
  material?: MaterialId;
  zeta?: number;
  surface?: boolean;
}

export interface CustomRing {
  id: string;
  points: string[];
}

export interface CustomPatch {
  id: string;
  points: [string, string, string, string];
}

export type CustomAeroKind = 'station' | 'strip' | 'plate';
export type CustomControl = 'aileron' | 'elevator' | 'rudder' | 'flap';

export interface CustomAero {
  kind: CustomAeroKind;
  segment: number;
  coef: [number, number, number, number, number];
  nodes: { point: string; weight: number }[];
  frame: string[];
  control?: CustomControl;
}

export interface CustomThruster {
  tail: string;
  head: string;
  maxThrust: number;
}

export interface CustomParams {
  material: MaterialId;
  points: CustomPoint[];
  members: CustomMember[];
  rings?: CustomRing[];
  patches?: CustomPatch[];
  aero?: CustomAero[];
  quads?: [string, string, string, string][];
  thrusters?: CustomThruster[];
}

/** How far a ring or patch point may stray from its plane, or a ring point from its circle and spacing, in metres. */
export const CUSTOM_SHAPE_TOLERANCE = 1e-3;
const DEFAULT_RADIUS = 0.05;
const KINDS: Readonly<Record<CustomAeroKind, number>> = { station: AERO_STATION, strip: AERO_STRIP, plate: AERO_PLATE };
const CONTROLS: readonly CustomControl[] = ['aileron', 'elevator', 'rudder', 'flap'];

/** The key order of each object in a custom part's params, as a file writes them. */
export const CUSTOM_KEYS = {
  params: ['material', 'points', 'members', 'rings', 'patches', 'aero', 'quads', 'thrusters'],
  point: ['id', 'at', 'mass', 'radius', 'segment', 'surface'],
  member: ['a', 'b', 'area', 'material', 'zeta', 'surface'],
  ring: ['id', 'points'],
  patch: ['id', 'points'],
  aero: ['kind', 'segment', 'coef', 'nodes', 'frame', 'control'],
  weight: ['point', 'weight'],
  thruster: ['tail', 'head', 'maxThrust'],
} as const;

/** The reader's way to refuse: a code the craft file knows and a sentence. */
export type Refuse = (code: 'shape' | 'missing-field' | 'unknown-field' | 'bad-value', message: string) => never;

type Raw = Record<string, unknown>;

function show(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return 'a list';
  if (v === null) return 'null';
  return typeof v === 'object' ? 'an object' : String(v);
}

/**
 * Reads a custom part's params from a parsed file: checks every key and value type and returns them
 * in canonical key order (optional keys left out stay out). Whether the points, members, rings and
 * patches make a sound part is `customPart`'s to check.
 */
export function readCustomParams(raw: unknown, where: string, refuse: Refuse): CustomParams {
  const obj = (v: unknown, keys: readonly string[], required: readonly string[], at: string): Raw => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) refuse('shape', `${at} must be an object, not ${show(v)}`);
    const o = v as Raw;
    for (const k of Object.keys(o)) if (!keys.includes(k)) refuse('unknown-field', `${at} has a field "${k}" that this version does not know`);
    for (const k of required) if (o[k] === undefined) refuse('missing-field', `${at} is missing "${k}"`);
    return o;
  };
  const list = (v: unknown, at: string): unknown[] => {
    if (!Array.isArray(v)) refuse('shape', `${at} must be a list, not ${show(v)}`);
    return v as unknown[];
  };
  const num = (v: unknown, at: string): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) refuse('bad-value', `${at} must be a finite number, not ${show(v)}`);
    return v as number;
  };
  const name = (v: unknown, at: string): string => {
    if (typeof v !== 'string' || v.length === 0) refuse('bad-value', `${at} must be a non-empty text, not ${show(v)}`);
    return v as string;
  };
  const flag = (v: unknown, at: string): boolean => {
    if (typeof v !== 'boolean') refuse('bad-value', `${at} must be true or false, not ${show(v)}`);
    return v as boolean;
  };
  const mat = (v: unknown, at: string): MaterialId => {
    if (typeof v !== 'string' || !Object.hasOwn(MATERIALS, v)) refuse('bad-value', `${at} must be one of ${Object.keys(MATERIALS).join(', ')}, not ${show(v)}`);
    return v as MaterialId;
  };
  const names = (v: unknown, at: string): string[] => list(v, at).map((x, i) => name(x, `${at}[${i}]`));
  const four = (v: unknown, at: string): [string, string, string, string] => {
    const n = names(v, at);
    if (n.length !== 4) refuse('shape', `${at} must name four points, not ${n.length}`);
    return n as [string, string, string, string];
  };

  const p = obj(raw, CUSTOM_KEYS.params, ['material', 'points', 'members'], where);
  const out: CustomParams = { material: mat(p.material, `${where}.material`), points: [], members: [] };
  out.points = list(p.points, `${where}.points`).map((x, i): CustomPoint => {
    const at = `${where}.points[${i}]`;
    const o = obj(x, CUSTOM_KEYS.point, ['id', 'at', 'mass'], at);
    const xyz = list(o.at, `${at}.at`);
    if (xyz.length !== 3) refuse('shape', `${at}.at must be three numbers, not ${xyz.length}`);
    const point: CustomPoint = { id: name(o.id, `${at}.id`), at: [num(xyz[0], `${at}.at[0]`), num(xyz[1], `${at}.at[1]`), num(xyz[2], `${at}.at[2]`)], mass: num(o.mass, `${at}.mass`) };
    if (o.radius !== undefined) point.radius = num(o.radius, `${at}.radius`);
    if (o.segment !== undefined) point.segment = num(o.segment, `${at}.segment`);
    if (o.surface !== undefined) point.surface = flag(o.surface, `${at}.surface`);
    return point;
  });
  out.members = list(p.members, `${where}.members`).map((x, i): CustomMember => {
    const at = `${where}.members[${i}]`;
    const o = obj(x, CUSTOM_KEYS.member, ['a', 'b', 'area'], at);
    const m: CustomMember = { a: name(o.a, `${at}.a`), b: name(o.b, `${at}.b`), area: num(o.area, `${at}.area`) };
    if (o.material !== undefined) m.material = mat(o.material, `${at}.material`);
    if (o.zeta !== undefined) m.zeta = num(o.zeta, `${at}.zeta`);
    if (o.surface !== undefined) m.surface = flag(o.surface, `${at}.surface`);
    return m;
  });
  if (p.rings !== undefined) {
    out.rings = list(p.rings, `${where}.rings`).map((x, i): CustomRing => {
      const at = `${where}.rings[${i}]`;
      const o = obj(x, CUSTOM_KEYS.ring, CUSTOM_KEYS.ring, at);
      return { id: name(o.id, `${at}.id`), points: names(o.points, `${at}.points`) };
    });
  }
  if (p.patches !== undefined) {
    out.patches = list(p.patches, `${where}.patches`).map((x, i): CustomPatch => {
      const at = `${where}.patches[${i}]`;
      const o = obj(x, CUSTOM_KEYS.patch, CUSTOM_KEYS.patch, at);
      return { id: name(o.id, `${at}.id`), points: four(o.points, `${at}.points`) };
    });
  }
  if (p.aero !== undefined) {
    out.aero = list(p.aero, `${where}.aero`).map((x, i): CustomAero => {
      const at = `${where}.aero[${i}]`;
      const o = obj(x, CUSTOM_KEYS.aero, ['kind', 'segment', 'coef', 'nodes', 'frame'], at);
      if (typeof o.kind !== 'string' || !Object.hasOwn(KINDS, o.kind)) refuse('bad-value', `${at}.kind must be one of ${Object.keys(KINDS).join(', ')}, not ${show(o.kind)}`);
      const coef = list(o.coef, `${at}.coef`);
      if (coef.length !== 5) refuse('shape', `${at}.coef must be five numbers, not ${coef.length}`);
      const e: CustomAero = {
        kind: o.kind as CustomAeroKind,
        segment: num(o.segment, `${at}.segment`),
        coef: coef.map((c, k) => num(c, `${at}.coef[${k}]`)) as CustomAero['coef'],
        nodes: list(o.nodes, `${at}.nodes`).map((w, k) => {
          const wo = obj(w, CUSTOM_KEYS.weight, CUSTOM_KEYS.weight, `${at}.nodes[${k}]`);
          return { point: name(wo.point, `${at}.nodes[${k}].point`), weight: num(wo.weight, `${at}.nodes[${k}].weight`) };
        }),
        frame: names(o.frame, `${at}.frame`),
      };
      if (o.control !== undefined) {
        if (typeof o.control !== 'string' || !CONTROLS.includes(o.control as CustomControl)) refuse('bad-value', `${at}.control must be one of ${CONTROLS.join(', ')}, not ${show(o.control)}`);
        e.control = o.control as CustomControl;
      }
      return e;
    });
  }
  if (p.quads !== undefined) out.quads = list(p.quads, `${where}.quads`).map((q, i) => four(q, `${where}.quads[${i}]`));
  if (p.thrusters !== undefined) {
    out.thrusters = list(p.thrusters, `${where}.thrusters`).map((x, i): CustomThruster => {
      const at = `${where}.thrusters[${i}]`;
      const o = obj(x, CUSTOM_KEYS.thruster, CUSTOM_KEYS.thruster, at);
      return { tail: name(o.tail, `${at}.tail`), head: name(o.head, `${at}.head`), maxThrust: num(o.maxThrust, `${at}.maxThrust`) };
    });
  }
  return out;
}

const sub = (p: V3, q: V3): V3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const add = (p: V3, q: V3): V3 => [p[0] + q[0], p[1] + q[1], p[2] + q[2]];
const dot = (p: V3, q: V3): number => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const cross = (p: V3, q: V3): V3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
const len = (p: V3): number => Math.sqrt(dot(p, p));
const scale = (p: V3, s: number): V3 => [p[0] * s, p[1] * s, p[2] * s];

/**
 * Builds a custom part from its params, or refuses with a reason (an `Error`, which a craft file
 * reports as a bad part). The node order is the point order; the members become beams in order.
 */
export function customPart(p: CustomParams): Part {
  const part = emptyPart('custom');
  const index = new Map<string, number>();
  const tol = CUSTOM_SHAPE_TOLERANCE;
  if (p.points.length < 2) throw new Error(`a custom part needs at least two points, not ${p.points.length}`);
  for (const [i, pt] of p.points.entries()) {
    if (index.has(pt.id)) throw new Error(`point "${pt.id}" is named twice`);
    index.set(pt.id, i);
    if (!(pt.mass > 0)) throw new Error(`point "${pt.id}" has mass ${pt.mass} kg; every point needs a mass above zero`);
    const radius = pt.radius ?? DEFAULT_RADIUS;
    if (!(radius > 0)) throw new Error(`point "${pt.id}" has radius ${radius} m; it must be above zero`);
    const segment = pt.segment ?? 0;
    if (!Number.isInteger(segment) || segment < 0) throw new Error(`point "${pt.id}" is in segment ${segment}; a segment is a whole number from 0`);
    part.nodes.push({ x: pt.at[0], y: pt.at[1], z: pt.at[2], mass: pt.mass, radius, segment, surface: pt.surface ?? false });
  }
  const at = (i: number): V3 => {
    const n = part.nodes[i]!;
    return [n.x, n.y, n.z];
  };
  const point = (id: string, what: string): number => {
    const i = index.get(id);
    if (i === undefined) throw new Error(`${what} names point "${id}", which the part does not have`);
    return i;
  };
  const distinct = (ids: readonly number[], what: string): void => {
    if (new Set(ids).size !== ids.length) throw new Error(`${what} names a point twice`);
  };

  const segments = 1 + Math.max(...part.nodes.map((n) => n.segment));
  for (let s = 0; s < segments; s++) {
    if (!part.nodes.some((n) => n.segment === s)) throw new Error(`segment ${s} has no point; segments are numbered from 0 with none left out`);
    part.segments.push({ neverLive: false });
  }

  // Members, and their own mass, which the points must carry.
  const pairs = new Set<string>();
  let own = 0;
  const links: number[][] = part.nodes.map(() => []);
  for (const [k, m] of p.members.entries()) {
    const what = `member ${k} (${m.a} to ${m.b})`;
    const a = point(m.a, what);
    const b = point(m.b, what);
    if (a === b) throw new Error(`${what} joins a point to itself`);
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (pairs.has(key)) throw new Error(`${what} is a second member between the same two points`);
    pairs.add(key);
    const length = len(sub(at(b), at(a)));
    if (!(length > tol)) throw new Error(`${what} is ${length} m long; its ends must be more than ${tol} m apart`);
    if (!(m.area > 0)) throw new Error(`${what} has area ${m.area} m^2; it must be above zero`);
    const zeta = m.zeta ?? ZETA_STRUCTURE;
    if (!(zeta >= 0 && zeta <= 1)) throw new Error(`${what} has damping ratio ${zeta}; it must be from 0 to 1`);
    const material = m.material ?? p.material;
    own += MATERIALS[material].density * m.area * length;
    part.beams.push({ a, b, material, area: m.area, zeta, ring: false, surface: m.surface ?? false });
    links[a]!.push(b);
    links[b]!.push(a);
  }
  const reached = new Set<number>([0]);
  const queue = [0];
  while (queue.length > 0) for (const j of links[queue.pop()!]!) if (!reached.has(j)) (reached.add(j), queue.push(j));
  for (const [i, pt] of p.points.entries()) if (!reached.has(i)) throw new Error(`point "${pt.id}" is not joined to point "${p.points[0]!.id}" by any chain of members; a part is one piece`);
  const total = part.nodes.reduce((s, n) => s + n.mass, 0);
  if (total < own) throw new Error(`the points weigh ${total} kg, less than their members' own ${own} kg`);

  // Ports. The ring axis points away from the part's middle, as a generator's does.
  const ports = new Set<string>();
  const port = (id: string, what: string): void => {
    if (ports.has(id)) throw new Error(`${what} "${id}" has the id of another ring or patch`);
    ports.add(id);
  };
  let middle: V3 = [0, 0, 0];
  for (let i = 0; i < part.nodes.length; i++) middle = add(middle, at(i));
  middle = scale(middle, 1 / part.nodes.length);
  for (const r of p.rings ?? []) {
    const what = `ring "${r.id}"`;
    port(r.id, 'ring');
    const ids = r.points.map((id) => point(id, what));
    distinct(ids, what);
    if (!isRingCount(ids.length)) throw new Error(`${what} has ${ids.length} points; a ring has one of ${RING_COUNTS.join(', ')}`);
    const pts = ids.map(at);
    let centre: V3 = [0, 0, 0];
    for (const q of pts) centre = add(centre, q);
    centre = scale(centre, 1 / pts.length);
    // Newell's normal: the ring's winding gives its sign.
    let normal: V3 = [0, 0, 0];
    for (let k = 0; k < pts.length; k++) normal = add(normal, cross(sub(pts[k]!, centre), sub(pts[(k + 1) % pts.length]!, centre)));
    const nl = len(normal);
    if (!(nl > 0)) throw new Error(`${what} has no plane: its points are in a line`);
    const n = scale(normal, 1 / nl);
    const radius = len(sub(pts[0]!, centre));
    const step = (2 * Math.PI) / pts.length;
    for (const [k, q] of pts.entries()) {
      const d = sub(q, centre);
      if (Math.abs(dot(d, n)) > tol) throw new Error(`${what} is not flat: point "${r.points[k]}" is ${Math.abs(dot(d, n))} m off its plane`);
      if (Math.abs(len(d) - radius) > tol) throw new Error(`${what} is not round: point "${r.points[k]}" is ${len(d)} m from the centre, point "${r.points[0]}" ${radius} m`);
      const next = sub(pts[(k + 1) % pts.length]!, centre);
      const angle = Math.atan2(dot(cross(d, next), n), dot(d, next));
      if (Math.abs(angle - step) * radius > tol) throw new Error(`${what} is not evenly spaced in order round the ring: points "${r.points[k]}" and "${r.points[(k + 1) % pts.length]}" are ${(angle * 180) / Math.PI} degrees apart, not ${360 / pts.length}`);
    }
    const axis = dot(sub(centre, middle), n) < 0 ? scale(n, -1) : n;
    part.rings.push({ id: r.id, nodes: ids, centre, axis: [axis[0] + 0, axis[1] + 0, axis[2] + 0], radius });
  }
  for (const q of p.patches ?? []) {
    const what = `patch "${q.id}"`;
    port(q.id, 'patch');
    const ids = q.points.map((id) => point(id, what)) as [number, number, number, number];
    distinct(ids, what);
    const [a, b, c, d] = ids.map(at) as [V3, V3, V3, V3];
    const tangent = add(sub(b, a), sub(d, c));
    const up = add(sub(c, a), sub(d, b));
    const normal = cross(tangent, up);
    if (!(len(tangent) > tol) || !(len(normal) > tol * len(tangent))) throw new Error(`${what} is not a quad: its points must be two side by side, then the two beside them on the next row`);
    const nu = scale(normal, 1 / len(normal));
    const centre = scale(add(add(a, b), add(c, d)), 0.25);
    for (const [k, v] of [a, b, c, d].entries()) {
      if (Math.abs(dot(sub(v, centre), nu)) > tol) throw new Error(`${what} is not flat: point "${q.points[k]}" is ${Math.abs(dot(sub(v, centre), nu))} m off its plane`);
    }
    part.patches.push({ id: q.id, nodes: ids });
  }

  for (const [k, e] of (p.aero ?? []).entries()) {
    const what = `air element ${k} (${e.kind})`;
    if (!Number.isInteger(e.segment) || e.segment < 0 || e.segment >= segments) throw new Error(`${what} is in segment ${e.segment}; the part has segments 0 to ${segments - 1}`);
    if (e.coef.some((c) => !(c >= 0))) throw new Error(`${what} has a coefficient below zero`);
    if (e.nodes.length === 0) throw new Error(`${what} has no weighted points`);
    const frames = e.kind === 'station' ? [2, 4] : [4];
    if (!frames.includes(e.frame.length)) throw new Error(`${what} has a frame of ${e.frame.length} points, not ${frames.join(' or ')}`);
    if (e.control !== undefined && e.kind !== 'strip') throw new Error(`${what} has a control; only a strip can`);
    const nodes = e.nodes.map((w) => {
      if (!(w.weight > 0)) throw new Error(`${what} weighs point "${w.point}" by ${w.weight}; a weight is above zero`);
      return { node: point(w.point, what), weight: w.weight };
    });
    const element: AeroElement = { segment: e.segment, kind: KINDS[e.kind], coef: [...e.coef], nodes, frame: e.frame.map((id) => point(id, what)) };
    if (e.control !== undefined) element.control = e.control;
    part.aero.push(element);
  }
  for (const [k, q] of (p.quads ?? []).entries()) {
    const ids = q.map((id) => point(id, `surface quad ${k}`)) as [number, number, number, number];
    distinct(ids, `surface quad ${k}`);
    part.quads.push(ids);
  }
  for (const [k, t] of (p.thrusters ?? []).entries()) {
    const what = `thruster ${k} (${t.tail} to ${t.head})`;
    const tail = point(t.tail, what);
    const head = point(t.head, what);
    if (!(len(sub(at(head), at(tail))) > tol)) throw new Error(`${what} has its tail and head ${len(sub(at(head), at(tail)))} m apart; they must be more than ${tol} m apart`);
    if (!(t.maxThrust > 0 && Number.isFinite(t.maxThrust))) throw new Error(`${what} has maximum thrust ${t.maxThrust} N; it must be finite and above zero`);
    part.thrusters.push({ tail, head, maxThrust: t.maxThrust });
  }

  // One capsule over the whole part: the two points farthest apart, and the widest point from that line.
  let ia = 0;
  let ib = 1;
  let best = -1;
  for (let i = 0; i < part.nodes.length; i++) {
    for (let j = i + 1; j < part.nodes.length; j++) {
      const d = len(sub(at(j), at(i)));
      if (d > best) [best, ia, ib] = [d, i, j];
    }
  }
  const ca = at(ia);
  const axis = scale(sub(at(ib), ca), 1 / best);
  let radius = 0;
  for (let i = 0; i < part.nodes.length; i++) {
    const v = sub(at(i), ca);
    radius = Math.max(radius, len(sub(v, scale(axis, dot(v, axis)))) + part.nodes[i]!.radius);
  }
  part.capsule = { a: ca, b: at(ib), radius };

  const budget = partBudget(part);
  if (!budget.withinBudget) throw new Error(`the part is over budget: ${budget.problems.join('; ')}`);
  return part;
}
