/**
 * Purpose: a cable as one physical thing: rope beams between two nodes, with weight, stretch,
 * strength and thickness, that air, water, engine streams and blasts all push.
 * Value: one builder for every cable, stay, tow line and tether, so none is left out of the wind
 * because its scene forgot to declare it.
 *
 * Nothing here is new physics. A length of cable is a rope beam (plan 023, 23.3) carrying a body
 * station with only a plan area (plan 006, 6.2): drag square to the line, none along it. The
 * shared air and the water both read that element.
 *
 * `Cable` (`../cable.ts`) is the other kind: a straight, weightless line hooked on, reeled and let go
 * while the world runs, which the wind misses.
 *
 * A strut is an ordinary beam (`member` gives its numbers). `addLineDrag` puts one in the wind too.
 */

import type { CommandBatch } from '../commands.ts';
import { AERO_STATION } from './aero.ts';

type V3 = readonly [number, number, number];

/** Drag coefficient of a round line square to the flow. */
export const CABLE_CD = 1.2;
/** The station's crossflow factor times its cylinder coefficient (`ETA * C_DC`, core/src/aero.rs). */
const STATION_CROSSFLOW = 0.7 * 1.2;
/** Slot 5 of an aero element: no force once its nodes belong to separate pieces. */
const REQUIRE_CONNECTED = 1;
/** A cable never stretches for good: it snaps first. */
const NO_YIELD = 10;

/** A rope's make, as numbers over its full round section (strands and gaps together). */
export interface CableMaterial {
  /** Pull per unit strain and area, Pa. */
  youngPa: number;
  /** kg/m³. */
  density: number;
  /** Strain at which it snaps. */
  breakStrain: number;
}

/** **[draft numbers]**: typical rope of each kind, for feel, not from one maker's table. */
export const CABLE_MATERIALS = {
  /** Heavy and barely stretches. */
  steel: { youngPa: 90e9, density: 5000, breakStrain: 0.01 },
  /** Light and stretches a fifth of its length before it snaps, so it takes up a jerk. */
  nylon: { youngPa: 1.2e9, density: 790, breakStrain: 0.2 },
  /** Nearly as strong as steel at an eighth of the weight (HMPE). */
  hmpe: { youngPa: 25e9, density: 640, breakStrain: 0.035 },
} as const satisfies Record<string, CableMaterial>;
export type CableMaterialId = keyof typeof CABLE_MATERIALS;

/** One cable's own numbers. `cableSpec` gives them for a material and a thickness. */
export interface CableSpec {
  /** Thickness, metres: what the air, water and blasts push on, and the contact size. */
  diameterM: number;
  kgPerM: number;
  /** Axial stiffness, N per unit strain. */
  stiffnessN: number;
  breakStrain: number;
}

export function cableSpec(material: CableMaterialId, diameterM: number): CableSpec {
  const m = CABLE_MATERIALS[material];
  if (m === undefined) throw new Error(`unknown cable material "${String(material)}"`);
  if (!(diameterM > 0) || !Number.isFinite(diameterM)) throw new Error(`a cable's diameter must be a positive number, not ${diameterM}`);
  const area = Math.PI / 4 * diameterM * diameterM;
  return { diameterM, kgPerM: m.density * area, stiffnessN: m.youngPa * area, breakStrain: m.breakStrain };
}

/** World counts before the cable's records. `elements` is the aero element count. */
export interface CableBase { nodes: number; beams: number; elements: number }

/** A cable end: a node that exists, and where it is. */
export interface CableEnd { node: number; at: V3 }

/** How a cable is strung. */
export interface CableStringing {
  segments: number;
  /** Rest length over the straight distance. Below 1 is tight, above 1 hangs slack. Default 1. */
  slack?: number;
  /** N s/m on each length. Default 0. */
  damping?: number;
  /** Let it touch other craft. Default true. */
  collide?: boolean;
}

export interface CableParts {
  /** End to end, both given ends included. */
  nodes: number[];
  firstBeam: number;
  firstElement: number;
  segments: number;
  /** World counts after the cable. */
  next: CableBase;
}

/**
 * Drag on a straight line of the given thickness between two nodes, square to the line. For a
 * cable's length or a bare strut. Adds aero element `element`.
 */
export function addLineDrag(batch: CommandBatch, element: number, a: number, b: number, diameterM: number, lengthM: number): void {
  batch.addAeroElement(AERO_STATION, [0, 0, 0, CABLE_CD * diameterM * lengthM / STATION_CROSSFLOW, 0, REQUIRE_CONNECTED]);
  batch.addAeroNode(element, a, 1);
  batch.addAeroNode(element, b, 1);
  batch.setAeroFrame(element, [a, b]);
}

/**
 * Appends a cable between two existing nodes. Its weight sits on the nodes between them, so give
 * it at least two segments if it should sag, sway or bow. Each length feels the wind at its own
 * middle, so a jet or gust front narrower than a length can slip between two of them. The host still adds gravity where the
 * world has none of its own.
 */
export function addCable(batch: CommandBatch, base: CableBase, from: CableEnd, to: CableEnd, spec: CableSpec, options: CableStringing): CableParts {
  const { segments, slack = 1, damping = 0, collide = true } = options;
  if (!Number.isInteger(segments) || segments < 1) throw new Error(`a cable needs a whole number of segments, not ${segments}`);
  const straight = Math.hypot(to.at[0] - from.at[0], to.at[1] - from.at[1], to.at[2] - from.at[2]);
  if (!(straight > 0) || !(slack > 0)) throw new Error('a cable needs some length');
  const rest = straight * slack / segments;
  const nodes = [from.node];
  for (let i = 1; i < segments; i++) {
    const t = i / segments, p = (k: 0 | 1 | 2) => from.at[k] + (to.at[k] - from.at[k]) * t;
    batch.addNode(p(0), p(1), p(2), 1 / (spec.kgPerM * rest), spec.diameterM / 2);
    nodes.push(base.nodes + i - 1);
  }
  nodes.push(to.node);
  for (let i = 0; i < segments; i++) {
    const a = nodes[i]!, b = nodes[i + 1]!, beam = base.beams + i;
    batch.addBeam(a, b, { rest, compliance: rest / spec.stiffnessN, damping, yieldStrain: NO_YIELD, breakStrain: spec.breakStrain });
    batch.setBeamRope(beam, true);
    batch.setBeamBlastWidth(beam, spec.diameterM);
    addLineDrag(batch, base.elements + i, a, b, spec.diameterM, rest);
  }
  // One record holds 144 flags.
  if (collide) for (let i = 0; i < segments; i += 144) batch.setCollide('beams', base.beams + i, Array<boolean>(Math.min(144, segments - i)).fill(true));
  return {
    nodes, firstBeam: base.beams, firstElement: base.elements, segments,
    next: { nodes: base.nodes + segments - 1, beams: base.beams + segments, elements: base.elements + segments },
  };
}

/** Stud-link chain by weight. Its weight is what softens an anchor line. */
export function chainSpec(kgPerM: number): CableSpec {
  if (!(kgPerM > 0) || !Number.isFinite(kgPerM)) throw new Error(`a chain's weight must be a positive number, not ${kgPerM}`);
  // Two bars side by side in steel, with half the length again in overlapping links.
  const bar = Math.sqrt(kgPerM / (7850 * Math.PI / 2 * 1.5));
  return { diameterM: 2.5 * bar, kgPerM, stiffnessN: 5e10 * bar * bar, breakStrain: 0.01 };
}

export interface AnchorLineOptions {
  /** Length of rope at the top and of chain at the bottom, metres. */
  ropeM: number;
  chainM: number;
  rope: CableSpec;
  chain: CableSpec;
  /** Lengths in the rope, and again in the chain. Default 8. */
  segments?: number;
  anchorKg: number;
}

export interface AnchorLineParts {
  /** From the anchor up to the craft's own node. */
  nodes: number[];
  /** The loose node on the ground end. */
  anchor: number;
  /** The rope length at the craft. Break it to let the line go. */
  topBeam: number;
  /** World counts after the line. */
  next: CableBase;
}

/**
 * Drops an anchor from a craft: rope at the craft end, chain at the ground end, packed in a short
 * stack under `from` so that it falls and pulls itself out. Nothing is pinned. Weight and ground
 * friction hold the anchor, and the chain lying on the ground adds to that. A pull has to lift the
 * chain before the line goes tight, so gusts arrive softly. Too strong a pull drags the anchor.
 */
export function addAnchorLine(batch: CommandBatch, base: CableBase, from: CableEnd, options: AnchorLineOptions): AnchorLineParts {
  const { ropeM, chainM, rope, chain, segments = 8, anchorKg } = options;
  if (!(ropeM > 0) || !(chainM > 0) || !(anchorKg > 0)) throw new Error('an anchor line needs rope, chain and an anchor');
  const [x, y, z] = from.at, stack = 1.5;
  const join: CableEnd = { node: base.nodes + 1, at: [x, y - stack, z] };
  const anchor: CableEnd = { node: base.nodes, at: [x, y - 2 * stack, z] };
  batch.addNode(...anchor.at, 1 / anchorKg, 0.3);
  // The join carries half a length from each side.
  batch.addNode(...join.at, 2 * segments / (ropeM * rope.kgPerM + chainM * chain.kgPerM), chain.diameterM / 2);
  const low = addCable(batch, { ...base, nodes: base.nodes + 2 }, anchor, join, chain, { segments, collide: false, slack: chainM / stack });
  const high = addCable(batch, low.next, join, from, rope, { segments, collide: false, slack: ropeM / stack });
  return { nodes: [...low.nodes, ...high.nodes.slice(1)], anchor: anchor.node, topBeam: high.next.beams - 1, next: high.next };
}
