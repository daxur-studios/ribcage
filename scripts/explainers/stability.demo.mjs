// Purpose: record the Stability short (plan 025, phase 25.6; Plan 013, 13.7) on the craft page's Stability group: the
// pinned wing and the 20 m tower, each knocked once, with structural damping off and on. Each take checks the knock
// is on the status line.
// Each segment is narrated (local Kokoro, made by `node scripts/explainers/run.mjs stability`).
// Usage: node scripts/explainers/run.mjs stability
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
  port: 5190,
  audioDir: '../../artifacts/videos/stability/audio/',
  intro: 'Stability: structural damping off and on',
  close: 'guards green, monitor quiet',
  cases: [
    ['ringoff', 'scene=ring-off', 720, 'Pinned wing, structural damping off'],
    ['ringon', 'scene=ring-on', 720, 'Pinned wing, damping on'],
    ['toweroff', 'scene=tower-off', 720, '20 m tower, damping off'],
    ['toweron', 'scene=tower-on', 720, '20 m tower, damping on'],
  ],
  check(id, status) {
    if (!/after the knock/.test(status)) throw new Error(`${id}: no knock on the status line: ${status}`);
  },
});
