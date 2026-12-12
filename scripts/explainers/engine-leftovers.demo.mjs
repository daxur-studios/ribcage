// Purpose: record the milestone 19 leftovers short (plan 025, phase 25.6) on the craft page: the Scale group's B3
// scene with the core step time, the 1000 km rover drawn the old f32 way and with the render origin, and the wing
// folding with self-collision on (the wrong-side guard). The Stability group has its own short (stability.demo.mjs).
// Each segment is narrated (local Kokoro, made by `node scripts/explainers/run.mjs leftovers`).
// Usage: node scripts/explainers/run.mjs leftovers
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB (a file:// URL on Windows) when the package is not installed here; Chrome.
import { craftCases } from './craft-cases.mjs';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

export default craftCases(defineVideo, {
  port: 5189,
  preload: true,
  audioDir: '../../artifacts/videos/engine-leftovers/audio/',
  intro: 'Milestone 19 leftovers',
  close: 'live beams throughout',
  cases: [
    ['scale', 'scene=s2-16', 300, 'Scale: 16 craft with wreckage, core step time on the status line'],
    ['farjitter', 'scene=far-1000&jitter=1', 300, '1000 km out, old f32 drawing: it shakes'],
    ['farfixed', 'scene=far-1000', 300, '1000 km out, render origin: within 0.1 mm of the core'],
    ['guard', 'scene=selfwing', 180, 'Self-collision on: the wing stops on the fuselage'],
  ],
});
