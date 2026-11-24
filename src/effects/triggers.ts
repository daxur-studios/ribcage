/**
 * Purpose: where and when water and ground are disturbed (plan 009, phase 9.6): the trigger rules for
 * splashes and dust as pure functions of two frame inputs (the previous frame and this one), and a debug
 * view of them (the triggers and the raft's wake line) as plain data.
 * Value: the splash, wake, spray and dust effects (9.7, 9.8) are driven by these triggers alone, so what
 * disturbs the water or the ground is known from reads, headlessly, the same on any machine and thread count.
 * Reads only: the water is the page's 32-bit copy (`PackedSea`, `surfaceF32`, within about 3e-6 m of the
 * core, which is far finer than any threshold here), the ground is the deform grid's heights, and which ground
 * is soft is a read the page supplies. The thresholds are this effect's own numbers, not the core's.
 */

import { surfaceF32 } from '../water-f32.ts';
import type { Effect } from './layer.ts';
import type { FrameInput } from './frame-input.ts';

/** One core step in seconds (a copy of `design.ts`'s, which effects may not import; a test checks they agree). */
export const STEP_SECONDS = 1 / 60;

/** [assumption] A node crossing the water surface at this speed or more (m/s) fires a splash. A resting raft's nodes move under 0.5 m/s. */
export const SPLASH_SPEED = 3;
/** [assumption] A node crossing the soft ground's top (plus `IMPACT_BAND`) downward at this speed or more (m/s) fires a ground splash of dust. */
export const IMPACT_SPEED = 6;
/** [assumption] How far above the ground a node counts as arriving on it, m (0.3: a hopper foot node stops with its centre 0.2 m up, so 0.2 never crossed in 9.8). */
export const IMPACT_BAND = 0.3;
/** [assumption] A wheel or skid whose lowest node is within this height of the ground (m) is in contact. A rim node's centre rests 0.05 m up. */
export const CONTACT_REACH = 0.15;
/** [assumption] A wheel or skid raises dust moving over soft ground at this horizontal speed or more (m/s). */
export const DUST_SPEED = 0.5;
/** [assumption] A node within this height of the surface (m) and moving at `WAKE_SPEED` is on the wake line. */
export const WAKE_BAND = 0.3;
/** [assumption] Horizontal speed (m/s) from which a node at the surface leaves a wake. */
export const WAKE_SPEED = 0.5;
/** [assumption] A wake segment is drawn this many seconds long behind its node. */
export const WAKE_SECONDS = 1;

export type TriggerKind = 'splash-in' | 'splash-out' | 'ground-impact' | 'dust';

/** One disturbance: where (metres, on the surface or ground), when (core step), how fast, and which node or group. */
export interface Trigger {
  kind: TriggerKind;
  step: number;
  /** The node (for a dust group, its lowest node). */
  node: number;
  x: number;
  y: number;
  z: number;
  /** Node speed in m/s (for dust, the group's horizontal speed). */
  speed: number;
}

/** A wheel or skid: the nodes that touch the ground. */
export interface ContactGroup {
  nodes: readonly number[];
}

export interface TriggerOptions {
  /** The wheels and skids that raise dust. Other nodes only raise a splash. */
  groups?: readonly ContactGroup[];
}

/** Height of the ground at (x, z) from the deform grid, bilinear, or NaN outside it or with none. */
export function groundHeight(f: FrameInput, x: number, z: number): number {
  const g = f.deform;
  if (!g) return NaN;
  const n = Math.round(Math.sqrt(g.heights.length));
  const u = (x - g.x0) / g.cell;
  const v = (z - g.z0) / g.cell;
  const i = Math.floor(u);
  const j = Math.floor(v);
  if (!(i >= 0 && j >= 0 && i < n - 1 && j < n - 1)) return NaN;
  const a = u - i;
  const b = v - j;
  const h = g.heights;
  return (h[i + j * n]! * (1 - a) + h[i + 1 + j * n]! * a) * (1 - b) + (h[i + (j + 1) * n]! * (1 - a) + h[i + 1 + (j + 1) * n]! * a) * b;
}

const isSoft = (f: FrameInput, x: number, z: number): boolean => !!f.soft && f.soft(x, z);

/** The water surface height at (x, z) for this frame's step, or NaN when there is no water. */
export function surfaceHeight(f: FrameInput, x: number, z: number): number {
  return f.sea ? surfaceF32(f.sea, x, z).height : NaN;
}

function dtOf(prev: FrameInput, cur: FrameInput): number {
  return (cur.step - prev.step) * STEP_SECONDS;
}

/** The triggers of the frame `cur` against the frame before it, in a fixed order (node order, then group order). Pure. */
export function triggersBetween(prev: FrameInput, cur: FrameInput, options: TriggerOptions = {}): Trigger[] {
  const out: Trigger[] = [];
  const dt = dtOf(prev, cur);
  if (!(dt > 0)) return out;
  const n = Math.min(prev.positions.length, cur.positions.length) / 3;
  const p = prev.positions;
  const c = cur.positions;
  const grouped = new Set<number>();
  for (const g of options.groups ?? []) for (const k of g.nodes) grouped.add(k);
  for (let i = 0; i < n; i++) {
    const x0 = p[3 * i]!;
    const y0 = p[3 * i + 1]!;
    const z0 = p[3 * i + 2]!;
    const x1 = c[3 * i]!;
    const y1 = c[3 * i + 1]!;
    const z1 = c[3 * i + 2]!;
    const speed = Math.hypot(x1 - x0, y1 - y0, z1 - z0) / dt;
    if (!(speed >= SPLASH_SPEED) && !(speed >= IMPACT_SPEED)) continue;
    // Water: the height over the surface before and after, each against its own step's surface.
    const s0 = surfaceHeight(prev, x0, z0);
    const s1 = surfaceHeight(cur, x1, z1);
    if (speed >= SPLASH_SPEED && Number.isFinite(s0) && Number.isFinite(s1)) {
      const h0 = y0 - s0;
      const h1 = y1 - s1;
      if ((h0 > 0 && h1 <= 0) || (h0 <= 0 && h1 > 0)) {
        const t = h0 / (h0 - h1);
        const x = x0 + (x1 - x0) * t;
        const z = z0 + (z1 - z0) * t;
        out.push({ kind: h0 > 0 ? 'splash-in' : 'splash-out', step: cur.step, node: i, x, y: s0 + (s1 - s0) * t, z, speed });
      }
    }
    // Ground: a fast arrival at soft ground.
    if (speed >= IMPACT_SPEED) {
      const g0 = groundHeight(prev, x0, z0);
      const g1 = groundHeight(cur, x1, z1);
      if (Number.isFinite(g0) && Number.isFinite(g1) && isSoft(cur, x1, z1)) {
        const h0 = y0 - g0 - IMPACT_BAND;
        const h1 = y1 - g1 - IMPACT_BAND;
        if (h0 > 0 && h1 <= 0) {
          const t = h0 / (h0 - h1);
          const x = x0 + (x1 - x0) * t;
          const z = z0 + (z1 - z0) * t;
          out.push({ kind: 'ground-impact', step: cur.step, node: i, x, y: groundHeight(cur, x, z), z, speed });
        }
      }
    }
  }
  // Dust: a wheel or skid in contact with soft ground and moving along it.
  for (const g of options.groups ?? []) {
    let low = -1;
    let lowH = Infinity;
    let sx = 0;
    let sz = 0;
    let used = 0;
    for (const k of g.nodes) {
      if (3 * k + 2 >= n * 3) continue;
      const gh = groundHeight(cur, c[3 * k]!, c[3 * k + 2]!);
      if (!Number.isFinite(gh)) continue;
      const h = c[3 * k + 1]! - gh;
      if (h < lowH) {
        lowH = h;
        low = k;
      }
      sx += c[3 * k]! - p[3 * k]!;
      sz += c[3 * k + 2]! - p[3 * k + 2]!;
      used++;
    }
    if (low < 0 || used === 0 || !(lowH <= CONTACT_REACH)) continue;
    const speed = Math.hypot(sx, sz) / used / dt;
    const x = c[3 * low]!;
    const z = c[3 * low + 2]!;
    if (!(speed >= DUST_SPEED) || !isSoft(cur, x, z)) continue;
    out.push({ kind: 'dust', step: cur.step, node: low, x, y: groundHeight(cur, x, z), z, speed });
  }
  return out;
}

/** One wake point: a node at the surface, moving, and the end of its wake segment `WAKE_SECONDS` behind it. */
export interface WakePoint {
  node: number;
  x: number;
  y: number;
  z: number;
  /** The segment's far end, level with the surface. */
  tailX: number;
  tailZ: number;
}

/** The raft's wake line: every node within `WAKE_BAND` of the surface moving horizontally at `WAKE_SPEED` or more, in node order. */
export function wakeLine(prev: FrameInput, cur: FrameInput): WakePoint[] {
  const out: WakePoint[] = [];
  const dt = dtOf(prev, cur);
  if (!(dt > 0)) return out;
  const n = Math.min(prev.positions.length, cur.positions.length) / 3;
  for (let i = 0; i < n; i++) {
    const x = cur.positions[3 * i]!;
    const z = cur.positions[3 * i + 2]!;
    const s = surfaceHeight(cur, x, z);
    if (!Number.isFinite(s) || Math.abs(cur.positions[3 * i + 1]! - s) > WAKE_BAND) continue;
    const vx = (x - prev.positions[3 * i]!) / dt;
    const vz = (z - prev.positions[3 * i + 2]!) / dt;
    if (!(Math.hypot(vx, vz) >= WAKE_SPEED)) continue;
    out.push({ node: i, x, y: s, z, tailX: x - vx * WAKE_SECONDS, tailZ: z - vz * WAKE_SECONDS });
  }
  return out;
}

/** The debug view of one frame as plain data: the triggers it fired and the wake line (a segment per point, as x,y,z pairs). */
export interface TriggerDebug {
  step: number;
  triggers: Trigger[];
  wake: WakePoint[];
  /** Line segments, six numbers each: a wake point and its tail. For a `LineSegments`. */
  wakeLines: number[];
}

/** Records every frame's triggers, from the frame input alone. */
export class TriggerTracker implements Effect {
  readonly name = "triggers";
  #prev: FrameInput | null = null;
  #last: TriggerDebug = { step: 0, triggers: [], wake: [], wakeLines: [] };
  /** Every trigger fired so far, in order. */
  readonly log: Trigger[] = [];
  readonly options: TriggerOptions;

  constructor(options: TriggerOptions = {}) {
    this.options = options;
  }

  update(f: FrameInput): void {
    const prev = this.#prev;
    // A repeated frame (a paused page) changes nothing.
    if (prev && f.step <= prev.step) return;
    this.#prev = f;
    if (!prev) return;
    const triggers = triggersBetween(prev, f, this.options);
    const wake = wakeLine(prev, f);
    const wakeLines: number[] = [];
    for (const w of wake) wakeLines.push(w.x, w.y, w.z, w.tailX, w.y, w.tailZ);
    for (const t of triggers) this.log.push(t);
    this.#last = { step: f.step, triggers, wake, wakeLines };
  }

  /** The debug view of the last frame fed. */
  debug(): TriggerDebug {
    return this.#last;
  }
}
