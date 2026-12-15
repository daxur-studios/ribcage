// Purpose: record the travelling blast explainer (plan 022, phase 22.2b), or with SHORT=blastbare the bare tower one (22.2c).
// The page is web/explainers/blast.html, replaying the engine's own frames (scripts/explainers/blast-frames.ts).
// Each segment holds as long as its narration clip plus a short tail, read from the wav with ffprobe.
// Manual segments suit a replay: stop-motion-ui 0.5.0's guided steps are for interactive UIs.
// Usage: node scripts/explainers/run.mjs blast   (or blastbare)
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

// The two shorts share the page: 22.2b is phases 0-4, 22.2c's bare tower is phases 5-7.
const BARE = process.env.SHORT === 'blastbare';
const A = BARE ? '../../artifacts/videos/explainers/blast-bare/audio/' : '../../artifacts/videos/explainers/blast/audio/';
const IDS = BARE ? ['bareintro', 'bare', 'bareclose'] : ['intro', 'tower', 'timing', 'nuclear', 'close'];
const PHASES = BARE ? [5, 6, 7] : [0, 1, 2, 3, 4];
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
    url: 'http://127.0.0.1:5185/web/explainers/blast.html',
    reuseExistingServer: true,
  },
  segments: IDS.map((id) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto('/web/explainers/blast.html');
    await page.waitForFunction(() => window.__explainerReady === true);
  },
  async run({ page, video }) {
    // Nothing here needs a pointer: hide the recorder's arrow (it sits in the overlay's shadow root).
    await page.evaluate(() => {
      const root = document.getElementById('__stop-motion-video')?.shadowRoot;
      if (root) { const st = document.createElement('style'); st.textContent = '#pointer{display:none!important;opacity:0!important}'; root.appendChild(st); }
    });
    for (let i = 0; i < IDS.length; i++) {
      await page.evaluate(([phase, s]) => window.showPhase(phase, s), [PHASES[i], HOLD[i] / 1000]);
      await video.segment(IDS[i], async () => { await video.hold(HOLD[i]); });
    }
  },
});
