/**
 * Purpose: what the craft page needs to fly the reference plane (plan 006, phase 6.12), as plain
 * functions and small classes that Node tests pin and the page only draws: the keyboard as control
 * keys, the lift and drag arrows of the aero elements, the status line's numbers, and the colours
 * that show a wing that came off as its own vessel.
 * Value: the page adds nothing to the physics. The keys become the same `ControlKey` script and the
 * same `planeCommands` the headless flights use, so what a hand flight records replays to the same
 * hash anywhere; the arrows are the core's own per-element forces (`World.aero()`, ABI 14) split
 * along and across the air that met the element, not a second model.
 *
 * Nothing here reaches the core's step or state, except `PlaneKeyboard.commands`, which writes
 * commands (only + - * / reach their bytes: the deflections are constants and the throttle moves by
 * tenths).
 */

import type { CommandBatch } from './commands.ts';
import { NO_VESSEL, type AeroView, type VesselView } from './core.ts';
import type { Vec } from './aero-reference.ts';
import { aeroElementsFor } from './parts/aero.ts';
import { DT, GRAVITY, planeCommands, type ControlKey, type PlaneFlight } from './plane-flight.ts';
import { LOAD_PERIOD, airframe, noseVelocity, wingMarks, type WingMarks } from './plane-load.ts';
import type { WorldReads } from './world-view.ts';

const DEG = Math.PI / 180;

// ---- keyboard ------------------------------------------------------------------------------

/** What a held control key asks for: full deflection of this many degrees (the circuit pilot never needs more than 6). */
export const KEY_DEFLECTION_DEGREES = 8;

/** Throttle moves by this much per press of a throttle key. */
export const PLANE_THROTTLE_STEP = 0.1;

type Axis = 'elevator' | 'aileron' | 'rudder';

/**
 * Held keys and the sign each gives a control. Down arrow or `s` pulls the nose up (stick back),
 * up arrow or `w` pushes it down; right arrow or `d` rolls right; `e` yaws right and `q` left.
 */
const HELD: Record<string, [Axis, number]> = {
  ArrowDown: ['elevator', 1],
  s: ['elevator', 1],
  ArrowUp: ['elevator', -1],
  w: ['elevator', -1],
  ArrowRight: ['aileron', 1],
  d: ['aileron', 1],
  ArrowLeft: ['aileron', -1],
  a: ['aileron', -1],
  e: ['rudder', 1],
  q: ['rudder', -1],
};

/** True for a key the plane uses (held control or throttle), so the page can keep it from scrolling or acting twice. */
export function isPlaneKey(key: string): boolean {
  return key in HELD || planeThrottleKey(0, key) !== null;
}

/** The throttle a key asks for, given the one now set, or `null` for a key that is not a throttle key: `=` or `+` more, `-` or `_` less (tenths; `r` is the page's restart), `z` full, `x` cut. */
export function planeThrottleKey(current: number, key: string): number | null {
  const tenths = (x: number): number => Math.max(0, Math.min(1, Math.round(x * 10) / 10));
  switch (key) {
    case '=':
    case '+':
      return tenths(current + PLANE_THROTTLE_STEP);
    case '-':
    case '_':
      return tenths(current - PLANE_THROTTLE_STEP);
    case 'z':
      return 1;
    case 'x':
      return 0;
    default:
      return null;
  }
}

/**
 * The keyboard as a control script. Held keys give full deflection (`KEY_DEFLECTION_DEGREES`), no
 * key none; throttle keys set the throttle. Each step `commands` compares what the keys ask for
 * with what was last sent and, when it differs, writes a `ControlKey` (only the controls that
 * changed) and lets `planeCommands` turn it into deflection and throttle commands, exactly as the
 * scripted flights do. The script is the flight: replay it with `planeCommands` and no keyboard.
 */
export class PlaneKeyboard {
  readonly script: ControlKey[] = [];
  /** The throttle the keys ask for now. */
  throttle: number;
  private readonly held = new Set<string>();
  private sent: Record<Axis | 'throttle', number>;
  readonly flight: PlaneFlight;

  constructor(flight: PlaneFlight) {
    this.flight = flight;
    this.throttle = flight.trim.throttle;
    this.sent = { elevator: 0, aileron: 0, rudder: 0, throttle: flight.trim.throttle };
  }

  /** A key went down. Returns true when the plane uses it. */
  down(key: string): boolean {
    if (key in HELD) {
      this.held.add(key);
      return true;
    }
    const next = planeThrottleKey(this.throttle, key);
    if (next === null) return false;
    this.throttle = next;
    return true;
  }

  /** A key came up. */
  up(key: string): void {
    this.held.delete(key);
  }

  /** Every key came up (the page lost focus). */
  release(): void {
    this.held.clear();
  }

  /** The deflection the held keys ask for now, radians (offsets from trim). */
  deflection(): Record<Axis, number> {
    const out: Record<Axis, number> = { elevator: 0, aileron: 0, rudder: 0 };
    for (const k of this.held) {
      const [axis, sign] = HELD[k]!;
      out[axis] += sign * KEY_DEFLECTION_DEGREES * DEG;
    }
    for (const axis of ['elevator', 'aileron', 'rudder'] as const) {
      const limit = KEY_DEFLECTION_DEGREES * DEG;
      out[axis] = Math.max(-limit, Math.min(limit, out[axis]));
    }
    return out;
  }

  /** Appends the commands for step `step` (1-based, before the step, as the pilots count). */
  commands(batch: CommandBatch, step: number): void {
    const want = { ...this.deflection(), throttle: this.throttle };
    const key: ControlKey = { step };
    let changed = false;
    for (const c of ['elevator', 'aileron', 'rudder', 'throttle'] as const) {
      if (want[c] !== this.sent[c]) {
        key[c] = want[c];
        this.sent[c] = want[c];
        changed = true;
      }
    }
    if (changed) this.script.push(key);
    planeCommands(batch, this.flight, this.script, step);
  }
}

// ---- arrows --------------------------------------------------------------------------------

/** Lift arrows and drag arrows are drawn in these colours (0 to 1). */
export const LIFT_RGB: readonly [number, number, number] = [0.25, 0.85, 1];
export const DRAG_RGB: readonly [number, number, number] = [1, 0.35, 0.3];

/** Metres of arrow per newton, chosen so a full 1 g of lift summed over the plane would draw `ARROW_WEIGHT_METRES` long. */
export const ARROW_WEIGHT_METRES = 10;

export function arrowScale(mass: number): number {
  return ARROW_WEIGHT_METRES / (mass * GRAVITY);
}

/** One element's force split into lift (across the air that met it) and drag (along it), newtons, with where it acts. */
export interface ElementArrow {
  element: number;
  /** Where the force acts: the element's nodes at their weights, metres. */
  at: Vec;
  lift: Vec;
  drag: Vec;
}

/**
 * The lift and drag arrows of every element that took a force on the last step, from the core's
 * element forces `aero` and the node positions `positions` now. The element's air velocity (`flow`,
 * the air relative to the element) gives the drag direction: drag is the force along the flow, lift
 * is the rest. An element the air did not touch (no force) has no arrow.
 */
export function elementArrows(flight: PlaneFlight, positions: ArrayLike<number>, aero: AeroView): ElementArrow[] {
  const elements = aeroElementsFor(flight.craft);
  const out: ElementArrow[] = [];
  for (let e = 0; e < elements.length && 3 * e + 2 < aero.force.length; e++) {
    const f: Vec = [aero.force[3 * e]!, aero.force[3 * e + 1]!, aero.force[3 * e + 2]!];
    if (f[0] === 0 && f[1] === 0 && f[2] === 0) continue;
    const u: Vec = [aero.flow[3 * e]!, aero.flow[3 * e + 1]!, aero.flow[3 * e + 2]!];
    const len = Math.hypot(u[0], u[1], u[2]);
    const along = len > 0 ? (f[0] * u[0] + f[1] * u[1] + f[2] * u[2]) / len : 0;
    const drag: Vec = len > 0 ? [(along * u[0]) / len, (along * u[1]) / len, (along * u[2]) / len] : [0, 0, 0];
    const lift: Vec = [f[0] - drag[0], f[1] - drag[1], f[2] - drag[2]];
    const at: Vec = [0, 0, 0];
    let w = 0;
    for (const n of elements[e]!.nodes) {
      at[0] += n.weight * positions[3 * n.node]!;
      at[1] += n.weight * positions[3 * n.node + 1]!;
      at[2] += n.weight * positions[3 * n.node + 2]!;
      w += n.weight;
    }
    if (!(w > 0)) continue;
    at[0] /= w;
    at[1] /= w;
    at[2] /= w;
    out.push({ element: e, at, lift, drag });
  }
  return out;
}

/** Line segments (two end points each, xyz) with a colour per end point (rgb), for the stage's line layer. */
export interface ArrowLines {
  positions: Float32Array;
  colours: Float32Array;
  /** Line segments in the buffers. */
  count: number;
}

/** Shortest arrow drawn, metres: smaller ones are not arrows, only noise. */
export const ARROW_MIN = 0.02;

/** A line from `from` to `from + v * scale` and two barbs at the tip, appended to `out`. */
function pushArrow(out: number[], cols: number[], from: Vec, v: Vec, scale: number, rgb: readonly [number, number, number]): void {
  const d: Vec = [v[0] * scale, v[1] * scale, v[2] * scale];
  const len = Math.hypot(d[0], d[1], d[2]);
  if (!(len >= ARROW_MIN)) return;
  const tip: Vec = [from[0] + d[0], from[1] + d[1], from[2] + d[2]];
  // Barbs: back along the arrow by a fifth of its length, out to either side across a perpendicular.
  const u: Vec = [d[0] / len, d[1] / len, d[2] / len];
  const pick: Vec = Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let p: Vec = [u[1] * pick[2] - u[2] * pick[1], u[2] * pick[0] - u[0] * pick[2], u[0] * pick[1] - u[1] * pick[0]];
  const pl = Math.hypot(p[0], p[1], p[2]);
  p = [p[0] / pl, p[1] / pl, p[2] / pl];
  const back = Math.min(0.3, 0.2 * len);
  const side = 0.5 * back;
  const segs: [Vec, Vec][] = [
    [from, tip],
    [tip, [tip[0] - back * u[0] + side * p[0], tip[1] - back * u[1] + side * p[1], tip[2] - back * u[2] + side * p[2]]],
    [tip, [tip[0] - back * u[0] - side * p[0], tip[1] - back * u[1] - side * p[1], tip[2] - back * u[2] - side * p[2]]],
  ];
  for (const [a, b] of segs) {
    out.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    cols.push(rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2]);
  }
}

/** The arrows as line segments: lift in `LIFT_RGB`, drag in `DRAG_RGB`, `scale` metres per newton. */
export function arrowLines(arrows: readonly ElementArrow[], scale: number): ArrowLines {
  const pos: number[] = [];
  const col: number[] = [];
  for (const a of arrows) {
    pushArrow(pos, col, a.at, a.lift, scale, LIFT_RGB);
    pushArrow(pos, col, a.at, a.drag, scale, DRAG_RGB);
  }
  return { positions: new Float32Array(pos), colours: new Float32Array(col), count: pos.length / 6 };
}

// ---- status --------------------------------------------------------------------------------

/** Air density at height `h`, the core's law (`rho0 · exp(-h / H)`, plan 006, phase 6.1) in host maths, for the readout only. */
export function airDensity(h: number): number {
  return 1.225 * Math.exp(-h / 8500);
}

/** What the status line says about the plane. */
export interface PlaneStatus {
  /** Speed of the nose's vessel through the (still) air, m/s. */
  airspeed: number;
  /** Angle of attack from the airframe's axis and up (the roots, never the bending tips), degrees. */
  alpha: number;
  /** Dynamic pressure at the nose's height, pascals. */
  q: number;
  /** Load factor, g, from the nose vessel's velocity at 10 Hz (`LoadMeter`). */
  load: number;
  /** Height of the nose, metres. */
  height: number;
  /** Segments the core counts in flight (6.7), of the segments there are. */
  flying: number;
  segments: number;
  /** Vessels the plane is in now. */
  vessels: number;
}

/** Past this angle of attack the lift stops rising (ER 006, phase 6.4/6.11: the peak is 14° to 24°); the page warns. */
export const STALL_WARN_DEGREES = 14;

/** In flight in words: the core's in-flight rule holds when any segment is flying. */
export function flightState(s: PlaneStatus): string {
  if (s.flying === 0) return 'not flying';
  return s.alpha > STALL_WARN_DEGREES ? 'in flight, near stall' : 'in flight';
}

/**
 * The load factor, read as the load pilot reads it: every `LOAD_PERIOD` steps the change of the
 * nose vessel's velocity gives the acceleration, `n = (Δv/Δt + g ŷ) · up / g`, smoothed half and
 * half with the last reading. Call `look` each step with the step count; it only reads on its beat.
 */
export class LoadMeter {
  n = 1;
  private last: Vec | null = null;
  private readonly marks: WingMarks;
  readonly flight: PlaneFlight;

  constructor(flight: PlaneFlight) {
    this.flight = flight;
    this.marks = wingMarks(flight);
  }

  look(world: WorldReads, step: number): void {
    if (step % LOAD_PERIOD !== 0) return;
    const v = noseVelocity(world, this.flight);
    if (this.last !== null) {
      const { up } = airframe(world.positions(), this.flight, { right: this.marks.rootR, left: this.marks.rootL });
      const t = LOAD_PERIOD * DT;
      const a: Vec = [(v[0] - this.last[0]) / t, (v[1] - this.last[1]) / t + GRAVITY, (v[2] - this.last[2]) / t];
      this.n = 0.5 * this.n + 0.5 * ((a[0] * up[0] + a[1] * up[1] + a[2] * up[2]) / GRAVITY);
    }
    this.last = v;
  }
}

/** Reads the status numbers off the world (diagnostics only; nothing here reaches a command). */
export function planeStatus(world: WorldReads, flight: PlaneFlight, load: number): PlaneStatus {
  const marks = wingMarks(flight);
  const p = world.positions();
  const v = noseVelocity(world, flight);
  const { axis, up } = airframe(p, flight, { right: marks.rootR, left: marks.rootL });
  const airspeed = Math.hypot(v[0], v[1], v[2]);
  const along = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
  const above = v[0] * up[0] + v[1] * up[1] + v[2] * up[2];
  const height = p[3 * flight.marks.nose + 1]!;
  const sleep = world.sleep();
  let flying = 0;
  for (const f of sleep.flying) if (f !== 0) flying++;
  const vessels = world.vessels();
  return {
    airspeed,
    alpha: Math.atan2(-above, along) / DEG,
    q: 0.5 * airDensity(height) * airspeed * airspeed,
    load,
    height,
    flying,
    segments: sleep.flying.length,
    vessels: new Set([...vessels.nodeVessel].filter((x) => x !== NO_VESSEL)).size,
  };
}

// ---- a wing that came off ------------------------------------------------------------------

/** Colours of the vessels other than the plane's own, in the order they appear (a wing that came off, then any piece after it). */
export const PIECE_RGB: readonly (readonly [number, number, number])[] = [
  [255, 90, 200],
  [120, 255, 120],
  [255, 230, 80],
  [160, 160, 255],
];

/** The plain colour of the vessel the nose is in. */
export const PLANE_RGB: readonly [number, number, number] = [235, 235, 235];

/**
 * Colours each beam by the vessel of its first node: the nose's vessel plain, every other vessel
 * its own colour, so a wing that splits off reads as a vessel of its own. `rgb` has three bytes
 * per beam (`ends`: two node numbers per beam).
 */
export function vesselBeamColours(ends: ArrayLike<number>, vessels: VesselView, nose: number, rgb: Uint8Array): void {
  const rootVessel = vessels.nodeVessel[nose]!;
  const order: number[] = [];
  const n = Math.min(rgb.length / 3, ends.length / 2);
  for (let b = 0; b < n; b++) {
    const v = vessels.nodeVessel[ends[2 * b]!]!;
    let c: readonly [number, number, number] = PLANE_RGB;
    if (v !== rootVessel && v !== NO_VESSEL) {
      let k = order.indexOf(v);
      if (k < 0) {
        order.push(v);
        k = order.length - 1;
      }
      c = PIECE_RGB[k % PIECE_RGB.length]!;
    }
    rgb[3 * b] = c[0];
    rgb[3 * b + 1] = c[1];
    rgb[3 * b + 2] = c[2];
  }
}
