/**
 * Purpose: read-only, token-efficient structural telemetry for AI agents designing and testing
 * craft in ribcage (Plan 042, phase 42.1). Maps raw node/beam indices and 60 Hz core events back
 * to craft part IDs, tracks per-part strain margins against yield/break limits, and formats a
 * compact Markdown or JSON digest.
 * Value: an agent iterating on a craft file gets actionable engineering feedback ("leg0 seam
 * buckled in compression at t=0.85s" or "tank peaked at 68% of yield") in ~250 tokens, with zero
 * changes to the Rust core or simulation hashes.
 */

import {
  EVENT_BREAK,
  EVENT_FREEZE,
  EVENT_IMPACT,
  EVENT_JOINT_BROKEN,
  EVENT_SPLIT,
  EVENT_YIELD,
} from './core.ts';
import { STEP_SECONDS } from './design.ts';
import { EventStream, type GameEvent } from './events.ts';
import { AssemblyError, type Craft } from './parts/assemble.ts';
import { partParams } from './parts/contract.ts';
import {
  buildPart,
  CraftFileError,
  loadCraft,
  parseCraft,
  type CraftPartType,
  type LoadedCraft,
} from './parts/craft-file.ts';
import { MATERIALS } from './parts/material.ts';
import { partBudget, partMass, resolveBeam, SUBSTEP_BUDGET, type PartBudget } from './parts/part.ts';
import { MIN_TIP_DEGREES, poseOf, type Pose } from './pose.ts';
import type { Terrain } from './terrain.ts';
import type { World } from './world.ts';

/** Per-part summary collected during pre-flight inspection. */
export interface PartPreflightSummary {
  id: string;
  type: string;
  massKg: number;
  substeps: number;
}

/** One per-part validation error collected during pre-flight inspection. */
export interface PartPreflightError {
  id: string;
  type: string;
  message: string;
}

/** Structured pre-flight refusal when a craft file fails validation or assembly. */
export interface CraftPreflightError {
  ok: false;
  code: string;
  message: string;
  /** All per-part errors found across the craft (so one bad part does not hide others). */
  partErrors: PartPreflightError[];
  /** Parts that built cleanly, with their individual mass and substep cost (for bottleneck attribution). */
  validParts: PartPreflightSummary[];
  /** Highest-substep valid part when the failure is a substep budget overrun, or `null`. */
  substepBottleneck: PartPreflightSummary | null;
}

/** Structured pre-flight summary when a craft file parses and assembles cleanly. */
export interface CraftPreflightOk {
  ok: true;
  loaded: LoadedCraft;
  massKg: number;
  partCount: number;
  nodeCount: number;
  beamCount: number;
  budget: PartBudget;
  substepBudget: number;
  /** Per-part mass and substep count, in craft-file order. */
  parts: PartPreflightSummary[];
  /** Part with the highest individual substep count, or `null`. */
  substepBottleneck: PartPreflightSummary | null;
  pose: Pose;
  /** True when the craft can stand upright on flat ground (`pose.tipDegrees >= MIN_TIP_DEGREES`). */
  stanceOk: boolean;
}

export type CraftPreflight = CraftPreflightOk | CraftPreflightError;

/** What a craft's own nodes sit at as built. */
function builtPositions(craft: Craft): Float64Array {
  const out = new Float64Array(3 * craft.nodes.length);
  for (let i = 0; i < craft.nodes.length; i++) {
    const n = craft.nodes[i]!;
    out[3 * i] = n.x;
    out[3 * i + 1] = n.y;
    out[3 * i + 2] = n.z;
  }
  return out;
}

/** Evaluates every part spec independently to collect all part errors and per-part substep/mass summaries. */
function diagnoseParts(craftText: string): { partErrors: PartPreflightError[]; validParts: PartPreflightSummary[] } {
  const partErrors: PartPreflightError[] = [];
  const validParts: PartPreflightSummary[] = [];
  let parsed;
  try {
    parsed = parseCraft(craftText);
  } catch {
    return { partErrors, validParts };
  }
  for (const spec of parsed.parts) {
    try {
      const part = buildPart(spec);
      const b = partBudget(part);
      validParts.push({
        id: spec.id,
        type: spec.type,
        massKg: partMass(part),
        substeps: b.substeps,
      });
    } catch (err) {
      partErrors.push({
        id: spec.id,
        type: spec.type,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { partErrors, validParts };
}

function highestSubstepPart(parts: readonly PartPreflightSummary[]): PartPreflightSummary | null {
  let best: PartPreflightSummary | null = null;
  for (const p of parts) {
    if (!best || p.substeps > best.substeps) best = p;
  }
  return best;
}

/**
 * Parses, assembles and checks the stance of `craftText` without stepping a world.
 * Validation and assembly errors are returned as structured data rather than thrown, including
 * all per-part errors and substep bottlenecks found in one pass.
 */
export function inspectCraft(craftText: string, field: Terrain | null = null): CraftPreflight {
  let loaded: LoadedCraft;
  try {
    loaded = loadCraft(craftText);
  } catch (err) {
    const code = (err instanceof CraftFileError || err instanceof AssemblyError) ? err.code : 'error';
    const message = err instanceof Error ? err.message : String(err);
    const { partErrors, validParts } = diagnoseParts(craftText);
    return {
      ok: false,
      code,
      message,
      partErrors,
      validParts,
      substepBottleneck: highestSubstepPart(validParts),
    };
  }
  const craft = loaded.craft;
  const pose = poseOf(craft, builtPositions(craft), field);
  const { validParts } = diagnoseParts(craftText);
  return {
    ok: true,
    loaded,
    massKg: partMass(craft),
    partCount: craft.tree.length,
    nodeCount: craft.nodes.length,
    beamCount: craft.beams.length,
    budget: craft.budget,
    substepBudget: SUBSTEP_BUDGET,
    parts: validParts,
    substepBottleneck: highestSubstepPart(validParts),
    pose,
    stanceOk: pose.tipDegrees >= MIN_TIP_DEGREES,
  };
}

/**
 * Returns a compact Markdown parameter guide for the requested part types (from `PartContract`),
 * so an AI agent can discover valid materials, units, and parameter limits without guessing.
 */
export function describePartTypes(types: readonly CraftPartType[] = ['pod', 'tank', 'engine', 'leg', 'truss']): string {
  const lines: string[] = [];
  lines.push('## RibCage Part Schemas');
  lines.push(`- **Materials:** ${Object.keys(MATERIALS).join(', ')} (substep budget: ${SUBSTEP_BUDGET} max per craft)`);
  for (const type of types) {
    const decls = partParams(type);
    lines.push(`### \`${type}\``);
    for (const d of decls) {
      const bounds: string[] = [];
      if (d.choices) bounds.push(`choices: ${d.choices.join('|')}`);
      if (d.min !== undefined) bounds.push(`${d.minOpen ? '>' : '>='} ${d.min}`);
      if (d.max !== undefined) bounds.push(`${d.maxOpen ? '<' : '<='} ${d.max}`);
      if (d.integer) bounds.push('int');
      if (d.optional) bounds.push('optional');
      const unit = d.unit ? ` (${d.unit})` : '';
      const range = bounds.length > 0 ? ` [${bounds.join(', ')}]` : '';
      lines.push(`- \`${d.key}\`${unit}${range}: ${d.meaning}`);
    }
  }
  return lines.join('\n');
}

/** Per-part structural summary accumulated across a run. */
export interface PartReport {
  id: string;
  type: string;
  beamCount: number;
  seamBeamCount: number;
  yieldedBeams: number;
  yieldedSeamBeams: number;
  brokenBeams: number;
  brokenSeamBeams: number;
  /** Most negative signed strain seen on a live beam of this part (compression). */
  peakCompression: number;
  /** Most positive signed strain seen on a live beam of this part (tension). */
  peakTension: number;
  /** Largest `|strain| / yieldStrain` seen on a live beam (falls back to `breakStrain` for brittle materials). */
  peakYieldRatio: number;
  /** Largest `|strain| / breakStrain` seen on a live beam. */
  peakBreakRatio: number;
  /** Dominant failure or peak-load mode: `'compression'` or `'tension'`. */
  peakMode: 'compression' | 'tension';
  /** True when the peak strain ratio occurred on a seam beam joining this part to its parent. */
  peakOnSeam: boolean;
  /** First step a beam of this part yielded, or `null`. */
  firstYieldStep: number | null;
  /** First step a beam of this part broke, or `null`. */
  firstBreakStep: number | null;
}

/** One coalesced milestone in a run's timeline. */
export interface TimelineEntry {
  step: number;
  timeS: number;
  kind: 'part-yield' | 'part-break' | 'split' | 'joint-broken' | 'freeze' | 'impact';
  partId?: string;
  detail: string;
}

/** Aggregate structural report for a completed run. */
export interface RunReport {
  steps: number;
  simSeconds: number;
  stateHash: string;
  massKg: number;
  totals: {
    yieldEvents: number;
    yieldedBeams: number;
    brokenBeams: number;
    brokenParts: number;
    splits: number;
    jointBreaks: number;
    freezes: number;
    peakImpactSpeed: number;
  };
  /** Parts ordered by severity: broken first, then yielded, then highest peak strain ratio. */
  parts: PartReport[];
  /** Part with the highest peak yield ratio (or broken beams), or `null` if the craft has no beams. */
  mostStressedPart: string | null;
  timeline: TimelineEntry[];
}

interface BeamMeta {
  a: number;
  b: number;
  rest: number;
  yieldLimit: number;
  breakLimit: number;
  partIndex: number;
  seam: boolean;
}

interface MutablePartStats {
  id: string;
  type: string;
  beamCount: number;
  seamBeamCount: number;
  yieldedSet: Set<number>;
  yieldedSeamSet: Set<number>;
  brokenSet: Set<number>;
  brokenSeamSet: Set<number>;
  peakCompression: number;
  peakTension: number;
  peakYieldRatio: number;
  peakBreakRatio: number;
  peakMode: 'compression' | 'tension';
  peakOnSeam: boolean;
  firstYieldStep: number | null;
  firstBreakStep: number | null;
}

const MAX_TIMELINE = 24;

/**
 * Watches a running `World` for one `Craft` and attributes events and beam strains back to part IDs.
 * Read-only: never modifies the world or its state hash.
 */
export class CraftObserver {
  readonly #craft: Craft;
  readonly #world: World;
  readonly #stream: EventStream;
  readonly #beams: BeamMeta[];
  readonly #parts: MutablePartStats[];
  readonly #yieldedBeams: Uint8Array;
  readonly #brokenMask: Uint8Array;
  readonly #timeline: TimelineEntry[] = [];
  #steps = 0;
  #yieldEvents = 0;
  #splits = 0;
  #jointBreaks = 0;
  #freezes = 0;
  #peakImpactSpeed = 0;
  #peakImpactStep = -1;

  constructor(craft: Craft, world: World) {
    this.#craft = craft;
    this.#world = world;
    this.#stream = EventStream.of(world);
    this.#parts = craft.tree.map((entry) => ({
      id: entry.id,
      type: entry.type,
      beamCount: 0,
      seamBeamCount: 0,
      yieldedSet: new Set(),
      yieldedSeamSet: new Set(),
      brokenSet: new Set(),
      brokenSeamSet: new Set(),
      peakCompression: 0,
      peakTension: 0,
      peakYieldRatio: 0,
      peakBreakRatio: 0,
      peakMode: 'compression',
      peakOnSeam: false,
      firstYieldStep: null,
      firstBreakStep: null,
    }));
    this.#beams = craft.beams.map((beam) => {
      const r = resolveBeam(craft, beam);
      const p = this.#parts[beam.part]!;
      p.beamCount++;
      if (beam.seam) p.seamBeamCount++;
      const yieldLimit = r.yieldStrain > 0 && Number.isFinite(r.yieldStrain) ? r.yieldStrain : r.breakStrain;
      return {
        a: beam.a,
        b: beam.b,
        rest: r.rest,
        yieldLimit: yieldLimit > 0 ? yieldLimit : 1,
        breakLimit: r.breakStrain > 0 ? r.breakStrain : 1,
        partIndex: beam.part,
        seam: beam.seam,
      };
    });
    this.#yieldedBeams = new Uint8Array(this.#beams.length);
    this.#brokenMask = new Uint8Array(this.#beams.length);
    this.#stream.on(0, (ev) => this.#onEvent(ev));
  }

  /** Call once immediately after each `world.step()`. */
  observeStep(positions?: Float64Array): void {
    this.#steps++;
    const p = positions ?? this.#world.positions();
    this.#stream.pull();
    this.#sampleStrains(p);
  }

  #pushTimeline(entry: TimelineEntry): void {
    if (this.#timeline.length < MAX_TIMELINE) this.#timeline.push(entry);
  }

  #beamStrain(i: number, p: Float64Array): number {
    const b = this.#beams[i]!;
    const dx = p[3 * b.b]! - p[3 * b.a]!;
    const dy = p[3 * b.b + 1]! - p[3 * b.a + 1]!;
    const dz = p[3 * b.b + 2]! - p[3 * b.a + 2]!;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    return (len - b.rest) / b.rest;
  }

  #onEvent(ev: GameEvent): void {
    const step = this.#steps;
    const timeS = step * STEP_SECONDS;
    if (ev.kind === EVENT_YIELD) {
      this.#yieldEvents++;
      const idx = ev.index;
      if (idx < this.#beams.length) {
        const b = this.#beams[idx]!;
        const part = this.#parts[b.partIndex]!;
        this.#yieldedBeams[idx] = 1;
        part.yieldedSet.add(idx);
        if (b.seam) part.yieldedSeamSet.add(idx);
        if (part.firstYieldStep === null) {
          part.firstYieldStep = step;
          const loc = b.seam ? 'seam' : 'internal';
          const mode = ev.value < 0 ? 'compression' : 'tension';
          this.#pushTimeline({
            step,
            timeS,
            kind: 'part-yield',
            partId: part.id,
            detail: `${part.id} (${loc}) first yielded in ${mode} (strain ${ev.size.toFixed(4)})`,
          });
        }
      }
    } else if (ev.kind === EVENT_BREAK) {
      const idx = ev.index;
      if (idx < this.#beams.length) {
        const b = this.#beams[idx]!;
        const part = this.#parts[b.partIndex]!;
        this.#brokenMask[idx] = 1;
        part.brokenSet.add(idx);
        if (b.seam) part.brokenSeamSet.add(idx);
        if (part.firstBreakStep === null) {
          part.firstBreakStep = step;
          const loc = b.seam ? 'seam' : 'internal';
          const mode = ev.value < 0 ? 'compression' : 'tension';
          this.#pushTimeline({
            step,
            timeS,
            kind: 'part-break',
            partId: part.id,
            detail: `${part.id} (${loc}) first broke in ${mode} (strain ${ev.size.toFixed(4)})`,
          });
        }
      }
    } else if (ev.kind === EVENT_SPLIT) {
      this.#splits++;
      this.#pushTimeline({
        step,
        timeS,
        kind: 'split',
        detail: `craft split into vessel ${ev.vesselA} and vessel ${ev.vesselB}`,
      });
    } else if (ev.kind === EVENT_JOINT_BROKEN) {
      this.#jointBreaks++;
      const joint = this.#craft.joints[ev.index];
      const partId = joint ? this.#craft.tree[joint.child]?.id : undefined;
      this.#pushTimeline({
        step,
        timeS,
        kind: 'joint-broken',
        ...(partId ? { partId } : {}),
        detail: partId ? `joint on ${partId} broke (load ${ev.size.toFixed(0)})` : `joint ${ev.index} broke`,
      });
    } else if (ev.kind === EVENT_FREEZE) {
      this.#freezes++;
      this.#pushTimeline({
        step,
        timeS,
        kind: 'freeze',
        detail: `numerical guard froze island at node ${ev.index}`,
      });
    } else if (ev.kind === EVENT_IMPACT) {
      if (Number.isFinite(ev.speed) && ev.speed > this.#peakImpactSpeed) {
        this.#peakImpactSpeed = ev.speed;
        this.#peakImpactStep = step;
      }
    }
  }

  #sampleStrains(p: Float64Array): void {
    for (let i = 0; i < this.#beams.length; i++) {
      if (this.#brokenMask[i] === 1) continue;
      const b = this.#beams[i]!;
      const strain = this.#beamStrain(i, p);
      const part = this.#parts[b.partIndex]!;
      if (strain < part.peakCompression) part.peakCompression = strain;
      if (strain > part.peakTension) part.peakTension = strain;
      const mag = Math.abs(strain);
      const yRatio = mag / b.yieldLimit;
      const bRatio = mag / b.breakLimit;
      if (yRatio > part.peakYieldRatio) {
        part.peakYieldRatio = yRatio;
        part.peakMode = strain < 0 ? 'compression' : 'tension';
        part.peakOnSeam = b.seam;
      }
      if (bRatio > part.peakBreakRatio) {
        part.peakBreakRatio = bRatio;
      }
    }
  }

  /** Finalizes and returns the structured report. */
  finish(): RunReport {
    const timeline = [...this.#timeline];
    if (this.#peakImpactStep >= 0 && this.#peakImpactSpeed > 0) {
      timeline.push({
        step: this.#peakImpactStep,
        timeS: this.#peakImpactStep * STEP_SECONDS,
        kind: 'impact',
        detail: `peak impact ${this.#peakImpactSpeed.toFixed(2)} m/s`,
      });
      timeline.sort((a, b) => a.step - b.step);
    }

    const parts: PartReport[] = this.#parts.map((p) => ({
      id: p.id,
      type: p.type,
      beamCount: p.beamCount,
      seamBeamCount: p.seamBeamCount,
      yieldedBeams: p.yieldedSet.size,
      yieldedSeamBeams: p.yieldedSeamSet.size,
      brokenBeams: p.brokenSet.size,
      brokenSeamBeams: p.brokenSeamSet.size,
      peakCompression: p.peakCompression,
      peakTension: p.peakTension,
      peakYieldRatio: p.peakYieldRatio,
      peakBreakRatio: p.peakBreakRatio,
      peakMode: p.peakMode,
      peakOnSeam: p.peakOnSeam,
      firstYieldStep: p.firstYieldStep,
      firstBreakStep: p.firstBreakStep,
    }));

    parts.sort((a, b) =>
      (b.brokenBeams - a.brokenBeams) ||
      (b.yieldedBeams - a.yieldedBeams) ||
      (b.peakYieldRatio - a.peakYieldRatio) ||
      a.id.localeCompare(b.id),
    );

    let yieldedBeams = 0;
    let brokenBeams = 0;
    for (let i = 0; i < this.#beams.length; i++) {
      if (this.#yieldedBeams[i] === 1) yieldedBeams++;
      if (this.#brokenMask[i] === 1) brokenBeams++;
    }
    const brokenParts = parts.filter((p) => p.brokenBeams > 0).length;

    return {
      steps: this.#steps,
      simSeconds: this.#steps * STEP_SECONDS,
      stateHash: `0x${this.#world.stateHash.toString(16).padStart(16, '0')}`,
      massKg: partMass(this.#craft),
      totals: {
        yieldEvents: this.#yieldEvents,
        yieldedBeams,
        brokenBeams,
        brokenParts,
        splits: this.#splits,
        jointBreaks: this.#jointBreaks,
        freezes: this.#freezes,
        peakImpactSpeed: this.#peakImpactSpeed,
      },
      parts,
      mostStressedPart: parts.length > 0 && parts[0]!.beamCount > 0 ? parts[0]!.id : null,
      timeline,
    };
  }
}

export interface FormatReportOptions {
  title?: string;
  preflight?: CraftPreflightOk;
  /** Maximum number of parts to list in the table (default 6, most stressed first). */
  maxParts?: number;
}

/**
 * Formats a `RunReport` as compact, token-efficient Markdown (~150–350 tokens) for an LLM agent.
 */
export function formatReportMarkdown(report: RunReport, options: FormatReportOptions = {}): string {
  const lines: string[] = [];
  if (options.title) lines.push(`### ${options.title}`);
  const t = report.totals;
  lines.push(
    `- **Summary:** ${report.simSeconds.toFixed(2)}s (${report.steps} steps), mass ${report.massKg.toFixed(1)} kg, ` +
    `broken ${t.brokenBeams} beams (${t.brokenParts} parts), yielded ${t.yieldedBeams} beams, ` +
    `splits ${t.splits}, freezes ${t.freezes}, hash \`${report.stateHash}\``,
  );

  if (options.preflight) {
    const p = options.preflight;
    const bottleneck = p.substepBottleneck ? ` (max part: \`${p.substepBottleneck.id}\` ${p.substepBottleneck.substeps})` : '';
    lines.push(
      `- **Pre-flight:** ${p.partCount} parts (${p.nodeCount} nodes, ${p.beamCount} beams), ` +
      `substeps ${p.budget.substeps}/${p.substepBudget}${bottleneck}, mass ratio ${p.budget.massRatio.toFixed(1)}, ` +
      `tip margin ${p.pose.tipDegrees.toFixed(1)}° (${p.stanceOk ? 'upright' : 'UNSTABLE'}), ` +
      `lowest: ${p.pose.lowestParts.join(', ') || 'none'}`,
    );
  }

  const limit = options.maxParts ?? 6;
  const shown = report.parts.filter((p) => p.beamCount > 0).slice(0, limit);
  if (shown.length > 0) {
    lines.push('- **Top stressed / damaged parts:**');
    for (const p of shown) {
      const status = p.brokenBeams > 0
        ? `BROKEN ${p.brokenBeams}/${p.beamCount} (seam ${p.brokenSeamBeams})`
        : p.yieldedBeams > 0
          ? `YIELDED ${p.yieldedBeams}/${p.beamCount} (seam ${p.yieldedSeamBeams})`
          : 'intact';
      const yieldPct = Math.round(p.peakYieldRatio * 100);
      const breakPct = Math.round(p.peakBreakRatio * 100);
      const where = p.peakOnSeam ? 'seam' : 'body';
      lines.push(`  - \`${p.id}\` (${p.type}): ${status}, peak ${yieldPct}% yield / ${breakPct}% break (${p.peakMode}, ${where})`);
    }
  }

  if (report.timeline.length > 0) {
    lines.push('- **Timeline:**');
    for (const ev of report.timeline.slice(0, 10)) {
      lines.push(`  - \`t=${ev.timeS.toFixed(2)}s\` ${ev.detail}`);
    }
  }

  return lines.join('\n');
}
