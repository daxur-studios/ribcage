/**
 * Purpose: the Lander Drop design-and-build benchmark (Plan 042, phase 42.2). Evaluates any
 * ribcage craft file by dropping it headlessly onto deterministic terrain spots, checking
 * structural survival, uprightness, settling and mass budget, and returning a token-efficient
 * part-attributed report plus optional `.rcrd` recordings.
 * Value: one reproducible, headless harness an AI agent can iterate against in seconds without a
 * browser, while every attempt stays verifiable by state hash and replay.
 */

import {
  CraftObserver,
  formatReportMarkdown,
  inspectCraft,
  type CraftPreflightError,
  type CraftPreflightOk,
  type RunReport,
} from '../agent-report.ts';
import type { Core } from '../core.ts';
import { PAD, ROUGH_SPOTS, prepareDrop, type Spot } from '../landing.ts';
import type { Craft } from '../parts/assemble.ts';
import { Recorder, encodeRecording } from '../recording.ts';
import { landingField, type Terrain } from '../terrain.ts';
import { World } from '../world.ts';

/** A required payload or part-mass constraint to prevent trivial mass gaming. */
export interface RequiredPartConstraint {
  type: string;
  /** Minimum combined mass across parts of this type, in kg. */
  minMassKg?: number;
  /** Minimum number of parts of this type (default 1). */
  minCount?: number;
}

export const DEFAULT_REQUIRED_PARTS: readonly RequiredPartConstraint[] = [
  { type: 'pod', minMassKg: 1200, minCount: 1 },
];

export interface LanderDropOptions {
  /** Touchdown speed in m/s (default 5). */
  speed?: number;
  /** Spots to evaluate (default: flat pad + first two rough spots). */
  spots?: readonly Spot[];
  /** Maximum steps per drop before stopping (default 900 = 15 s). */
  maxSteps?: number;
  /** Stop a spot early once every segment is asleep (default true). */
  untilAsleep?: boolean;
  /** Maximum allowed craft mass in kg (default 6000). */
  maxMassKg?: number;
  /** Required payload/part constraints (default: at least one `pod` >= 1200 kg). Pass `[]` to disable. */
  requiredParts?: readonly RequiredPartConstraint[];
  /** Maximum allowed final tilt in degrees (default 20). */
  maxTiltDeg?: number;
  /** Maximum allowed node speed in m/s during the final rest check (default 0.25). */
  maxRestSpeed?: number;
  /** Terrain to drop onto (default `landingField()`). */
  field?: Terrain;
  /** When true, attach encoded `.rcrd` bytes to each spot result. */
  record?: boolean;
}

export interface LanderSpotResult {
  spot: string;
  passed: boolean;
  failedChecks: string[];
  tiltDeg: number;
  restSpeed: number;
  asleep: boolean;
  report: RunReport;
  recording?: Uint8Array;
}

export interface LanderDropResult {
  benchmark: 'lander-drop';
  passed: boolean;
  /** Lower is better: total craft mass in kg when `passed` is true, else `null`. */
  scoreMassKg: number | null;
  failedChecks: string[];
  preflight: CraftPreflightOk | CraftPreflightError;
  config: {
    speed: number;
    maxMassKg: number;
    requiredParts: readonly RequiredPartConstraint[];
    maxTiltDeg: number;
    maxRestSpeed: number;
    spots: string[];
  };
  spots: LanderSpotResult[];
}

/**
 * Picks a stable vertical reference pair `(lowNode, highNode)` on the craft's root part
 * (the two nodes with the largest Y span in the built pose) so tilt works for any craft
 * without assuming specific part IDs like `pod` or `engine`.
 */
function verticalAxisNodes(craft: Craft): [number, number] {
  const root = craft.tree[0];
  const indices = root ? [...new Set(root.nodeOf)] : craft.nodes.map((_, i) => i);
  let low = indices[0] ?? 0;
  let high = indices[0] ?? 0;
  for (const idx of indices) {
    if (craft.nodes[idx]!.y < craft.nodes[low]!.y) low = idx;
    if (craft.nodes[idx]!.y > craft.nodes[high]!.y) high = idx;
  }
  if (low === high && craft.nodes.length > 1) {
    for (let i = 0; i < craft.nodes.length; i++) {
      if (craft.nodes[i]!.y < craft.nodes[low]!.y) low = i;
      if (craft.nodes[i]!.y > craft.nodes[high]!.y) high = i;
    }
  }
  return [low, high];
}

/** Angle in degrees between the built vertical axis and its current direction in `positions`. */
function axisTiltDegrees(craft: Craft, positions: Float64Array, axis: [number, number]): number {
  const [low, high] = axis;
  const bx = craft.nodes[high]!.x - craft.nodes[low]!.x;
  const by = craft.nodes[high]!.y - craft.nodes[low]!.y;
  const bz = craft.nodes[high]!.z - craft.nodes[low]!.z;
  const bLen = Math.hypot(bx, by, bz);
  const cx = positions[3 * high]! - positions[3 * low]!;
  const cy = positions[3 * high + 1]! - positions[3 * low + 1]!;
  const cz = positions[3 * high + 2]! - positions[3 * low + 2]!;
  const cLen = Math.hypot(cx, cy, cz);
  if (!(bLen > 1e-9) || !(cLen > 1e-9)) return 0;
  // Compare against the world +Y vector (how far the craft's upright axis leans from vertical).
  const cos = Math.max(-1, Math.min(1, cy / cLen));
  return (Math.acos(cos) * 180) / Math.PI;
}

/** Runs the Lander Drop benchmark on `craftText` using `core`. */
export function runLanderDrop(core: Core, craftText: string, options: LanderDropOptions = {}): LanderDropResult {
  const speed = options.speed ?? 5;
  const spots = options.spots ?? [PAD, ROUGH_SPOTS[0]!, ROUGH_SPOTS[1]!];
  const maxSteps = options.maxSteps ?? 900;
  const untilAsleep = options.untilAsleep ?? true;
  const maxMassKg = options.maxMassKg ?? 6000;
  const requiredParts = options.requiredParts ?? DEFAULT_REQUIRED_PARTS;
  const maxTiltDeg = options.maxTiltDeg ?? 20;
  const maxRestSpeed = options.maxRestSpeed ?? 0.25;
  const field = options.field ?? landingField();
  const record = options.record ?? false;

  const config = {
    speed,
    maxMassKg,
    requiredParts,
    maxTiltDeg,
    maxRestSpeed,
    spots: spots.map((s) => s.name),
  };

  const preflight = inspectCraft(craftText, null);
  if (!preflight.ok) {
    return {
      benchmark: 'lander-drop',
      passed: false,
      scoreMassKg: null,
      failedChecks: [`valid-craft (${preflight.code})`],
      preflight,
      config,
      spots: [],
    };
  }

  const globalFailures: string[] = [];
  if (!preflight.stanceOk) {
    globalFailures.push(`stance-ok (tip margin ${preflight.pose.tipDegrees.toFixed(1)}° < 5°)`);
  }
  if (preflight.massKg > maxMassKg) {
    globalFailures.push(`mass-budget (${preflight.massKg.toFixed(1)} kg > ${maxMassKg} kg)`);
  }
  for (const req of requiredParts) {
    const matching = preflight.parts.filter((p) => p.type === req.type);
    const minCount = req.minCount ?? 1;
    if (matching.length < minCount) {
      globalFailures.push(`payload-required (need >= ${minCount} \`${req.type}\` part, found ${matching.length})`);
    } else if (req.minMassKg !== undefined) {
      const total = matching.reduce((acc, p) => acc + p.massKg, 0);
      if (total < req.minMassKg - 1e-6) {
        globalFailures.push(`payload-mass (\`${req.type}\` mass ${total.toFixed(1)} kg < required ${req.minMassKg} kg)`);
      }
    }
  }

  // If the craft cannot even stand on flat ground at spawn, fail fast with preflight diagnostics.
  if (!preflight.stanceOk) {
    return {
      benchmark: 'lander-drop',
      passed: false,
      scoreMassKg: null,
      failedChecks: globalFailures,
      preflight,
      config,
      spots: [],
    };
  }

  const spotResults: LanderSpotResult[] = [];
  for (const spot of spots) {
    const flight = prepareDrop(craftText, spot, speed, field, { stance: false });
    const craft = flight.loaded.craft;
    const axis = verticalAxisNodes(craft);
    const world = new World(core);
    const recorder = record ? new Recorder(world) : null;
    if (recorder) {
      recorder.setup(flight.setup);
    } else {
      world.apply(flight.setup);
    }

    const observer = new CraftObserver(craft, world);
    let prev: Float64Array = world.positions().slice();
    let curr: Float64Array = prev;
    let asleep = false;
    let restSpeed = 0;
    const restFrom = Math.max(0, maxSteps - 60);

    for (let s = 0; s < maxSteps; s++) {
      if (recorder) {
        recorder.step();
      } else {
        world.step();
      }
      curr = world.positions();
      observer.observeStep(curr);

      if (s >= restFrom || s === maxSteps - 1) {
        let stepMaxV = 0;
        for (let i = 0; i < craft.nodes.length; i++) {
          const v = Math.hypot(
            curr[3 * i]! - prev[3 * i]!,
            curr[3 * i + 1]! - prev[3 * i + 1]!,
            curr[3 * i + 2]! - prev[3 * i + 2]!,
          ) * 60;
          if (v > stepMaxV) stepMaxV = v;
        }
        restSpeed = Math.max(restSpeed, stepMaxV);
      }
      prev = curr.slice();

      if (untilAsleep && s > 20) {
        const flags = world.sleep().asleep;
        if (flags.length > 0 && flags.every((a) => a === 1)) {
          asleep = true;
          restSpeed = 0;
          break;
        }
      }
    }

    const report = observer.finish();
    const tiltDeg = axisTiltDegrees(craft, curr, axis);
    const spotFailures: string[] = [];
    if (report.totals.brokenBeams > 0) {
      spotFailures.push(`no-breaks (${report.totals.brokenBeams} beams broke across ${report.totals.brokenParts} parts)`);
    }
    if (report.totals.freezes > 0) {
      spotFailures.push(`no-freezes (${report.totals.freezes} freezes)`);
    }
    if (tiltDeg > maxTiltDeg) {
      spotFailures.push(`upright (tilt ${tiltDeg.toFixed(1)}° > ${maxTiltDeg}°)`);
    }
    if (!asleep && restSpeed > maxRestSpeed) {
      spotFailures.push(`settled (rest speed ${restSpeed.toFixed(2)} m/s > ${maxRestSpeed} m/s)`);
    }

    const encoded = recorder ? encodeRecording(recorder.finish()) : undefined;
    world.free();

    spotResults.push({
      spot: spot.name,
      passed: spotFailures.length === 0,
      failedChecks: spotFailures,
      tiltDeg,
      restSpeed,
      asleep,
      report,
      ...(encoded ? { recording: encoded } : {}),
    });
  }

  const allFailed = [
    ...globalFailures,
    ...spotResults.flatMap((r) => r.failedChecks.map((f) => `${r.spot}: ${f}`)),
  ];
  const passed = allFailed.length === 0;

  return {
    benchmark: 'lander-drop',
    passed,
    scoreMassKg: passed ? preflight.massKg : null,
    failedChecks: allFailed,
    preflight,
    config,
    spots: spotResults,
  };
}

/**
 * Formats a `LanderDropResult` into a compact Markdown report (~250–400 tokens)
 * suitable for direct feedback to an AI agent.
 */
export function formatLanderBenchmarkMarkdown(result: LanderDropResult): string {
  const lines: string[] = [];
  const verdict = result.passed
    ? `PASS — score: ${result.scoreMassKg!.toFixed(1)} kg (lower is better)`
    : `FAIL — ${result.failedChecks.length} check(s) failed`;
  lines.push(`## Lander Drop (${result.config.speed} m/s) — ${verdict}`);

  if (!result.preflight.ok) {
    lines.push(`- **Craft error (\`${result.preflight.code}\`):** ${result.preflight.message}`);
    if (result.preflight.partErrors.length > 0) {
      lines.push('- **All part validation errors:**');
      for (const e of result.preflight.partErrors) {
        lines.push(`  - \`${e.id}\` (${e.type}): ${e.message}`);
      }
    }
    if (result.preflight.validParts.length > 0) {
      const ranked = [...result.preflight.validParts].sort((a, b) => b.substeps - a.substeps);
      const top = ranked.slice(0, 5).map((p) => `\`${p.id}\` ${p.massKg.toFixed(0)} kg / ${p.substeps} substeps`);
      lines.push(`- **Valid parts (highest substeps first):** ${top.join(', ')}`);
    }
    return lines.join('\n');
  }

  if (result.failedChecks.length > 0) {
    lines.push('- **Failed checks:**');
    for (const f of result.failedChecks) lines.push(`  - ${f}`);
  }

  if (result.spots.length > 0) {
    lines.push('- **Spots:**');
    for (const s of result.spots) {
      const state = s.passed ? 'PASS' : 'FAIL';
      const settle = s.asleep ? 'asleep' : `${s.restSpeed.toFixed(2)} m/s`;
      lines.push(
        `  - \`${s.spot}\`: ${state} · tilt ${s.tiltDeg.toFixed(1)}° · ${settle} · ` +
        `broken ${s.report.totals.brokenBeams} · yielded ${s.report.totals.yieldedBeams} · ` +
        `peak \`${s.report.mostStressedPart ?? 'none'}\` · hash \`${s.report.stateHash}\``,
      );
    }

    // Show detailed part-attributed breakdown for the worst spot (first failing spot, or highest peak stress).
    const worst = result.spots.find((s) => !s.passed) ?? [...result.spots].sort((a, b) => {
      const pa = a.report.parts[0]?.peakYieldRatio ?? 0;
      const pb = b.report.parts[0]?.peakYieldRatio ?? 0;
      return pb - pa;
    })[0]!;

    lines.push('');
    lines.push(formatReportMarkdown(worst.report, {
      title: `Detail: ${worst.spot}`,
      preflight: result.preflight,
      maxParts: 5,
    }));
  } else {
    const p = result.preflight;
    lines.push(
      `- **Pre-flight:** mass ${p.massKg.toFixed(1)} kg, tip margin ${p.pose.tipDegrees.toFixed(1)}°, ` +
      `lowest: ${p.pose.lowestParts.join(', ') || 'none'}`,
    );
  }

  return lines.join('\n');
}
