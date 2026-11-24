/**
 * Purpose: plan 009, phase 9.4, which wreck pieces become debris: a pure rule over vessel props and
 * island contact, plus a debug overlay as plain data and a count per step.
 * Value: "which pieces become debris" is decided and visible before any piece is drawn as debris (9.5).
 * Reads only the frame input (`props`, vessels, positions, pairs) and the beam ends; no clock, no random.
 */

import type { FrameInput } from './frame-input.ts';
import type { Effect } from './layer.ts';

/** Assumptions, set in 9.4 (plan 009 "Debris"): a piece has at most this many nodes... */
export const MAX_NODES = 12;
/** ...and weighs less than this many kilograms. */
export const MAX_MASS = 40;
/** Speed (m/s) under which a piece counts as at rest. */
export const SETTLE_SPEED = 0.5;
/** Steps a piece must stay at rest to count as settled. */
export const SETTLE_STEPS = 30;
/** A craft pair with a gap up to this many metres is a touch. */
export const TOUCH_GAP = 0.05;
/** A piece whose centre is lower than this many metres (or farther than `LEFT_RANGE` from the origin) has left the scene. */
export const LEFT_BELOW = -100;
export const LEFT_RANGE = 5000;

const NONE = 0xffff_ffff;

/** Pure: is a vessel small enough to be a piece at all? */
export function isSmall(nodes: number, mass: number, maxNodes = MAX_NODES, maxMass = MAX_MASS): boolean {
  return nodes >= 1 && nodes <= maxNodes && mass > 0 && mass < maxMass;
}

/** Pure: has a piece left the scene by its centre alone? */
export function leftScene(c: readonly [number, number, number]): boolean {
  return c[1] < LEFT_BELOW || Math.hypot(c[0], c[1], c[2]) > LEFT_RANGE;
}

/**
 * Pure: the vessels that qualify now, per vessel id. A piece qualifies when it is small, settled (or
 * left the scene), and its island (the vessels reachable through touches) holds no large vessel.
 */
export function qualifying(small: readonly boolean[], alive: readonly boolean[], settled: readonly boolean[], touching: readonly (readonly [number, number])[]): number[] {
  const n = small.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]!]!;
      x = parent[x]!;
    }
    return x;
  };
  for (const [a, b] of touching) if (a < n && b < n) parent[find(a)] = find(b);
  const hasLarge = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) if (alive[i] && !small[i]) hasLarge[find(i)] = true;
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (alive[i] && small[i] && settled[i] && !hasLarge[find(i)]) out.push(i);
  return out;
}

/** One row of the overlay. */
export interface DebrisDebugRow {
  vessel: number;
  nodes: number;
  mass: number;
  centre: [number, number, number];
  /** 0 not small, 1 small and not chosen, 2 chosen. */
  state: 0 | 1 | 2;
}

/** The overlay as plain data: a row per live vessel, chosen ones marked. */
export interface DebrisDebug {
  step: number;
  rows: DebrisDebugRow[];
  chosen: number[];
  /** Pieces chosen at this step. */
  newlyChosen: number[];
}

/** The effect: keeps the chosen set (one-way) and a count per step. */
export class DebrisSelect implements Effect {
  readonly name = 'debris-select';
  readonly #beamEnds: Uint32Array;
  readonly #chosen = new Set<number>();
  readonly #rest = new Map<number, number>();
  readonly #counts: { step: number; chosen: number; added: number }[] = [];
  #last = -1;
  #debug: DebrisDebug = { step: 0, rows: [], chosen: [], newlyChosen: [] };

  readonly #maxNodes: number;
  readonly #maxMass: number;

  /** `beamEnds`: two node indices per beam, to map a pair's beam to its vessel. The limits default to the plan's and exist for tests. */
  constructor(beamEnds: Uint32Array, limits: { maxNodes?: number; maxMass?: number } = {}) {
    this.#beamEnds = beamEnds;
    this.#maxNodes = limits.maxNodes ?? MAX_NODES;
    this.#maxMass = limits.maxMass ?? MAX_MASS;
  }

  /** The chosen vessels, ascending. Once in, never out. */
  get chosen(): number[] {
    return [...this.#chosen].sort((a, b) => a - b);
  }
  /** Chosen total and additions per step seen. */
  get counts(): readonly { step: number; chosen: number; added: number }[] {
    return this.#counts;
  }
  get debug(): DebrisDebug {
    return this.#debug;
  }

  update(input: FrameInput): void {
    if (input.step <= this.#last) return;
    this.#last = input.step;
    const { nodeVessel, ids } = input.vessels;
    const nodes = new Array<number>(ids).fill(0);
    const sum = Array.from({ length: ids }, () => [0, 0, 0] as [number, number, number]);
    for (let i = 0; i < nodeVessel.length; i++) {
      const v = nodeVessel[i]!;
      if (v >= ids) continue;
      nodes[v]!++;
      sum[v]![0] += input.positions[3 * i]!;
      sum[v]![1] += input.positions[3 * i + 1]!;
      sum[v]![2] += input.positions[3 * i + 2]!;
    }
    const props = input.props ?? [];
    const small: boolean[] = [];
    const alive: boolean[] = [];
    const settled: boolean[] = [];
    const rows: DebrisDebugRow[] = [];
    for (let v = 0; v < ids; v++) {
      const p = props[v];
      const live = nodes[v]! > 0 && p !== undefined && p.mass > 0;
      alive.push(live);
      if (!live) {
        small.push(false);
        settled.push(false);
        continue;
      }
      const c: [number, number, number] = [sum[v]![0] / nodes[v]!, sum[v]![1] / nodes[v]!, sum[v]![2] / nodes[v]!];
      const speed = Math.hypot(p.momentum[0], p.momentum[1], p.momentum[2]) / p.mass;
      small.push(isSmall(nodes[v]!, p.mass, this.#maxNodes, this.#maxMass));
      const run = speed < SETTLE_SPEED ? (this.#rest.get(v) ?? 0) + 1 : 0;
      this.#rest.set(v, run);
      settled.push(run >= SETTLE_STEPS || leftScene(c));
      rows.push({ vessel: v, nodes: nodes[v]!, mass: p.mass, centre: c, state: 0 });
    }
    const vesselOfFeature = (kind: number, side: 0 | 1, f: number): number => {
      // Kinds: 0 node/node, 1 node (a) against beam (b), 2 beam/beam.
      const isBeam = kind === 2 || (kind === 1 && side === 1);
      const node = isBeam ? (this.#beamEnds[2 * f] ?? NONE) : f;
      return node < nodeVessel.length ? nodeVessel[node]! : NONE;
    };
    const touching: [number, number][] = [];
    const pr = input.pairs;
    for (let i = 0; i < pr.kind.length; i++) {
      if (pr.gap[i]! > TOUCH_GAP) continue;
      const a = vesselOfFeature(pr.kind[i]!, 0, pr.a[i]!);
      const b = vesselOfFeature(pr.kind[i]!, 1, pr.b[i]!);
      if (a < ids && b < ids && a !== b) touching.push([a, b]);
    }
    const added: number[] = [];
    for (const v of qualifying(small, alive, settled, touching)) {
      if (!this.#chosen.has(v)) {
        this.#chosen.add(v);
        added.push(v);
      }
    }
    for (const r of rows) r.state = this.#chosen.has(r.vessel) ? 2 : small[r.vessel] ? 1 : 0;
    this.#counts.push({ step: input.step, chosen: this.#chosen.size, added: added.length });
    this.#debug = { step: input.step, rows, chosen: this.chosen, newlyChosen: added };
  }
}
