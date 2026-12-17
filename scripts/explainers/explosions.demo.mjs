// Purpose: record the Explosions page explainer (plan 022, phase 22.6): the blast law, a tower near a
// blast, bare frames, a crater, and the rocket and plane crashes, each scene played live on the page.
// Each segment holds as long as its narration clip plus a short tail, read from the wav with ffprobe.
// Usage: node scripts/explainers/run.mjs explosions
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB when the package is not installed here; Chrome (channel 'chrome').
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

const A = '../../artifacts/videos/explainers/explosions/audio/';
/** Each segment: the scene it shows, and whether it plays at a quarter speed. */
const BEATS = [
  ['intro', 'law', false],
  ['tower', 'tower', true],
  ['bare', 'bare', true],
  ['crater', 'crater', false],
  ['rocket', 'rocket', true],
  ['plane', 'plane', true],
  ['close', 'tower', false],
];
const seconds = (id) => {
  const wav = fileURLToPath(new URL(A + id + '.wav', import.meta.url));
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { encoding: 'utf8' });
  const d = Number.parseFloat(r.stdout);
  if (!(d > 0)) throw new Error(`cannot read the length of ${wav}`);
  return d;
};

export default defineVideo({
  baseURL: 'http://127.0.0.1:5189',
  viewport: { width: 1280, height: 720 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5189'],
    url: 'http://127.0.0.1:5189/web/explosions.html',
    reuseExistingServer: true,
  },
  segments: BEATS.map(([id]) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto('/web/explosions.html');
    await page.waitForFunction(() => typeof window.advance === 'function', null, { timeout: 60000 });
  },
  async run({ page, video }) {
    // Nothing here needs a pointer: hide the recorder's arrow (it sits in the overlay's shadow root).
    await page.evaluate(() => {
      const root = document.getElementById('__stop-motion-video')?.shadowRoot;
      if (root) { const st = document.createElement('style'); st.textContent = '#pointer{display:none!important;opacity:0!important}'; root.appendChild(st); }
    });
    for (const [id, scene, slow] of BEATS) {
      await video.segment(id, async () => {
        // The last beat replays the tower with the effects off: the same scene, only the beams drawn.
        await page.locator('#fx').setChecked(id !== 'close');
        await page.locator('#slow').setChecked(slow);
        await page.selectOption('#scene', scene);
        await video.hold(Math.ceil((seconds(id) + 1.2) * 1000));
      });
    }
  },
});
