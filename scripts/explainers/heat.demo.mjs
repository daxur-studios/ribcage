// Purpose: record the hot-world heat trial explainer (plan 035): two loaded cantilever trusses, aluminium and steel,
// replayed from the engine's own frames (core/examples/heat_frames.rs).
// The page is web/explainers/heat.html. Each segment holds as long as its narration clip plus a short tail, read from
// the wav with ffprobe, and the page maps the clip's length to simulated seconds.
// Usage: node scripts/explainers/run.mjs heat   (see scripts/explainers/README.md for the staged launcher)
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

const A = '../../artifacts/videos/explainers/heat/audio/';
const IDS = ['cold', 'heating', 'break', 'steel', 'close'];
const seconds = (id) => {
  const wav = fileURLToPath(new URL(A + id + '.wav', import.meta.url));
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { encoding: 'utf8' });
  const d = Number.parseFloat(r.stdout);
  if (!(d > 0)) throw new Error(`cannot read the length of ${wav}`);
  return d;
};
const HOLD = IDS.map((id) => Math.ceil((seconds(id) + 1.2) * 1000));

export default defineVideo({
  baseURL: 'http://127.0.0.1:5195',
  viewport: { width: 1280, height: 720 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5195'],
    url: 'http://127.0.0.1:5195/web/explainers/heat.html',
    reuseExistingServer: true,
  },
  segments: IDS.map((id) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto('/web/explainers/heat.html');
    await page.waitForFunction(() => window.__explainerReady === true);
  },
  async run({ page, video }) {
    // Nothing here needs a pointer or a segment label (it would cover the legend): hide both (they sit in the overlay's shadow root).
    await page.evaluate(() => {
      const root = document.getElementById('__stop-motion-video')?.shadowRoot;
      if (root) { const st = document.createElement('style'); st.textContent = '#pointer,#caption{display:none!important;opacity:0!important}'; root.appendChild(st); }
    });
    for (let i = 0; i < IDS.length; i++) {
      await page.evaluate(([phase, s]) => window.showPhase(phase, s), [i, HOLD[i] / 1000]);
      await video.segment(IDS[i], async () => { await video.hold(HOLD[i]); });
    }
  },
});
