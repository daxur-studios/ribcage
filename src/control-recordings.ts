/**
 * Plan 023, phase 23.8: the control-part scenes whose recordings are fixtures. Each one is the scene
 * as its own test runs it, with its host controller or timeline making the commands, so a replay
 * with no controller lands on the same hash: `scripts/control-recordings.mjs` writes them to
 * `test/fixtures/ctl-*.rcrd`, `core/tests/control_scenes.rs` replays them natively on 1, 2 and 8
 * threads in several task orders, and `test/control-recordings.test.ts` checks this build records
 * the same bytes and replays them in WebAssembly.
 *
 * The long scenes are cut short so each fixture stays under 250 KB (the setup of the larger craft
 * is most of it): what a recording proves is that the commands the controllers send replay to one
 * state everywhere, not where the craft ends.
 */
import { runAirbrake } from './airbrake-scene.ts';
import { CHUTE_LANDING, CHUTE_TORN, runChute } from './chute-scene.ts';
import { runSurfaces } from './control-surface-scene.ts';
import type { Core } from './core.ts';
import { runGimbalHold } from './gimbal-scene.ts';
import { pdSteer, runGridFinDrop } from './grid-fin-scene.ts';
import { runRcsTurn } from './rcs-scene.ts';
import type { Recording } from './recording.ts';

/** The craft files the scenes start from (the test fixtures of the same names). */
export interface ControlFixtures {
  hopper: string;
  plane: string;
  tall: string;
}

export interface ControlRecording {
  file: string;
  record: (core: Core, f: ControlFixtures) => Recording;
}

export const CONTROL_RECORDINGS: readonly ControlRecording[] = [
  { file: 'ctl-gimbal.rcrd', record: (core, f) => runGimbalHold(core, f.tall, true, 360).recording },
  { file: 'ctl-rcs.rcrd', record: (core, f) => runRcsTurn(core, f.hopper, 360, 1).recording },
  { file: 'ctl-chute.rcrd', record: (core, f) => runChute(core, f.hopper, { ...CHUTE_LANDING, height: 60, steps: 960 }).recording },
  { file: 'ctl-chute-torn.rcrd', record: (core, f) => runChute(core, f.hopper, CHUTE_TORN).recording },
  { file: 'ctl-airbrake.rcrd', record: (core, f) => runAirbrake(core, f.plane, true).recording },
  { file: 'ctl-surfaces.rcrd', record: (core) => runSurfaces(core, true).recording },
  { file: 'ctl-grid-fin.rcrd', record: (core, f) => runGridFinDrop(core, f.hopper, pdSteer(), { height: 200, steps: 240 }).recording },
];
