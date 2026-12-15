/**
 * Purpose: the six scenes of the physics-warp cost sweep (Plan 029, 29.1): a rover on terrain, the
 * plane in flight, a rocket climbing in air, the same rocket in vacuum, six parked craft asleep, and
 * the large scale craft (milestone 12's full-scale booster on its tower), plus milestone 12's giant
 * one-island craft for the node-heavy end. Each is a setup, the commands of each step and the window
 * to time.
 * Value: the recordings the sweep times (natively and in the browser) and the catch-up hash test run
 * the same scenes, built from the page's own scene code and the committed tapes.
 */
import { CommandBatch } from './commands.ts';
import { scenarioFor } from './craft-page.ts';
import { readTape } from './planet-tour.ts';
import { decodeRecording, type Recording } from './recording.ts';
import { buildScale } from './scale-scenes.ts';
import { BURN_SECONDS, fuelTallRocket, PAD_STEPS, prepareTallRocket } from './tall-rocket.ts';

export type WarpSceneId = 'rover' | 'plane' | 'rocket-air' | 'rocket-vacuum' | 'parked' | 'large' | 'giant';
export const WARP_SCENES: readonly WarpSceneId[] = ['rover', 'plane', 'rocket-air', 'rocket-vacuum', 'parked', 'large', 'giant'];

/** The files the scenes are built from: craft files' text and the committed tapes' bytes. */
export interface WarpCostInputs {
  /** `test/fixtures/tall-rocket.craft.json`. */
  rocket: string;
  /** `test/fixtures/hopper.craft.json` (the scale scenes need it). */
  hopper: string;
  /** `test/fixtures/plane-circuit.rcrd`. */
  planeCircuit: Uint8Array;
  /** `test/fixtures/planet-parked.rcrd.gz`, unzipped. */
  parked: Uint8Array;
}

export interface WarpCostScene {
  id: WarpSceneId;
  label: string;
  setup: Uint8Array;
  /** Steps the scene runs; the timed window is steps `from` up to `steps`. */
  steps: number;
  from: number;
  /** The commands of step `step` (empty when there are none). */
  list(step: number): Uint8Array;
  /**
   * The tape a taped scene plays (the page's player path, `ListPlayer`); null for a scripted scene,
   * whose lists are built step by step as the page's `commandLists` does.
   */
  tape: Recording | null;
}

const EMPTY = new Uint8Array(0);

/** A scripted scene's step: a fresh batch the script fills, as the page builds it. */
function scripted(script: (batch: CommandBatch, step: number) => void): (step: number) => Uint8Array {
  return (step) => {
    const b = new CommandBatch();
    script(b, step);
    return b.count > 0 ? b.bytes.slice() : EMPTY;
  };
}

/** A taped scene: the tape's setup and lists, cut to `steps` with `from` the first step timed. */
function taped(id: WarpSceneId, label: string, tape: Recording, steps: number, from: number): WarpCostScene {
  if (tape.steps < steps) throw new Error(`the ${id} tape has ${tape.steps} steps, fewer than ${steps}`);
  return { id, label, setup: tape.lists[0]!, steps, from, list: (s) => tape.lists[s + 1]!, tape };
}

/**
 * The craft page's "Tall rocket burn" (`rocket-page.ts`, `rocketBurn`): five fuelled tanks at full
 * throttle, 2 s on the clamp, then free. The page runs it with no air (`aero: false`); `aero: true`
 * is the same rocket with the air and its body stations.
 */
function rocketClimb(text: string, aero: boolean): WarpCostScene {
  const rocket = prepareTallRocket(text, { aero });
  const craft = rocket.flight.loaded.craft;
  fuelTallRocket(rocket.flight.setup, rocket, BURN_SECONDS);
  rocket.flight.setup.setThrottle(0, 1);
  return {
    id: aero ? 'rocket-air' : 'rocket-vacuum',
    label: aero ? 'rocket climbing in air' : 'the same rocket in vacuum',
    setup: rocket.flight.setup.bytes.slice(),
    // Free from step 120; timed from 4 s (clear of the pad) to the flame-out at 12 s.
    steps: BURN_SECONDS * 60,
    from: 240,
    list: scripted((batch, step) => {
      if (step === PAD_STEPS) for (const n of rocket.clamp) batch.setInvMass(n, 1 / craft.nodes[n]!.mass);
    }),
    tape: null,
  };
}

/** Builds one scene. */
export function warpCostScene(id: WarpSceneId, inputs: WarpCostInputs): WarpCostScene {
  switch (id) {
    case 'rover': {
      // The craft page's "Rover" scene with sleeping on (the page default): it drives from step 180 to 480.
      const sc = scenarioFor('rover', '', { sleeping: true });
      const script = sc.script;
      if (!script) throw new Error('the rover scene has no script');
      return { id, label: 'rover on terrain', setup: sc.flight.setup.bytes.slice(), steps: 480, from: 240, list: scripted(script), tape: null };
    }
    case 'plane':
      // The committed circuit: the plane starts in the air at cruise; seconds 10 to 20 are timed.
      return taped(id, 'plane in flight', decodeRecording(inputs.planeCircuit), 1200, 600);
    case 'rocket-air':
      return rocketClimb(inputs.rocket, true);
    case 'rocket-vacuum':
      return rocketClimb(inputs.rocket, false);
    case 'parked': {
      // The planet page's six parked craft: every craft has parked long before the tape's first knock.
      const { rec, info } = readTape(inputs.parked);
      const knock = info.knocks.length > 0 ? info.knocks[0]!.list : rec.steps + 1;
      const steps = Math.floor((knock - 1) / 60) * 60;
      return taped(id, 'six parked craft, asleep', rec, steps, steps - 600);
    }
    case 'large': {
      // Milestone 12's full-scale catch tower holding a booster (Plan 015, S5 "full" at point 1).
      const scene = buildScale('S5', 1, 'full', { hopper: inputs.hopper });
      return { id, label: 'large craft (S5 full)', setup: scene.setup, steps: scene.limit, from: scene.from, list: (s) => scene.script(s) ?? EMPTY, tape: null };
    }
    case 'giant': {
      // Milestone 12's one connected craft (Plan 015, S8): a chain of 16 unit rovers, one island, so
      // threads cannot share it.
      const scene = buildScale('S8', 16, '', { hopper: inputs.hopper });
      return { id, label: 'giant one-island craft (S8, 16 rovers)', setup: scene.setup, steps: scene.limit, from: scene.from, list: (s) => scene.script(s) ?? EMPTY, tape: null };
    }
  }
}
