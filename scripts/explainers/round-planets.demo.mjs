// Purpose: record the round planets demo (plan 020, phase 20.8): the Tiny planet page playing its own scenes.
// Each segment holds as long as its narration clip plus a short tail, read from the wav with ffprobe. Scenes that
// need a long settle load with ?skip=<steps> (the page runs those steps before it draws), so no segment is sped up.
// Usage: node scripts/explainers/run.mjs roundplanets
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

const A = '../../artifacts/videos/round-planets/audio/';
// id, the scene page it plays on (a scene change reloads the page; the parked ones share one page)
const PLAN = [
  ['north', 'scene=parked&view=1&speed=2'],
  ['south', null],
  ['equator', null],
  ['knock', null],
  ['lap', 'scene=lap&view=follow&speed=0'],
  ['hop', 'scene=hop&view=follow&speed=0'],
  ['raft', 'scene=raft&view=follow&speed=2'],
];
const IDS = PLAN.map((p) => p[0]);
const seconds = (id) => {
  const wav = fileURLToPath(new URL(A + id + '.wav', import.meta.url));
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { encoding: 'utf8' });
  const d = Number.parseFloat(r.stdout);
  if (!(d > 0)) throw new Error(`cannot read the length of ${wav}`);
  return d;
};
const HOLD = IDS.map((id) => Math.ceil((seconds(id) + 0.8) * 1000));

export default defineVideo({
  baseURL: 'http://127.0.0.1:5186',
  viewport: { width: 1120, height: 800 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5186'],
    url: 'http://127.0.0.1:5186/web/planet.html',
    reuseExistingServer: true,
  },
  segments: IDS.map((id) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto('/web/planet.html?scene=parked&view=1&speed=2');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
  },
  async run({ page, video }) {
    const upTo = (n) => page.waitForFunction((k) => Number(document.documentElement.dataset.step) >= k, n, { timeout: 300000, polling: 250 });
    const speed = (v) => page.selectOption('#speed', String(v));
    for (let i = 0; i < PLAN.length; i++) {
      const [id, query] = PLAN[i];
      if (i > 0 && query !== null) {
        await page.goto(`/web/planet.html?${query}`);
        await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 240000 });
      }
      await video.segment(id, async () => {
        if (id === 'south') {
          await page.selectOption('#view', '2');
          await video.hold(HOLD[i]);
        } else if (id === 'equator') {
          await page.selectOption('#view', '3');
          await video.hold(HOLD[i]);
          // Fast-forward the rest of the settle, flat out, so the knock starts from a world at rest.
          await speed(0);
          await upTo(4480);
          await speed(1);
        } else if (id === 'knock') {
          await video.hold(1200);
          await page.selectOption('#knockwho', '2');
          await video.click(page.locator('#knock'));
          await video.hold(Math.max(500, HOLD[i] - 1200));
          await page.waitForFunction(() => document.getElementById('state').textContent.startsWith('at rest'), null, { timeout: 120000 });
        } else if (id === 'lap') {
          await upTo(2000);
          await speed(16);
          await video.hold(HOLD[i]);
        } else if (id === 'hop') {
          await upTo(1500);
          await speed(4);
          await video.hold(HOLD[i]);
        } else {
          await video.hold(HOLD[i]);
        }
      });
    }
  },
});
