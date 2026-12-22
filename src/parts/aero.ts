/**
 * Purpose: air for the parts (plan 006, phase 6.3): the coefficients the generators use for their
 * body stations, the automatic fallback station for a segment that declares none, and the commands
 * that send the air and every element to the core.
 * Value: nothing on a craft is without drag: tanks, pods, engines and trusses declare stations,
 * and legs, wheels and wreckage get a station sized from their own bounding shape.
 *
 * Only `+ − × ÷` and `sqrt` appear here (generator rule: the same inputs give the same bits).
 * Every coefficient is an **[assumption]** until 6.9 compares the plane against the reference.
 */

import type { CommandBatch } from '../commands.ts';
import type { AeroElement, Part } from './part.ts';

/** Kind number of a body station in `CMD_ADD_AERO_ELEMENT`. */
export const AERO_STATION = 1;
/** Kind number of a wing strip (phase 6.4): `coef` `[S, A, C_D0, tau, C_f]`, frame `[TE, LE, root, tip]`. */
export const AERO_STRIP = 2;
/** Kind number of a plate (phase 6.5): `coef` `[A, C_f]`, frame `[edge A start, edge A end, edge B start, edge B end]`; deflection is the deploy fraction 0 to 1. */
export const AERO_PLATE = 3;
/** Kind number of loose drag (plan 034, phase 34.8), for people, boxes and debris: `coef` `[drag area]`, no frame. */
export const AERO_DRAG = 4;
/** π, written out: the generators must not depend on an engine's constant. */
export const PI = 3.141592653589793;
/** Skin friction coefficient of a smooth tube wall, turned into an axial drag coefficient per bay. */
export const SKIN_FRICTION = 0.004;
/** Share of a truss bay's width-times-length that blocks a crossflow (an open lattice, not a plate). */
export const TRUSS_SOLIDITY = 0.4;
/** Axial drag coefficient of a pod nose (a blunt cone). */
export const POD_C_AXIAL = 0.5;
/** Base-pressure coefficient of an engine's nozzle end while it is not firing. */
export const ENGINE_C_BASE = 0.6;
/** Axial drag coefficient of the fallback cylinder's flat end. */
export const FALLBACK_C_AXIAL = 0.8;

/** Sea-level density (kg/m^3), scale height (m), speed of sound (m/s): the core's own defaults. */
export const AIR_RHO0 = 1.225;
export const AIR_SCALE_HEIGHT = 8500;
export const AIR_SOUND_SPEED = 340;

/** Design speed of the aero-rate check (m/s) and the largest rate a part may have there **[assumption]** (plan 006, "Settled"). */
export const AERO_DESIGN_SPEED = 150;
export const AERO_RATE_BUDGET = 0.5;
/** The step the rate is measured against: one frame at 60 Hz. */
const AERO_STEP = 1 / 60;

/** Lift-curve slope per radian of a strip of aspect ratio `a` at Mach `mach` (the core's DATCOM form, held above M 0.7). */
export function stripLiftSlope(a: number, mach: number): number {
  const m = mach < 0.7 ? mach : 0.7;
  const beta = Math.sqrt(1 - m * m);
  return (2 * PI * a) / (2 + Math.sqrt(4 + a * a * beta * beta));
}

/**
 * The worst aero rate over a part's strips at the design speed: `r = ρ0 V a S Δt / m_e`, with `a` the
 * lift slope and `m_e` the reduced mass of the strip's weighted point, `1 / Σ (w_i / W)² / m_i`
 * (the force is shared by weight, so this is the mass the point answers with). Zero without strips.
 */
export function aeroRate(part: Part): number {
  let worst = 0;
  for (const e of part.aero) {
    if (e.kind !== AERO_STRIP) continue;
    let wsum = 0;
    for (const n of e.nodes) wsum += n.weight;
    let inv = 0;
    for (const n of e.nodes) inv += ((n.weight / wsum) * (n.weight / wsum)) / part.nodes[n.node]!.mass;
    const a = stripLiftSlope(e.coef[1], AERO_DESIGN_SPEED / AIR_SOUND_SPEED);
    const r = AIR_RHO0 * AERO_DESIGN_SPEED * a * e.coef[0] * AERO_STEP * inv;
    if (r > worst) worst = r;
  }
  return worst;
}

/** Water density (kg/m^3) and the speed the water drag rate is reported at (m/s, a splashdown) (plan 007, phase 7.6). */
export const WATER_RHO = 1025;
export const WATER_DRAG_SPEED = 15;
/** The core's crossflow constants (`ETA`, `C_DC`) and a plate's normal coefficient broadside (`PLATE_CN`). */
const ETA = 0.7;
const C_DC = 1.2;
const PLATE_CN = 1.2;

/**
 * The worst water drag rate over a part's elements at 15 m/s: `r = ρ_w V (C A) Δt / m_e`, the
 * slope of the element's drag in water times a step over its reduced mass, with `C A` its largest
 * drag-area: a station's `max(C_A A_front, η C_dc A_plan)`, a strip's `a S` at Mach 0, a plate's
 * `C_N A` broadside. Reported, never refused: the core caps water drag per element so one step
 * never takes more than half the element's momentum relative to the water (`water_drag_capped`),
 * and phase 7.6 measured no energy gain from 15 to 150 m/s on the lightest budget node (rate 4.9
 * at 15 m/s, so about 49 at 150 m/s, the rate growing with speed). Counts the fallback stations the part is sent with ([`aeroElementsFor`]).
 */
export function waterDragRate(part: Part): number {
  let worst = 0;
  for (const e of aeroElementsFor(part)) {
    let wsum = 0;
    for (const n of e.nodes) wsum += n.weight;
    if (!(wsum > 0)) continue;
    let inv = 0;
    for (const n of e.nodes) inv += ((n.weight / wsum) * (n.weight / wsum)) / part.nodes[n.node]!.mass;
    let ca = 0;
    const kind = e.kind ?? AERO_STATION;
    if (kind === AERO_STATION) ca = Math.max(e.coef[1] * e.coef[0], ETA * C_DC * e.coef[3]);
    else if (kind === AERO_STRIP) ca = stripLiftSlope(e.coef[1], 0) * e.coef[0];
    else if (kind === AERO_PLATE) ca = PLATE_CN * e.coef[0];
    const r = WATER_RHO * WATER_DRAG_SPEED * ca * AERO_STEP * inv;
    if (r > worst) worst = r;
  }
  return worst;
}

/**
 * A declared station for a part whose bounding cylinder overstates its drag (an open truss such as a
 * gear leg, Plan 017, 17.1): the fallback's frame and nodes, with `C_A A_front` and `0.84 A_plan` both
 * equal to `area` (square metres of drag area, C_D times frontal area), so it drags about `area`
 * whichever way the air meets it and makes no lift.
 */
export function dragStation(part: Part, segment: number, area: number): AeroElement {
  if (!(area > 0)) throw new Error(`a drag area is above zero, not ${area}`);
  const f = fallbackStation(part, segment);
  if (f === null) throw new Error(`segment ${segment} has no nodes to carry a drag area`);
  return { ...f, coef: [area, 1, 0, area / 0.84, 0] };
}

/** Equal weights over `nodes`. */
export function equalWeights(nodes: readonly number[]): { node: number; weight: number }[] {
  return nodes.map((node) => ({ node, weight: 1 }));
}

function pos(part: Part, i: number): [number, number, number] {
  const n = part.nodes[i]!;
  return [n.x, n.y, n.z];
}

/**
 * The fallback station of one segment from its bounding cylinder: the axis runs through the two
 * nodes farthest apart (the first such pair in index order), `L` is their distance plus their two
 * radii, and `r` is the largest distance of any node from that axis plus its own radius. Then
 * `A_front = π r²`, `C_A = 0.8`, `A_plan = 2 r L`, no base. A segment of one node (or nodes all at
 * one point) has no axis; its frame takes the nearest other node of the part and `L = 2 r`.
 * `null` for a segment with no nodes or a part with a single node.
 */
export function fallbackStation(part: Part, segment: number): AeroElement | null {
  const ids: number[] = [];
  for (const [i, n] of part.nodes.entries()) if (n.segment === segment) ids.push(i);
  if (ids.length === 0 || part.nodes.length < 2) return null;
  let a = ids[0]!;
  let b = ids[0]!;
  let best = 0;
  for (let x = 0; x < ids.length; x++) {
    for (let y = x + 1; y < ids.length; y++) {
      const p = pos(part, ids[x]!);
      const q = pos(part, ids[y]!);
      const d2 = (q[0] - p[0]) * (q[0] - p[0]) + (q[1] - p[1]) * (q[1] - p[1]) + (q[2] - p[2]) * (q[2] - p[2]);
      if (d2 > best) {
        best = d2;
        a = ids[x]!;
        b = ids[y]!;
      }
    }
  }
  let length = 0;
  let radius = 0;
  let frame: number[];
  if (best > 0) {
    const p = pos(part, a);
    const q = pos(part, b);
    const len = Math.sqrt(best);
    const ax = [(q[0] - p[0]) / len, (q[1] - p[1]) / len, (q[2] - p[2]) / len];
    for (const i of ids) {
      const r = pos(part, i);
      const v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
      const t = v[0]! * ax[0]! + v[1]! * ax[1]! + v[2]! * ax[2]!;
      const w = [v[0]! - ax[0]! * t, v[1]! - ax[1]! * t, v[2]! - ax[2]! * t];
      const dist = Math.sqrt(w[0]! * w[0]! + w[1]! * w[1]! + w[2]! * w[2]!) + part.nodes[i]!.radius;
      if (dist > radius) radius = dist;
    }
    length = len + part.nodes[a]!.radius + part.nodes[b]!.radius;
    frame = [a, b];
  } else {
    radius = part.nodes[a]!.radius;
    length = 2 * radius;
    const p = pos(part, a);
    let other = -1;
    let near = Infinity;
    for (let i = 0; i < part.nodes.length; i++) {
      if (i === a) continue;
      const q = pos(part, i);
      const d2 = (q[0] - p[0]) * (q[0] - p[0]) + (q[1] - p[1]) * (q[1] - p[1]) + (q[2] - p[2]) * (q[2] - p[2]);
      if (d2 < near) {
        near = d2;
        other = i;
      }
    }
    if (other < 0 || !(near > 0)) return null;
    frame = [a, other];
  }
  if (!(radius > 0)) return null;
  return {
    segment,
    coef: [PI * radius * radius, FALLBACK_C_AXIAL, 0, 2 * radius * length, 0],
    nodes: equalWeights(ids),
    frame,
  };
}

/** The part's declared stations, then one fallback for each segment that declares none, in segment order. */
export function aeroElementsFor(part: Part): AeroElement[] {
  const declared = part.aero ?? [];
  const out = declared.map((e) => e);
  const has = new Set<number>();
  for (const e of declared) has.add(e.segment);
  for (let s = 0; s < part.segments.length; s++) {
    if (has.has(s)) continue;
    const f = fallbackStation(part, s);
    if (f !== null) out.push(f);
  }
  return out;
}

/**
 * Send each element, its weighted nodes and its frame. Games that set the
 * atmosphere once use 'world'. Keep true's initial still air for old recordings.
 */
export function compileAero(batch: CommandBatch, part: Part, requireConnected = false, mode: true | 'world' = true): number {
  if (mode === true) batch.setAir(AIR_RHO0, AIR_SCALE_HEIGHT, [0, 0, 0], AIR_SOUND_SPEED);
  const elements = aeroElementsFor(part);
  let index = 0;
  for (const e of elements) {
    batch.addAeroElement(e.kind ?? AERO_STATION, requireConnected ? [...e.coef, 1] : e.coef);
    for (const n of e.nodes) batch.addAeroNode(index, n.node, n.weight);
    batch.setAeroFrame(index, e.frame);
    index++;
  }
  return elements.length;
}
