/**
 * Purpose: a wheeled craft at rest on a runway in its ground stance (Plan 017, 17.1). A craft whose
 * gear holds the nose up (the gear plane sits nose-high so its wing lifts it off without rotating)
 * cannot be spawned level: it would rest on its long gear alone and fall back onto the short one,
 * and `prepareDrop` refuses such a pose. `prepareRunway` turns the assembled craft nose-up about +x
 * by the angle at which every wheel set touches together, then lowers it until it just touches.
 * Value: the take-off scenes start from rest on all their wheels, with no settling drop.
 *
 * The turn is the same move as the air start's (`preparePlaneFlight`), a host-side rigid rotation
 * of the node positions before the craft is compiled; every other piece of the craft is indexed by
 * node, so nothing else moves. The angle is found with `+ - * / sqrt` only, so it is the same on
 * every machine.
 */

import { CommandBatch } from './commands.ts';
import type { Flight, FlightOptions } from './flight.ts';
import { compileCraft, type Craft } from './parts/assemble.ts';
import { loadCraft } from './parts/craft-file.ts';
import { assertStance } from './pose.ts';
import { compileTerrain, flatTerrain, heightAt, type Terrain } from './terrain.ts';

/** The runway's length in metres along +z from its start (Plan 017's open question: lift-off inside 400 m). */
export const RUNWAY_LENGTH = 400;

/** A flat rock strip that holds the runway with room to spare on every side: x and z from -100 to 700 m. */
export function runwayField(): Terrain {
  return flatTerrain(2, 2, -100, -100, 800, 0.8);
}

/** Where the craft starts: its lowest point at z = 0 (the runway's start) on the centre line, facing +z. */
export interface RunwayStart extends Flight {
  /** The ground stance: nose-up turn in degrees (host readout) and its tangent (what was applied). */
  stanceDegrees: number;
  stanceSlope: number;
}

/** Lowest point (node height minus radius) and its z over a set of nodes, at positions `p`. */
function lowest(craft: Craft, nodes: readonly number[], p: ArrayLike<number>): [number, number] {
  let y = Infinity;
  let z = 0;
  for (const i of nodes) {
    const h = p[3 * i + 1]! - craft.nodes[i]!.radius;
    if (h < y) {
      y = h;
      z = p[3 * i + 2]!;
    }
  }
  return [y, z];
}

/** The node positions turned nose-up (+z toward +y) about x by the slope `t` (tangent of the angle). */
function turned(craft: Craft, t: number): Float64Array {
  const c = 1 / Math.sqrt(1 + t * t);
  const s = t * c;
  const out = new Float64Array(3 * craft.nodes.length);
  for (const [i, n] of craft.nodes.entries()) {
    out[3 * i] = n.x;
    out[3 * i + 1] = n.y * c + n.z * s;
    out[3 * i + 2] = n.z * c - n.y * s;
  }
  return out;
}

/**
 * The slope (tangent of the nose-up angle) at which the craft's foremost and aftmost wheels touch
 * level ground together. A craft with no wheel, or with all its wheels at one z, gets 0.
 */
export function stanceSlope(craft: Craft): number {
  const wheels = craft.tree.filter((t) => t.type === 'wheel');
  if (wheels.length < 2) return 0;
  const nodesOf = (id: string) => [...new Set(craft.tree.find((t) => t.id === id)!.nodeOf)];
  const zOf = (id: string) => {
    const ns = nodesOf(id);
    return ns.reduce((a, i) => a + craft.nodes[i]!.z, 0) / ns.length;
  };
  const zs = wheels.map((w) => zOf(w.id));
  const front = wheels.filter((_, k) => zs[k]! >= Math.max(...zs) - 0.5).flatMap((w) => nodesOf(w.id));
  const back = wheels.filter((_, k) => zs[k]! <= Math.min(...zs) + 0.5).flatMap((w) => nodesOf(w.id));
  if (front.some((i) => back.includes(i))) return 0;
  let t = 0;
  // The lowest rim node moves round the rim as the craft turns, so the gap is solved a few times.
  for (let k = 0; k < 6; k++) {
    const p = turned(craft, t);
    const [yf, zf] = lowest(craft, front, p);
    const [yb, zb] = lowest(craft, back, p);
    const d = -(yf - yb) / (zf - zb);
    t = (t + d) / (1 - t * d);
  }
  return t;
}

/**
 * The craft file on the runway: turned to its stance, its lowest point just touching the rock at
 * the runway's start, x = 0, facing +z (the file's yaw and place are replaced). Checks the craft
 * stands as turned (`assertStance`). `options` as `prepareFlight`'s, with wheels and rigid on by
 * default; nothing but the turned positions differs from `prepareFlight`.
 */
export function prepareRunway(craftText: string, field: Terrain = runwayField(), options: FlightOptions = {}): RunwayStart {
  const loaded = loadCraft(craftText);
  const t = stanceSlope(loaded.craft);
  const p = turned(loaded.craft, t);
  let low = Infinity;
  let zMin = Infinity;
  let cx = 0;
  let mass = 0;
  for (const [i, n] of loaded.craft.nodes.entries()) {
    low = Math.min(low, p[3 * i + 1]! - n.radius - heightAt(field, p[3 * i]!, p[3 * i + 2]!));
    zMin = Math.min(zMin, p[3 * i + 2]!);
    cx += n.mass * p[3 * i]!;
    mass += n.mass;
  }
  cx /= mass;
  const nodes = loaded.craft.nodes.map((n, i) => ({ ...n, x: p[3 * i]! - cx, y: p[3 * i + 1]! - low, z: p[3 * i + 2]! - zMin }));
  const craft: Craft = { ...loaded.craft, nodes };
  const at = new Float64Array(3 * nodes.length);
  for (const [i, n] of nodes.entries()) {
    at[3 * i] = n.x;
    at[3 * i + 1] = n.y;
    at[3 * i + 2] = n.z;
  }
  if (options.stance ?? true) assertStance(craft, at, field);
  const setup = new CommandBatch();
  compileTerrain(setup, field);
  const rigid = options.rigid ?? true;
  const segments = options.segments ?? rigid;
  const segmentOf = compileCraft(setup, craft, { segments, rigid, aero: options.aero ?? rigid, hull: options.hull ?? false, wheelContact: options.wheelContact ?? true, ...(options.collide ? { collide: true, selfCollide: options.selfCollide ?? true } : {}) });
  if (segments && (options.sleeping ?? rigid)) setup.setSleeping(true);
  // Degrees for the readout only (host side, not sent): atan by its series is not needed, the slope is small.
  const deg = (Math.atan(t) * 180) / Math.PI;
  return { loaded: { ...loaded, craft }, field, setup, thrusterCount: craft.thrusters.length, segmentOf, stanceDegrees: deg, stanceSlope: t };
}
