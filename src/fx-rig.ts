/**
 * Purpose: the craft page's visual layer (plan 009, page wiring): builds the effects for one run,
 * feeds them the page's reads once per page frame, and gives the debug view as line data. No Three.js
 * and no world here, so a headless test drives the same rig the page does.
 * Value: the page only has to hand over what it already read and draw what the effects keep. This file
 * sits outside `src/effects/` (it builds frame inputs from the page's copies) and never writes to a core.
 */

import type { CoreBlast, CoreEvent, CraftPairView, SegmentView, VesselProps, VesselView } from './core.ts';
import { DEFORM_GRID_CELL } from './commands.ts';
import { DebrisEffect, DebrisSelect, DustBalls, EffectLayer, ExplosionEffect, GapParticles, SeamTracker, TearEffect, TearMesh, TriggerTracker, WaterBalls, buildSeamTable, frameInput, seamDebugLines } from './effects/index.ts';
import type { ContactGroup, FrameInput, GroundReads } from './effects/index.ts';
import type { TearOptions } from './effects/tear.ts';
import type { PanelSet } from './panels3d.ts';
import { packSea } from './water-f32.ts';
import type { Water } from './water.ts';

/** What the page knows beyond the core's reads: the sea mirror and the ground's material row (0 rock, 1 sand, 2 mud, 3 snow). */
export interface RigWorld {
  water?: Water;
  /** Material row of the whole ground, or -1 for rock that never kicks up anything. */
  groundRow?: number;
}

/** What one page frame has read after its steps (copies the page already holds). */
export interface PageReads {
  step: number;
  positions: Float64Array;
  events: readonly CoreEvent[];
  vessels: VesselView;
  pairs?: CraftPairView;
  props?: readonly VesselProps[];
  /** The core's per-beam flags this frame (a copy): which beams have broken. */
  beamFlags?: Uint32Array;
  grid?: { x0: number; z0: number; heights: Float64Array } | null;
  /** The step's blast rows (plan 022, 22.5), absent or empty with none live. */
  blasts?: readonly CoreBlast[];
}

const NO_PAIRS: CraftPairView = { kind: new Uint32Array(0), a: new Uint32Array(0), b: new Uint32Array(0), gap: new Float64Array(0), pa: new Float64Array(0), pb: new Float64Array(0) };

export interface RigCraft {
  /** The page's panel set and the nodes' rest pose live in it. */
  panels: PanelSet;
  beamEnds: Uint32Array;
  segments: SegmentView;
  /** Nodes that blow dust near soft ground (engines). */
  engines: readonly ContactGroup[];
  /** Wheels and skids. */
  groups: readonly ContactGroup[];
}

export class FxRig {
  readonly layer: EffectLayer;
  readonly tracker: SeamTracker;
  readonly tear: TearMesh;
  readonly gap: GapParticles;
  readonly debris: DebrisEffect;
  readonly triggers: TriggerTracker;
  readonly balls: WaterBalls;
  readonly dust: DustBalls;
  readonly explosion: ExplosionEffect;
  /** The panels as the page draws them: cut at every seam, bindings following the open seams. */
  readonly cutPanels: PanelSet;
  readonly #beamEnds: Uint32Array;
  readonly #world: RigWorld;
  #tearVersion = 0;
  lastStep = 0;
  /** Milliseconds the layer's update took, per fed frame (the page can show a mean). */
  ms = 0;
  frames = 0;

  constructor(craft: RigCraft, world: RigWorld = {}, tear: Omit<TearOptions, "unshared"> = {}) {
    this.#beamEnds = craft.beamEnds;
    this.#world = world;
    const table = buildSeamTable({ nodeSegment: craft.segments.nodeSegment, parent: craft.segments.parent, seamA: craft.segments.seamA, seamB: craft.segments.seamB }, craft.beamEnds);
    this.tracker = new SeamTracker(table);
    const p = craft.panels;
    this.tear = new TearMesh({ rest: p.rest, positions: p.positions, normals: p.normals, indices: p.indices, binding: p.binding }, table, { ...tear, unshared: true, beamEnds: craft.beamEnds });
    this.gap = new GapParticles(this.tracker, craft.beamEnds);
    this.debris = new DebrisEffect(new DebrisSelect(craft.beamEnds));
    this.triggers = new TriggerTracker({ groups: craft.groups });
    this.balls = new WaterBalls();
    this.dust = new DustBalls({ groups: craft.groups, engines: craft.engines });
    this.explosion = new ExplosionEffect();
    this.layer = new EffectLayer([new TearEffect(this.tracker, [this.tear]), this.gap, this.debris, this.triggers, this.balls, this.dust, this.explosion]);
    // Copies take their source vertex's colour; the page makes the panel mesh from this set.
    const n = this.tear.vertexCount;
    const positions = new Float64Array(n * 3);
    const normals = new Float64Array(n * 3);
    const colours = new Float32Array(n * 3);
    for (let c = 0; c < n; c++) {
      const v = this.tear.source[c]!;
      for (let k = 0; k < 3; k++) {
        positions[c * 3 + k] = p.positions[v * 3 + k]!;
        normals[c * 3 + k] = p.normals[v * 3 + k]!;
        colours[c * 3 + k] = p.colours[v * 3 + k]!;
      }
    }
    this.cutPanels = { ...p, positions, normals, colours, indices: this.tear.indices, binding: this.tear.closedBinding, cellOf: new Uint32Array(n), panelStart: [0, n] };
  }

  /** The frame input from the page's reads (copies in, frozen out; read calls only). */
  input(r: PageReads): FrameInput {
    const ground: GroundReads = {};
    const w = this.#world;
    if (w.water?.ever) ground.sea = packSea(w.water, r.step);
    if (r.grid) ground.deform = { x0: r.grid.x0, z0: r.grid.z0, cell: DEFORM_GRID_CELL, heights: r.grid.heights };
    const row = w.groundRow ?? -1;
    if (row >= 0) {
      ground.soft = (): boolean => row > 0;
      ground.material = (): number => row;
    }
    if (r.blasts?.length) ground.blasts = r.blasts;
    return frameInput(r.step, r.positions, r.events as CoreEvent[], r.vessels, r.pairs ?? NO_PAIRS, r.props, ground, r.beamFlags);
  }

  /** Runs the layer once over a page frame. A repeated step does nothing (the effects ignore it). */
  feed(r: PageReads): void {
    const input = this.input(r);
    const t = performance.now();
    this.layer.frame(input);
    this.ms += performance.now() - t;
    this.frames++;
    this.lastStep = r.step;
  }

  /** The panel mesh's new cell attributes, once per change of the open seams; null when nothing changed. */
  tearAttributes(): { nodes: Float32Array; weights: Float32Array; restNormal: Float32Array } | null {
    if (this.tear.version === this.#tearVersion) return null;
    this.#tearVersion = this.tear.version;
    return this.tear.attributes();
  }

  /** All debug views as one set of coloured segments (six numbers per segment): seams, gaps, wake, debris, balls, dust, blast rings. */
  debugLines(positions: Readonly<Float64Array>): { positions: Float32Array; colours: Float32Array } {
    const step = this.lastStep;
    const parts: { positions: ArrayLike<number>; colours: ArrayLike<number> }[] = [];
    parts.push(seamDebugLines(this.tracker, this.#beamEnds, positions));
    parts.push(this.gap.debug(step, positions).lines);
    const tint = (lines: ArrayLike<number>, rgb: readonly [number, number, number]) => {
      const c = new Float32Array(lines.length);
      for (let i = 0; i < c.length; i += 3) c.set(rgb, i);
      return { positions: lines, colours: c };
    };
    parts.push(tint(this.triggers.debug().wakeLines, [0.2, 0.9, 1]));
    parts.push(this.debris.debug(step).lines);
    parts.push(tint(this.balls.debug(step).lines, [0.3, 0.5, 1]));
    parts.push(tint(this.dust.debug(step).lines, [0.85, 0.7, 0.4]));
    parts.push(tint(this.explosion.ringLines(), [1, 0.55, 0.15]));
    let n = 0;
    for (const p of parts) n += p.positions.length;
    const out = { positions: new Float32Array(n), colours: new Float32Array(n) };
    let o = 0;
    for (const p of parts) {
      out.positions.set(p.positions as ArrayLike<number> as Float32Array, o);
      out.colours.set(p.colours as ArrayLike<number> as Float32Array, o);
      o += p.positions.length;
    }
    return out;
  }
}
