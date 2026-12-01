// Purpose: record the catch tower ram explainer (plan 014, phase 14.8).
// The page is web/explainers/catch-ram.html, replaying the engine's own frames. Each segment holds as
// long as its narration clip plus a short tail, read from the wav with ffprobe.
// Usage: node scripts/explainers/run.mjs catchram
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB when the package is not installed here.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

const A = '../../artifacts/videos/explainers/catch-ram/audio/';
const IDS = ['intro', 'slow', 'crush', 'break', 'caught', 'fall', 'close'];
const seconds = (id) => {
  const wav = fileURLToPath(new URL(A + id + '.wav', import.meta.url));
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { encoding: 'utf8' });
  const d = Number.parseFloat(r.stdout);
  if (!(d > 0)) throw new Error(`cannot read the length of ${wav}`);
  return d;
};
const HOLD = IDS.map((id) => Math.ceil((seconds(id) + 1.2) * 1000));

export default defineVideo({
  baseURL: 'http://127.0.0.1:5185',
  viewport: { width: 720, height: 1280 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5185'],
    url: 'http://127.0.0.1:5185/web/explainers/catch-ram.html',
    reuseExistingServer: true,
  },
  segments: IDS.map((id) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto('/web/explainers/catch-ram.html');
    await page.waitForFunction(() => window.__explainerReady === true);
  },
  async run({ page, video }) {
    for (let i = 0; i < IDS.length; i++) {
      await page.evaluate(([phase, s]) => window.showPhase(phase, s), [i, HOLD[i] / 1000]);
      await video.segment(IDS[i], async () => { await video.hold(HOLD[i]); });
    }
  },
});
