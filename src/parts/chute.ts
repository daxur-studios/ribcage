/**
 * Purpose: plan 023, phase 23.4: the parachute's canopy as core commands. A ring of light nodes and
 * an apex joined by ordinary beams at their open lengths, rope lines from the ring to one craft
 * node, a tie group holding the packed canopy on the craft, an aero plate over the canopy nodes,
 * and `CMD_ADD_CHUTE`, which packs it.
 * Value: one builder for every scene and for a consuming game, so a chute is always the same shape
 * of records: canopy beams then lines, back to back, as the core asks.
 *
 * The indices the records refer to are not known while a batch is built, so the builder takes the
 * world's counts before the batch (`ChuteBase`); `chuteBase` reads them from a world the setup was
 * applied to.
 */

import { CMD_ADD_AERO_ELEMENT, CMD_ADD_BREAK_GROUP, type CommandBatch, COMMAND_BYTES, REJECTED } from '../commands.ts';
import type { ApplyResult } from '../core.ts';
import type { World } from '../world.ts';

type V3 = readonly [number, number, number];

/** The open canopy and its lines. */
export interface ChuteSpec {
  /** Ring radius open, metres. */
  radius: number;
  /** Apex height over the ring open, metres. */
  dome: number;
  /** Rope line length, ring node to the craft node, metres. */
  line: number;
  /** Plate area open, m² (the plate's drag is `q · area · deploy · 1.2` face on). */
  area: number;
  /** Mass of each canopy node, kg (9 nodes). */
  nodeMass: number;
  /** Share of the open size when packed, in (0, 1]. */
  packed: number;
  /** Line strain at which a line snaps. */
  lineBreak: number;
  /** Line compliance, as `BeamSpec.compliance`. */
  lineCompliance: number;
}

/** Ring nodes per canopy. */
export const CHUTE_RING = 8;
/** Canopy beams per canopy: ring edges, spokes, ring chords two apart, and four diameters. */
export const CHUTE_CANOPY_BEAMS = 3 * CHUTE_RING + CHUTE_RING / 2;
/** Canopy beam compliance and damping (stiff cloth on light nodes, as in `core/tests/chute.rs`). */
const CANOPY_COMPLIANCE = 1e-7;
const CANOPY_DAMPING = 200;
/** Break strain for beams meant never to break. */
const UNBREAKABLE = 10;
/** Packed canopy height over the craft node, metres. */
const PACK_GAP = 0.5;
/** Node radius of the canopy nodes, metres. */
const CANOPY_RADIUS = 0.1;

/** World counts before the chute's records. */
export interface ChuteBase {
  nodes: number;
  beams: number;
  elements: number;
  groups: number;
}

/**
 * The counts after `setup` was applied to a fresh `world` (`result` is what `apply` returned). Nodes
 * and beams are read from the world; aero elements and break groups are counted from the accepted
 * records, as the world has no count for them before a step.
 */
export function chuteBase(world: World, setup: CommandBatch, result: ApplyResult): ChuteBase {
  const v = new DataView(setup.bytes.buffer, setup.bytes.byteOffset, setup.bytes.byteLength);
  let groups = 0;
  let elements = 0;
  for (let i = 0; i < setup.count; i++) {
    if (result.results[i] === REJECTED) continue;
    const kind = v.getUint32(i * COMMAND_BYTES, true);
    if (kind === CMD_ADD_BREAK_GROUP) groups++;
    if (kind === CMD_ADD_AERO_ELEMENT) elements++;
  }
  return { nodes: world.nodeCount, beams: world.beamCount, elements, groups };
}

/** Indices of a built chute. */
export interface ChuteParts {
  chute: number;
  plate: number;
  /** Ring nodes then the apex. */
  nodes: number[];
  firstBeam: number;
  /** First line beam; the lines are `CHUTE_RING` beams from here. */
  firstLine: number;
  tieGroup: number;
}

/**
 * Appends a packed chute on craft node `anchor` (at `at`, world metres) to `batch`, the batch's
 * records landing on a world with counts `base`. The canopy packs `PACK_GAP` above the node; a
 * deploy breaks the tie and the canopy opens from there. The chute is chute 0 of the world when it
 * is the first.
 */
export function addChute(batch: CommandBatch, base: ChuteBase, anchor: number, at: V3, spec: ChuteSpec, chuteIndex = 0): ChuteParts {
  const nodes: number[] = [];
  const y = at[1] + PACK_GAP;
  const open = (j: number): V3 => {
    const a = ((j % CHUTE_RING) * 2 * Math.PI) / CHUTE_RING;
    return [spec.radius * Math.cos(a), 0, spec.radius * Math.sin(a)];
  };
  const inv = 1 / spec.nodeMass;
  for (let j = 0; j < CHUTE_RING; j++) {
    const p = open(j);
    batch.addNode(at[0] + p[0] * spec.packed, y, at[2] + p[2] * spec.packed, inv, CANOPY_RADIUS);
    nodes.push(base.nodes + j);
  }
  batch.addNode(at[0], y + spec.dome * spec.packed, at[2], inv, CANOPY_RADIUS);
  const apex = base.nodes + CHUTE_RING;
  nodes.push(apex);
  const ring = nodes.slice(0, CHUTE_RING);
  const top: V3 = [0, spec.dome, 0];
  const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const cloth = (a: number, b: number, rest: number) =>
    batch.addBeam(a, b, { rest, compliance: CANOPY_COMPLIANCE, damping: CANOPY_DAMPING, yieldStrain: UNBREAKABLE, breakStrain: UNBREAKABLE });
  let beams = 0;
  for (let j = 0; j < CHUTE_RING; j++) {
    cloth(ring[j]!, ring[(j + 1) % CHUTE_RING]!, dist(open(j + 1), open(j)));
    cloth(ring[j]!, apex, dist(top, open(j)));
    cloth(ring[j]!, ring[(j + 2) % CHUTE_RING]!, dist(open(j + 2), open(j)));
    beams += 3;
  }
  for (let j = 0; j < CHUTE_RING / 2; j++) {
    cloth(ring[j]!, ring[j + CHUTE_RING / 2]!, 2 * spec.radius);
    beams++;
  }
  const firstBeam = base.beams;
  const firstLine = firstBeam + beams;
  for (let j = 0; j < CHUTE_RING; j++) {
    batch.addBeam(ring[j]!, anchor, { rest: spec.line, compliance: spec.lineCompliance, damping: 0, yieldStrain: UNBREAKABLE, breakStrain: spec.lineBreak });
  }
  for (let j = 0; j < CHUTE_RING; j++) batch.setBeamRope(firstLine + j, true);
  // The tie: ring to the anchor at the packed distance, one break group.
  const firstTie = firstLine + CHUTE_RING;
  for (let j = 0; j < CHUTE_RING; j++) {
    const p = open(j);
    const d = Math.hypot(p[0] * spec.packed, PACK_GAP, p[2] * spec.packed);
    batch.addBeam(ring[j]!, anchor, { rest: d, compliance: CANOPY_COMPLIANCE, damping: 100, yieldStrain: UNBREAKABLE, breakStrain: UNBREAKABLE });
  }
  const tieGroup = base.groups;
  batch.addBreakGroup(1);
  for (let j = 0; j < CHUTE_RING; j += 4) batch.addGroupBeams(tieGroup, [0, 1, 2, 3].map((k) => firstTie + j + k));
  // The plate over every canopy node; its friction equals its normal coefficient, so a tilted
  // canopy drags like a bluff body instead of gliding like a wing (ER 023, 23.4).
  const plate = base.elements;
  batch.addAeroElement(3, [spec.area, 1.2]);
  for (const n of nodes) batch.addAeroNode(plate, n, 1);
  batch.setAeroFrame(plate, [ring[0]!, ring[4]!, ring[2]!, ring[6]!]);
  batch.addChute(plate, firstBeam, beams, CHUTE_RING, spec.packed, tieGroup);
  return { chute: chuteIndex, plate, nodes, firstBeam, firstLine, tieGroup };
}
