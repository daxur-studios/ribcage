/**
 * Purpose: plan 023, phase 23.4: "Chute landing" and "Chute torn". The hopper carries a packed
 * parachute on its pod's top node and falls through sea-level air.
 * - Landing: the host opens it in two stages, reefed early at low speed, then full; the pod comes
 *   down under the canopy and lands below 8 m/s.
 * - Torn: the hopper falls free to high speed and the chute opens fully in a quarter of a second;
 *   the opening shock snaps the lines with ordinary break events and the canopy flies off.
 * Value: the roadmap's parachute checks, with the chute built by the same builder a consuming game
 * uses (`src/parts/chute.ts`). When each stage fires is host policy, here fixed steps, recorded.
 * Since phase 23.8 the chute and its stages are in the craft file (`chuteCraftFile`): one control,
 * and one control action per stage, which the host sends at its step.
 */

import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { BEAM_BROKEN, EVENT_BREAK, EVENT_CHUTE_DEPLOYED } from './core.ts';
import { prepareFlight, type Flight } from './flight.ts';
import { clearance, partNodes } from './landing.ts';
import { CHUTE_RING, type ChuteParts, type ChuteSpec } from './parts/chute.ts';
import { loadCraft, parseCraft, saveCraft, type CraftFile } from './parts/craft-file.ts';
import { buildControls, sendControlAction } from './parts/controls.ts';
import { Recorder, type Recording } from './recording.ts';
import { World } from './world.ts';

/**
 * The hopper's chute. 4600 kg under 1500 m² at Cd 1.2 comes down at about 6.4 m/s. Each line
 * snaps at about 90 kN (strain 0.003 on 30 m at 1e-6 m/N), against about 6 kN each in the steady
 * descent.
 */
export const HOPPER_CHUTE: ChuteSpec = {
  radius: 22,
  dome: 6,
  line: 30,
  area: 1500,
  nodeMass: 15,
  packed: 0.05,
  lineBreak: 0.003,
  lineCompliance: 1e-6,
};

/** How each scene runs: start height (root over its placed height, metres), stages (step, target, seconds), length. */
export interface ChutePlan {
  height: number;
  stages: readonly (readonly [step: number, target: number, seconds: number])[];
  steps: number;
  /** Stop once the craft touches the ground (landing). */
  stopOnTouch: boolean;
}

/** Landing: reefed to 10% after 1 s of fall (about 10 m/s), full over 3 s at 6 s. */
export const CHUTE_LANDING: ChutePlan = { height: 250, stages: [[60, 0.1, 1], [360, 1, 3]], steps: 4800, stopOnTouch: true };
/** Torn: 8 s of free fall (about 70 m/s), then full in a quarter of a second; 4 s after. */
export const CHUTE_TORN: ChutePlan = { height: 2000, stages: [[480, 1, 0.25]], steps: 720, stopOnTouch: false };

export interface ChuteRun {
  /** Pod top's downward speed the step before the craft first touched the ground, m/s (NaN if it did not). */
  touchSpeed: number;
  /** Step of the first touch (−1 if none). */
  touchStep: number;
  /** Lines broken, and break events on lines. */
  linesBroken: number;
  lineBreakEvents: number;
  /** Deploy events seen, in order: [step, target]. */
  deployed: [number, number][];
  /** The pod top's and the canopy's mean vertical speed at the end, m/s. */
  podVy: number;
  canopyVy: number;
  /** Fastest pod fall seen, m/s (downward positive). */
  maxFall: number;
  hash: bigint;
  recording: Recording;
  parts: ChuteParts;
}

/** The hopper's craft file placed `height` up, with a packed chute (`chute`) on its pod's top point and one action per stage of `plan` (`stage0`, `stage1`, ...). */
export function chuteCraftFile(hopperText: string, plan: ChutePlan): CraftFile {
  const file = parseCraft(hopperText);
  file.place = { ...file.place, y: file.place.y + plan.height };
  const { craft } = loadCraft(hopperText);
  const pod = craft.tree.find((t) => t.id === 'pod')!;
  let point = 0;
  pod.nodeOf.forEach((n, k) => {
    if (craft.nodes[n]!.y > craft.nodes[pod.nodeOf[point]!]!.y) point = k;
  });
  file.controls = [{ id: 'chute', type: 'chute', at: { part: 'pod', point }, spec: { ...HOPPER_CHUTE } }];
  file.controlActions = plan.stages.map(([, target, seconds], k) => ({ name: `stage${k}`, targets: [{ control: 'chute', scale: target, seconds }] }));
  return file;
}

/** Runs one of the two scenes. `onSecond` is called each simulated second (progress). */
export function runChute(core: Core, hopperText: string, plan: ChutePlan, onSecond?: (s: number) => void): ChuteRun {
  const file = chuteCraftFile(hopperText, plan);
  const flight = prepareFlight(saveCraft(file));
  const setup = flight.setup;
  const built = buildControls(core, setup, flight.loaded.file, flight.loaded.craft);
  const parts = built.chutes.get('chute')!;
  const c = file.controls![0]!;
  const anchor = c.type === 'chute' ? flight.loaded.craft.tree.find((t) => t.id === 'pod')!.nodeOf[c.at.point]! : -1;
  const world = new World(core);
  try {
    const rec = new Recorder(world);
    const applied = rec.setup(setup);
    if (applied.rejected > 0) throw new Error(`${applied.rejected} setup records refused`);
    const craft = flight.loaded.craft;
    const lineEnd = parts.firstLine + CHUTE_RING;
    let lineBreakEvents = 0;
    const deployed: [number, number][] = [];
    let touchSpeed = NaN;
    let touchStep = -1;
    let maxFall = 0;
    let podVy = 0;
    let pos = world.positions();
    for (let s = 0; s < plan.steps; s++) {
      const batch = new CommandBatch();
      plan.stages.forEach(([at], k) => {
        if (at === s) sendControlAction(batch, built, `stage${k}`, 1);
      });
      const before = pos[3 * anchor + 1]!;
      rec.step(batch);
      pos = world.positions();
      podVy = (pos[3 * anchor + 1]! - before) * 60;
      maxFall = Math.max(maxFall, -podVy);
      for (const e of world.events()) {
        if (e.kind === EVENT_BREAK && e.index >= parts.firstLine && e.index < lineEnd) lineBreakEvents++;
        if (e.kind === EVENT_CHUTE_DEPLOYED) deployed.push([s, e.value]);
      }
      if (touchStep < 0 && clearance(craft, pos, flight.field) <= 0) {
        touchStep = s;
        touchSpeed = -podVy;
        if (plan.stopOnTouch) break;
      }
      if (onSecond && (s + 1) % 60 === 0) onSecond((s + 1) / 60);
    }
    // The canopy's speed over the last step, from a second reading one step on.
    const canopyBefore = parts.nodes.map((n) => pos[3 * n + 1]!);
    rec.step();
    const after = world.positions();
    const canopyVy = parts.nodes.reduce((a, n, i) => a + (after[3 * n + 1]! - canopyBefore[i]!) * 60, 0) / parts.nodes.length;
    const flags = world.snapshot().beams.flags;
    let linesBroken = 0;
    for (let k = parts.firstLine; k < lineEnd; k++) if ((flags[k]! & BEAM_BROKEN) !== 0) linesBroken++;
    return { touchSpeed, touchStep, linesBroken, lineBreakEvents, deployed, podVy, canopyVy, maxFall, hash: world.stateHash, recording: rec.finish(), parts };
  } finally {
    world.free();
  }
}
