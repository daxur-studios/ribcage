// Purpose: record the Heat page explainer (plan 035, 35.1 and 35.2): a burning rocket beside its cold
// twin, a lander on a world as hot as Venus, the same lander with the air cooled in time, and a hotter
// world, each played live on the page.
// Each segment holds as long as its narration clip plus a short tail, read from the wav with ffprobe.
// Usage: node scripts/explainers/run.mjs heat-craft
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

const A = '../../artifacts/videos/explainers/heat-craft/audio/';
const FIRE = { scene: 'fire', craft: 'tall-rocket' };
const HOT = { scene: 'planet', craft: 'hopper' };
/** Each segment: the scene it starts (none carries on), the level, the seconds run before it shows, and whether the air is then cooled. */
const BEATS = [
  ['start', { ...FIRE, skip: 0 }],
  ['weak', { ...FIRE, skip: 11 }],
  ['down', { ...FIRE, skip: 33 }],
  ['venus', { ...HOT, skip: 25 }],
  ['cool', { ...HOT, skip: 20, cool: true }],
  ['hotter', { scene: 'planet', craft: 'tall-rocket', level: 600, skip: 57 }],
  ['close', null],
];
const seconds = (id) => {
  const wav = fileURLToPath(new URL(A + id + '.wav', import.meta.url));
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { encoding: 'utf8' });
  const d = Number.parseFloat(r.stdout);
  if (!(d > 0)) throw new Error(`cannot read the length of ${wav}`);
  return d;
};

export default defineVideo({
  baseURL: 'http://127.0.0.1:5195',
  viewport: { width: 1280, height: 720 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5195'],
    url: 'http://127.0.0.1:5195/web/heat.html',
    reuseExistingServer: true,
  },
  segments: BEATS.map(([id]) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto('/web/heat.html');
    await page.waitForFunction(() => typeof window.advance === 'function', null, { timeout: 60000 });
  },
  async run({ page, video }) {
    // Nothing here needs a pointer or a segment label: hide both (they sit in the overlay's shadow root).
    await page.evaluate(() => {
      const root = document.getElementById('__stop-motion-video')?.shadowRoot;
      if (root) { const st = document.createElement('style'); st.textContent = '#pointer,#caption{display:none!important;opacity:0!important}'; root.appendChild(st); }
    });
    for (const [id, beat] of BEATS) {
      if (beat) await page.evaluate((b) => window.play(b), beat);
      await video.segment(id, async () => { await video.hold(Math.ceil((seconds(id) + 1.2) * 1000)); });
    }
  },
});
