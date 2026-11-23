/**
 * Purpose: seam tables and the tear tracker (plan 009, phase 9.1). A seam is the set of beams joining
 * a child segment to its parent (plan 005). The table holds, per seam, its beams and the vertex sets
 * of the two sides; the tracker learns from break events alone which seams are open and at what step.
 * Value: 9.2 (cut meshes) and 9.3 (particles) need to know exactly when a seam opens. A seam is open
 * when every one of its beams is broken; an interior break (a beam inside one segment) never opens a
 * seam. Read-only: the table is built from copies the page already has, and nothing here can write.
 */

import type { Effect } from './layer.ts';
import type { FrameInput } from './frame-input.ts';

/** `core.ts` `EVENT_BREAK`, copied here because effects may not value-import the core (the test checks they agree). */
export const BREAK_EVENT = 2;

/** The segment data the table is built from (a subset of the core's `SegmentView`, as copies). */
export interface SeamSegments {
  /** Segment per node slot (a value at or above `parent.length` means none). */
  readonly nodeSegment: Readonly<Uint32Array>;
  /** Parent segment per segment (a value at or above `parent.length` for a root). */
  readonly parent: Readonly<Uint32Array>;
  /** Per seam: the parent segment and the child segment. */
  readonly seamA: Readonly<Uint32Array>;
  readonly seamB: Readonly<Uint32Array>;
}

/** One seam: its beams, the two sides' vertices (node slots) and its two segments. */
export interface Seam {
  readonly index: number;
  readonly parentSegment: number;
  readonly childSegment: number;
  /** Beam indices joining the two segments, ascending. */
  readonly beams: readonly number[];
  /** Nodes on the parent side: the seam's tree minus the child's subtree, ascending. */
  readonly parentVertices: Readonly<Uint32Array>;
  /** Nodes of the child's subtree, ascending. */
  readonly childVertices: Readonly<Uint32Array>;
}

/** All seams of a craft set, with the beam to seam lookup. */
export interface SeamTable {
  readonly seams: readonly Seam[];
  /** Seam per beam index (-1 for a beam that is in no seam); beams past the table's length are in none. */
  readonly seamOfBeam: Readonly<Int32Array>;
}

/**
 * Builds the table from the page's segment copies and the beam ends (two node indices per beam).
 * A beam is in a seam when its two end nodes lie in the seam's two segments (either way round),
 * the same rule as the core's `beam_seam`. A seam with no beams stays in the table and never opens.
 */
export function buildSeamTable(segments: SeamSegments, beamEnds: Readonly<Uint32Array>): SeamTable {
  const segs = segments.parent.length;
  const nodes = segments.nodeSegment.length;
  const beamCount = beamEnds.length >> 1;
  const key = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const seamByPair = new Map<string, number>();
  for (let k = 0; k < segments.seamA.length; k++) seamByPair.set(key(segments.seamA[k]!, segments.seamB[k]!), k);

  const beamsOf: number[][] = Array.from({ length: segments.seamA.length }, () => []);
  const seamOfBeam = new Int32Array(beamCount).fill(-1);
  for (let b = 0; b < beamCount; b++) {
    const sa = segments.nodeSegment[beamEnds[b * 2]!];
    const sb = segments.nodeSegment[beamEnds[b * 2 + 1]!];
    if (sa === undefined || sb === undefined || sa >= segs || sb >= segs || sa === sb) continue;
    const k = seamByPair.get(key(sa, sb));
    if (k === undefined) continue;
    beamsOf[k]!.push(b);
    seamOfBeam[b] = k;
  }

  // Root of each segment and whether `s` is in the subtree of `c`: walk the parent chain (trees are shallow).
  const rootOf = new Uint32Array(segs);
  for (let s = 0; s < segs; s++) {
    let r = s;
    for (let guard = 0; guard < segs && segments.parent[r]! < segs; guard++) r = segments.parent[r]!;
    rootOf[s] = r;
  }
  const inSubtree = (s: number, c: number): boolean => {
    let x = s;
    for (let guard = 0; guard <= segs; guard++) {
      if (x === c) return true;
      const p = segments.parent[x]!;
      if (p >= segs) return false;
      x = p;
    }
    return false;
  };

  const seams: Seam[] = [];
  for (let k = 0; k < segments.seamA.length; k++) {
    const child = segments.seamB[k]!;
    const parent = segments.seamA[k]!;
    const root = child < segs ? rootOf[child]! : -1;
    const childSide: number[] = [];
    const parentSide: number[] = [];
    for (let n = 0; n < nodes; n++) {
      const s = segments.nodeSegment[n]!;
      if (s >= segs || child >= segs) continue;
      if (inSubtree(s, child)) childSide.push(n);
      else if (rootOf[s] === root) parentSide.push(n);
    }
    seams.push({ index: k, parentSegment: parent, childSegment: child, beams: beamsOf[k]!, parentVertices: Uint32Array.from(parentSide), childVertices: Uint32Array.from(childSide) });
  }
  return { seams, seamOfBeam };
}

/** One line of the dump: a seam that is fully open and the step its last beam broke. */
export interface OpenSeam {
  readonly seam: number;
  readonly open_step: number;
}

/**
 * Learns from break events alone which seams are open. Feed it every frame (it is an `Effect`).
 * A beam counts once however often its break is reported; breaks of beams outside the table are ignored.
 */
export class SeamTracker implements Effect {
  readonly name = 'seams';
  readonly table: SeamTable;
  /** Broken beams per seam. */
  readonly broken: Uint32Array;
  /** Step the seam's last beam broke, or -1 while it is closed (or has no beams). */
  readonly openStep: Float64Array;
  #seen: Uint8Array;

  constructor(table: SeamTable) {
    this.table = table;
    this.broken = new Uint32Array(table.seams.length);
    this.openStep = new Float64Array(table.seams.length).fill(-1);
    this.#seen = new Uint8Array(table.seamOfBeam.length);
  }

  update(input: FrameInput): void {
    for (const e of input.events) {
      if (e.kind !== BREAK_EVENT) continue;
      const seam = this.table.seamOfBeam[e.index] ?? -1;
      if (seam < 0 || this.#seen[e.index] === 1) continue;
      this.#seen[e.index] = 1;
      this.broken[seam]!++;
      const total = this.table.seams[seam]!.beams.length;
      if (this.broken[seam] === total && this.openStep[seam]! < 0) this.openStep[seam] = Number(e.step);
    }
  }

  isOpen(seam: number): boolean {
    return (this.openStep[seam] ?? -1) >= 0;
  }

  /** Broken beams over all beams of the seam (0 for a seam with none). */
  fraction(seam: number): number {
    const total = this.table.seams[seam]?.beams.length ?? 0;
    return total === 0 ? 0 : this.broken[seam]! / total;
  }

  /** The open seams as `{seam, open_step}`, ordered by seam: equal for equal recordings on any thread count. */
  dump(): OpenSeam[] {
    const out: OpenSeam[] = [];
    for (let k = 0; k < this.openStep.length; k++) if (this.isOpen(k)) out.push({ seam: k, open_step: this.openStep[k]! });
    return out;
  }
}

/** One row of the debug view. */
export interface SeamDebugRow {
  readonly seam: number;
  readonly fraction: number;
  readonly open: boolean;
  /** Colour 0..1: green when whole, through yellow to red as beams break, white when fully open. */
  readonly rgb: readonly [number, number, number];
}

/** The debug colour of a broken fraction: green (0), yellow (0.5), red (just under 1); fully open is white. */
export function seamColour(fraction: number, open: boolean): [number, number, number] {
  if (open) return [1, 1, 1];
  const f = Math.min(Math.max(fraction, 0), 1);
  return f < 0.5 ? [2 * f, 1, 0] : [1, 2 * (1 - f), 0];
}

export function seamDebugRows(tracker: SeamTracker): SeamDebugRow[] {
  return tracker.table.seams.map((s) => {
    const open = tracker.isOpen(s.index);
    const fraction = tracker.fraction(s.index);
    return { seam: s.index, fraction, open, rgb: seamColour(fraction, open) };
  });
}

/**
 * The debug view as line data for a `LineSegments`: one segment per seam beam between its two nodes'
 * current positions, coloured by the seam's broken fraction (white when open). Plain arrays, no Three.js.
 */
export function seamDebugLines(tracker: SeamTracker, beamEnds: Readonly<Uint32Array>, positions: Readonly<Float64Array>): { positions: Float32Array; colours: Float32Array } {
  let beams = 0;
  for (const s of tracker.table.seams) beams += s.beams.length;
  const p = new Float32Array(beams * 6);
  const c = new Float32Array(beams * 6);
  let o = 0;
  for (const s of tracker.table.seams) {
    const rgb = seamColour(tracker.fraction(s.index), tracker.isOpen(s.index));
    for (const b of s.beams) {
      for (let end = 0; end < 2; end++) {
        const n = beamEnds[b * 2 + end]!;
        p[o] = positions[n * 3]!;
        p[o + 1] = positions[n * 3 + 1]!;
        p[o + 2] = positions[n * 3 + 2]!;
        c[o] = rgb[0];
        c[o + 1] = rgb[1];
        c[o + 2] = rgb[2];
        o += 3;
      }
    }
  }
  return { positions: p, colours: c };
}
