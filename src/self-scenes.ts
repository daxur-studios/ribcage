/**
 * Purpose: the self-collision scenes of the craft page (plan 016, phase 16.7): the compact-leg hopper
 * with one bracket beam left, dropped so the leg is driven up into the hull, and the reference plane
 * in a soft crash with its right wing root cut to two beams.
 * Value: the page, the L2 to L6 tests and the demo play the same scenes; the page's toggle turns
 * self-collision on or off for the same setup.
 */

import { CommandBatch } from './commands.ts';
import { compileCraft } from './parts/assemble.ts';
import type { Craft } from './parts/assemble.ts';
import { loadCraft } from './parts/craft-file.ts';
import { compileTerrain, flatTerrain } from './terrain.ts';
import type { Flight } from './flight.ts';
import { PAD, prepareDrop } from './landing.ts';
import { compactHopperText } from './mech-scenes.ts';
import type { Scenario } from './craft-page.ts';

/** A scene made ready to play: its setup, a per-step script and the beams the script cuts on purpose. */
export interface SelfScene {
  name: string;
  craft: Craft;
  setup: CommandBatch;
  /** Commands for step `step` (0-based, applied before that step), or nothing. */
  script?: (batch: CommandBatch, step: number) => void;
  /** Beams the script cuts on purpose: they are broken from their step on, as far as the oracle is concerned. */
  cuts?: (step: number) => readonly number[];
  /** Tree-entry ids of the parts a reading is about (for the report); null for all parts. */
  watch?: string[] | null;
}

const DEG = Math.PI / 180;

export interface WingCrash {
  /** Sink rate at touchdown, m/s. */
  sink: number;
  /** Bank before the touchdown, degrees, right wing down. */
  bank: number;
  /** Forward speed along +z, m/s. */
  forward: number;
  /** Nose-up pitch, degrees. */
  pitch: number;
  /**
   * Beams of the right wing's root (the 12 fuselage-to-wing beams) cut on purpose `lead` steps
   * before touchdown, leaving this many. `null` cuts nothing: the ground does the damage.
   */
  rootKeep: number | null;
  lead: number;
  /** The page's version (16.7): send the collision surface, tags and self-collision (`self`) with the setup. Default off. */
  collide?: boolean;
  self?: boolean;
}

/** Defaults of the soft crash landing. */
export const SOFT_WING: WingCrash = { sink: 3, bank: 25, forward: 0, pitch: 0, rootKeep: null, lead: 3 };

/**
 * The reference plane in a slow, soft crash landing on flat rock. The plane is banked (right wing
 * down) and pitched, set just above the ground so its lowest point is `drop` metres up, and
 * launched at `sink` m/s downward and `forward` m/s along +z (the launch of `preparePlaneFlight`: one
 * force on every node, weight cancelled for one step). It has no air: at these speeds the
 * air does not matter, and the touchdown is what is judged.
 */
export function softWingCrash(planeText: string, o: Partial<WingCrash> = {}): SelfScene {
  const p = { ...SOFT_WING, ...o };
  const loaded = loadCraft(planeText);
  const base = loaded.craft;
  // Turn about the centre of the node masses: bank about +z (right wing is +x, so right wing down is a turn from +x towards -y), then pitch about +x.
  let mass = 0;
  const c = [0, 0, 0];
  for (const n of base.nodes) {
    mass += n.mass;
    c[0]! += n.mass * n.x;
    c[1]! += n.mass * n.y;
    c[2]! += n.mass * n.z;
  }
  for (let k = 0; k < 3; k++) c[k]! /= mass;
  const sb = Math.sin(p.bank * DEG);
  const cb = Math.cos(p.bank * DEG);
  const sp = Math.sin(p.pitch * DEG);
  const cp = Math.cos(p.pitch * DEG);
  const turned = base.nodes.map((n) => {
    const x0 = n.x - c[0]!;
    const y0 = n.y - c[1]!;
    const z0 = n.z - c[2]!;
    const x1 = x0 * cb + y0 * sb;
    const y1 = -x0 * sb + y0 * cb;
    const y2 = y1 * cp - z0 * sp;
    const z2 = y1 * sp + z0 * cp;
    return { ...n, x: x1, y: y2, z: z2 };
  });
  let low = Infinity;
  for (const n of turned) low = Math.min(low, n.y - n.radius);
  const drop = 0.4;
  const nodes = turned.map((n) => ({ ...n, y: n.y - low + drop }));
  const craft: Craft = { ...base, nodes };
  const ground = flatTerrain(9, 9, -100, -100, 25);
  const setup = new CommandBatch();
  compileTerrain(setup, ground);
  compileCraft(setup, craft, { segments: true, rigid: true, aero: false, hull: false, wheelContact: false, ...(p.collide ? { collide: true, selfCollide: p.self ?? true } : {}) });
  setup.setSleeping(true);
  for (const [i, n] of craft.nodes.entries()) setup.addForce(i, 0, n.mass * 9.81 - (n.mass * p.sink) / (1 / 60), (n.mass * p.forward) / (1 / 60));
  // The right wing's root: the beams between the fuselage and wingR.
  const owner = (n: number): string => craft.tree.find((t) => t.nodeOf.includes(n))!.id;
  const root: number[] = [];
  for (const [i, b] of craft.beams.entries()) {
    const x = owner(b.a);
    const y = owner(b.b);
    if ((x === 'wingR' && y === 'fuselage') || (x === 'fuselage' && y === 'wingR')) root.push(i);
  }
  // Touchdown: from `drop` above, at `sink` m/s with gravity.
  const g = 9.81;
  const tTouch = (-p.sink + Math.sqrt(p.sink * p.sink + 2 * g * drop)) / g;
  const touch = Math.max(1, Math.round(tTouch * 60));
  const at = Math.max(0, touch - p.lead);
  const cut = p.rootKeep === null ? [] : root.slice(p.rootKeep);
  return {
    name: `soft-wing-${p.sink}-bank${p.bank}${p.rootKeep === null ? '' : `-cut${root.length - p.rootKeep}`}`,
    craft,
    setup,
    script: cut.length === 0 ? undefined : (b, s) => {
      if (s === at) for (const k of cut) b.breakBeam(k);
    },
    cuts: cut.length === 0 ? undefined : (s) => (s === at ? cut : []),
    watch: ['wingR', 'fuselage'],
  };
}


// ---- the page's scenes ------------------------------------------------------------------------

/** The page's self-collision scenes: the compact leg driven into the hull, and the soft wing crash. */
export type SelfKind = 'selfleg' | 'selfwing';
export const SELF_KINDS: readonly SelfKind[] = ['selfleg', 'selfwing'];

/** Touchdown speed of the page's leg scene, m/s (the leg-cut tests' 3 m/s). */
export const SELF_LEG_SPEED = 3;
/** The step before the foot's touchdown at which the leg's bracket is cut to one beam (found with `touchStep`: touchdown minus three). */
export const SELF_LEG_CUT_STEP = 14;

/** The page's wing crash: the soft crash landing, sink 3 m/s, bank 20 degrees, 20 m/s forward, root cut to two beams. */
export const SELF_WING: Partial<WingCrash> = { sink: 3, bank: 20, forward: 20, rootKeep: 2 };

/** Beams between leg `leg`'s bracket and the rest of the craft, in beam order. */
function bracketLinks(craft: Craft, leg: number): number[] {
  const ownerOf = (n: number): string => craft.tree.find((t) => t.nodeOf.includes(n))!.id;
  const bracket = `leg${leg}Bracket`;
  const links: number[] = [];
  for (const [i, b] of craft.beams.entries()) if ((ownerOf(b.a) === bracket) !== (ownerOf(b.b) === bracket)) links.push(i);
  return links;
}

/** The compact-leg hopper dropped at `SELF_LEG_SPEED` with leg 0's bracket cut to one beam at `SELF_LEG_CUT_STEP`: the leg is driven up into the hull. `on` turns self-collision on. */
export function selfLegScenario(hopperText: string, on: boolean): Scenario {
  const flight = prepareDrop(compactHopperText(hopperText), PAD, SELF_LEG_SPEED, undefined, { sleeping: true, collide: true, selfCollide: on });
  const cut = bracketLinks(flight.loaded.craft, 0).slice(1);
  return {
    kind: 'selfleg',
    flight,
    script: (b, s) => {
      if (s === SELF_LEG_CUT_STEP) for (const k of cut) b.breakBeam(k);
    },
    steps: null,
    self: on,
    view: [8, 3, 11],
  };
}

/** The plane in the soft wing crash (`SELF_WING`). `on` turns self-collision on. */
export function selfWingScenario(planeText: string, on: boolean): Scenario {
  const scene = softWingCrash(planeText, { ...SELF_WING, collide: true, self: on });
  const loaded = loadCraft(planeText);
  const flight: Flight = { loaded: { ...loaded, craft: scene.craft }, field: flatTerrain(9, 9, -100, -100, 25), setup: scene.setup, thrusterCount: 0, segmentOf: null };
  return { kind: 'selfwing', flight, script: scene.script ?? null, steps: null, self: on, view: [-16, 6, -24] };
}
