/**
 * Purpose: landing legs and aircraft gear as craft-file fragments (plan 014, phase 14.5). A leg is
 * a bracket on a wall, a strut hinged on it, and a foot (or a wheeled carriage) slid on the strut's
 * shock axle; `legFragment` returns its parts, its joins and its action targets, `withCompactLegs`
 * puts four of them on a craft in place of the old welded legs, and `gearFragment` builds a wheeled
 * gear (a carriage with two wheels) the same way.
 * Value: a leg or gear is a few numbers, not a hand-wired special case: the craft file says it, the
 * `deploy` and `retract` actions swing it, and the host locks it once it is home.
 *
 * The builders run on the host and write numbers into the file (the angles come from `Math.atan2`,
 * rounded to six places), so the file, not the builder, is what a recording replays.
 */

import type { ActionTarget, CraftAction } from './actions.ts';
import type { AssemblyJoin } from './assemble.ts';
import type { CraftFile, CraftPartSpec } from './craft-file.ts';
import type { MaterialId } from './material.ts';

/** Which way the core turns a positive hinge angle against the hinge axis (+1 if it folds the strut up). Settled by `test/legs.test.ts`. */
const HINGE_SIGN: 1 | -1 = 1;

export interface LegSpec {
  /** Part ids are `<id>` + `Bracket`, `Strut` and `Foot` (or `Carriage`, `WheelL`, `WheelR`). */
  id: string;
  /** The wall part and its mount patch the bracket welds to. */
  parent: string;
  parentPort: string;
  /** The wall quad's own width (along the tangent) and height (along the wall's axis), in metres. */
  mountWidth: number;
  mountHeight: number;
  /** How far the hinge pins stand off the wall, and how far apart they are (default the mount width). */
  offset: number;
  hingeWidth?: number;
  /** Distance from the hinge to the shock axle's start, and the shock axle's length, in metres. */
  strutLength: number;
  shock: number;
  /** The strut's section side in metres. */
  strutWidth: number;
  /** Sine of the deployed strut's angle from straight down (1 is horizontal out from the wall). */
  lean: number;
  /** Distance from the shock axle's end to the foot pad's centre (or the wheel axle), in metres. */
  reach: number;
  /** The shock's travel in metres (the slider reaches from minus this to zero), spring in N/m and damper in N·s/m. */
  stroke: number;
  stiffness: number;
  damping: number;
  material?: MaterialId;
  memberArea?: number;
  /** The bracket carries the whole lock torque into the wall, so it has its own material and member area (default: the leg's). */
  bracketMaterial?: MaterialId;
  bracketArea?: number;
  /** Masses of the bracket, strut and foot (or carriage) in kilograms. */
  masses: readonly [number, number, number];
  /** A crush bay in the strut (newtons along it, and metres of travel), or none. */
  crush?: { force: number; stroke: number };
  /** Servo rate in rad/s and torque cap in N·m of the deploy and retract swing. */
  swingRate: number;
  swingCap: number;
  /** Pad side in metres (a foot), or the wheel track and stub (a wheeled carriage). */
  pad?: number;
  wheels?: { track: number; stub: number; rimNodes: number; radius: number; mass: number; memberArea: number };
  /** Drag areas in square metres of the bracket, strut, carriage and each wheel (default: each part's bounding-cylinder fallback, Plan 017, 17.1). */
  drag?: { bracket: number; strut: number; carriage: number; wheel: number };
  /** Mirror the bracket (its `mirror`): the strut rakes and folds the other way along the wall. Wheeled legs only: a foot pad is laid for the unmirrored lean. */
  mirror?: boolean;
}

export interface LegFragment {
  parts: CraftPartSpec[];
  joins: AssemblyJoin[];
  /** The strut's hinge joint is named by the strut part. */
  strut: string;
  /** What the deploy and retract actions drive on this leg. */
  deploy: ActionTarget;
  retract: ActionTarget;
  /** The hinge's angle once stowed in radians (the servo target of `retract` at value 1; `deploy` goes back to 0). */
  stowAngle: number;
}

/** Rounds to six places: the builders' trigonometry is on the host, so the file carries a fixed decimal. */
function six(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}

/**
 * The hinge's angle that folds the strut from its built, deployed pose (`asin(lean)` from straight
 * down) up along the wall (its axis along +y): a turn of `π − asin(lean)` about the hinge axis.
 */
export function stowAngleOf(lean: number): number {
  return six(Math.PI - Math.atan2(lean, Math.sqrt(1 - lean * lean)));
}

export function legFragment(s: LegSpec): LegFragment {
  const material = s.material ?? 'aluminium';
  const area = s.memberArea ?? 4e-4;
  const hingeWidth = s.hingeWidth ?? s.mountWidth;
  const bracket = `${s.id}Bracket`;
  const strut = `${s.id}Strut`;
  const end = s.strutLength;
  const [mb, ms, mf] = s.masses;
  const parts: CraftPartSpec[] = [
    { id: bracket, type: 'legbracket', params: { mountWidth: s.mountWidth, mountHeight: s.mountHeight, offset: s.offset, lean: s.lean, ...(s.hingeWidth === undefined ? {} : { hingeWidth }), ...(s.mirror ? { mirror: 1 } : {}), material: s.bracketMaterial ?? material, memberArea: s.bracketArea ?? area, mass: mb, ...(s.drag === undefined ? {} : { dragArea: s.drag.bracket }) } },
    {
      id: strut,
      type: 'legstrut',
      params: {
        hingeWidth,
        width: s.strutWidth,
        start: s.offset,
        end,
        shock: s.shock,
        material,
        memberArea: area,
        mass: ms,
        ...(s.crush === undefined ? {} : { crushForce: s.crush.force, crushStroke: s.crush.stroke }),
        ...(s.drag === undefined ? {} : { dragArea: s.drag.strut }),
      },
    },
  ];
  const joins: AssemblyJoin[] = [{ child: bracket, childPort: 'mount', parent: s.parent, parentPort: s.parentPort, clock: 0 }];
  if (s.mirror && s.wheels === undefined) throw new Error(`leg ${s.id}: only a wheeled leg is mirrored (a foot pad is laid for the unmirrored lean)`);
  const sign = s.mirror ? -HINGE_SIGN : HINGE_SIGN;
  const angle = stowAngleOf(s.lean) * sign;
  joins.push({ child: strut, childPort: 'hinge', parent: bracket, parentPort: 'hinge', clock: 0, hinge: sign > 0 ? { min: -0.02, max: six(angle + 0.02) } : { min: six(angle - 0.02), max: 0.02 } });
  const slide = { min: -s.stroke, max: 0, stiffness: s.stiffness, damping: s.damping };
  if (s.wheels === undefined) {
    const foot = `${s.id}Foot`;
    parts.push({ id: foot, type: 'legfoot', params: { end, shock: s.shock, width: s.strutWidth, reach: s.reach, pad: s.pad ?? 0.35, lean: s.lean, material, memberArea: area, mass: mf } });
    joins.push({ child: foot, childPort: 'shock', parent: strut, parentPort: 'shock', clock: 0, slider: slide });
  } else {
    const w = s.wheels;
    const carriage = `${s.id}Carriage`;
    parts.push({ id: carriage, type: 'legcarriage', params: { end, shock: s.shock, width: s.strutWidth, reach: s.reach, track: w.track, stub: w.stub, material, memberArea: area, mass: mf, ...(s.drag === undefined ? {} : { dragArea: s.drag.carriage }) } });
    joins.push({ child: carriage, childPort: 'shock', parent: strut, parentPort: 'shock', clock: 0, slider: slide });
    for (const [side, port] of [['L', 'hubL'], ['R', 'hubR']] as const) {
      const id = `${s.id}Wheel${side}`;
      parts.push({ id, type: 'wheel', params: { rimNodes: w.rimNodes, radius: w.radius, axleLength: w.stub, material, memberArea: w.memberArea, mass: w.mass, ...(s.drag === undefined ? {} : { dragArea: s.drag.wheel }) } });
      joins.push({ child: id, childPort: 'hub', parent: carriage, parentPort: port, clock: 0, hinge: {} });
    }
  }
  const deploy: ActionTarget = { joint: strut, mode: 'servo', scale: 0, rate: s.swingRate, cap: s.swingCap };
  const retract: ActionTarget = { joint: strut, mode: 'servo', scale: angle, rate: s.swingRate, cap: s.swingCap };
  return { parts, joins, strut, deploy, retract, stowAngle: angle };
}

/** The `deploy` and `retract` actions of a list of legs: one action each, a target per leg. Send both at value 1. */
export function swingActions(legs: readonly LegFragment[]): CraftAction[] {
  return [
    { name: 'deploy', targets: legs.map((l) => ({ ...l.deploy })) },
    { name: 'retract', targets: legs.map((l) => ({ ...l.retract })) },
  ];
}

/**
 * `file` with every `leg` part replaced by a compact leg on the same mount: the old leg's id becomes
 * the new leg's id prefix. Returns the new file and the fragments (one per replaced leg, in file order).
 * The craft gains the `deploy` and `retract` actions.
 */
export function withCompactLegs(file: CraftFile, spec: (old: { id: string; parent: string; parentPort: string }) => Omit<LegSpec, 'id' | 'parent' | 'parentPort'>): { file: CraftFile; legs: LegFragment[] } {
  const old = file.parts.filter((p) => p.type === 'leg');
  const replaced = new Set(old.map((p) => p.id));
  const legs: LegFragment[] = [];
  const parts = file.parts.filter((p) => !replaced.has(p.id));
  const joins = file.joins.filter((j) => !replaced.has(j.child));
  for (const p of old) {
    const join = file.joins.find((j) => j.child === p.id);
    if (join === undefined) throw new Error(`the leg ${p.id} is not joined to anything`);
    const f = legFragment({ id: p.id, parent: join.parent, parentPort: join.parentPort, ...spec({ id: p.id, parent: join.parent, parentPort: join.parentPort }) });
    legs.push(f);
    parts.push(...f.parts);
    joins.push(...f.joins);
  }
  return { file: { ...file, parts, joins, actions: [...(file.actions ?? []), ...swingActions(legs)] }, legs };
}

/**
 * `file` with the given gear added (a leg or a wheeled gear each, on the parts and ports they name),
 * and the `deploy` and `retract` actions that swing them all. For an aircraft: the same strut and shock
 * as a lander's leg, with a wheeled carriage and a retract hinge.
 */
export function withGear(file: CraftFile, specs: readonly LegSpec[]): { file: CraftFile; legs: LegFragment[] } {
  const legs = specs.map((s) => legFragment(s));
  return {
    file: { ...file, parts: [...file.parts, ...legs.flatMap((l) => l.parts)], joins: [...file.joins, ...legs.flatMap((l) => l.joins)], actions: [...(file.actions ?? []), ...swingActions(legs)] },
    legs,
  };
}
