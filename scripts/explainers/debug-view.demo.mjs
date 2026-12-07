// Purpose: record the debug view demo (plan 026, phase 26.4): the Debug page walking its categories over its scenes.
// Each segment holds as long as its narration clip plus a short tail, read from the wav with ffprobe. A scene change
// reloads the page with ?mask=0 (nothing drawn) and the segment switches categories on one by one, as a user would.
// Usage: node scripts/explainers/run.mjs debugview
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

const A = '../../artifacts/videos/debug-view/audio/';
// id, the page query it plays on (null: stay on the page), the categories it switches on in order
const PLAN = [
  ['intro', 'scene=hopper&mask=0&speed=1', []],
  ['hopper', null, ['colliders', 'contacts']],
  ['headon', 'scene=headon&mask=0&speed=1', ['contacts', 'joints']],
  ['rover', 'scene=rover&mask=0&speed=1', ['groundPatch', 'contacts', 'forces']],
  ['raft', 'scene=raft&mask=0&speed=1', ['forces', 'gravity']],
  ['planet', 'scene=planet&mask=0&skip=4480&speed=1', ['sleep', 'gravity', 'islands']],
  ['close', null, ['all']],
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
  baseURL: 'http://127.0.0.1:5187',
  viewport: { width: 1120, height: 800 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5187'],
    url: 'http://127.0.0.1:5187/web/debug.html',
    reuseExistingServer: true,
  },
  segments: IDS.map((id) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto('/web/debug.html?scene=hopper&mask=0&speed=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
  },
  async run({ page, video }) {
    for (let i = 0; i < PLAN.length; i++) {
      const [id, query, cats] = PLAN[i];
      if (i > 0 && query !== null) {
        await page.goto(`/web/debug.html?${query}`);
        await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 240000 });
      }
      await video.segment(id, async () => {
        const each = Math.max(800, Math.floor(HOLD[i] / (cats.length + 1)));
        await video.hold(each);
        for (const c of cats) {
          await video.click(page.locator(c === 'all' ? '#cat-all' : `label:has(#cat-${c})`));
          await video.hold(each);
        }
      });
    }
  },
});
