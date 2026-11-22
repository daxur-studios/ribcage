// Purpose: record the "nothing gets through" explainer short (plan 008, phase 8.9).
// The page is web/explainers/probe.html: schematics of the tank, pod and wing with the measured
// speeds, aims and counts; the probe's motion is re-timed to be watchable, not simulated live.
// Value: an invisible headless result (no tunnelling) as a 35-second visual with its numbers.
// Usage: node scripts/explainers/run.mjs probe
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB when the package is not installed here (see threads.demo.mjs).
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

const A = '../../artifacts/videos/explainers/probe/audio/';
const HOLD = [6500, 8000, 7000, 8000, 6000];

export default defineVideo({
  baseURL: 'http://127.0.0.1:5183',
  viewport: { width: 720, height: 1280 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5183'],
    url: 'http://127.0.0.1:5183/web/explainers/probe.html',
    reuseExistingServer: true,
  },
  segments: [
    { id: 'intro', audio: A + 'intro.wav', narration: 'Can anything get through? A probe the width of the gap rule limit, fired at real parts.', caption: 'A 0.10 m, 1.85 kg probe against a tank, a pod and a wing' },
    { id: 'shot', audio: A + 'shot.wav', narration: 'At twenty metres a second it meets the tank face, and the contact stops it. It never passes inside.', caption: 'Face centre, 20 m/s: stopped at the wall, nothing inside' },
    { id: 'aims', audio: A + 'aims.wav', narration: 'Face centre, edge, node. Three parts, nine aims. Nothing gets in.', caption: '3 parts x 3 aims: face, edge, node. 0 got in.' },
    { id: 'speeds', audio: A + 'speeds.wav', narration: 'Then faster. Three hundred. Eight hundred. Fifteen hundred. The movement clamp catches it, and it still stays outside.', caption: '45 shots to 200 m/s, 54 more to 1500: 0 got in' },
    { id: 'close', audio: A + 'close.wav', narration: 'Ninety-nine shots. None got in. No triangle tests were needed.', caption: '99 shots. None got in.' },
  ],
  async ready(page) {
    await page.goto('/web/explainers/probe.html');
    await page.waitForFunction(() => window.__explainerReady === true);
  },
  async run({ page, video }) {
    for (let i = 0; i < HOLD.length; i++) {
      await page.evaluate(phase => window.showPhase(phase), i);
      await video.segment(['intro', 'shot', 'aims', 'speeds', 'close'][i], async () => { await video.hold(HOLD[i]); });
    }
  },
});
