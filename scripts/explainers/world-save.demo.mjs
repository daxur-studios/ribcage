// Purpose: record the world save short (plan 024, phase 24.7): on the craft page, save the world in
// the middle of a wreck, run on to a set step and note the hash, load the save, run on to the same
// step and get the same hash. Two scenes: two rovers crushed head-on (broken beams, split craft),
// and a rover in mud (a rutted ground).
// Each segment is narrated (local Kokoro, made by `node scripts/explainers/run.mjs worldsave`).
// Usage: node scripts/explainers/run.mjs worldsave
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB when the package is not installed here; Chrome (channel 'chrome').
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

const A = '../../artifacts/videos/world-save/audio/';
const SAVES = fileURLToPath(new URL('../../artifacts/videos/world-save/saves/', import.meta.url));
mkdirSync(SAVES, { recursive: true });
/** id prefix, craft page query, the step the save is taken at, the step both runs stop at. */
const CASES = [
  ['crash', 'scene=headon&slow=0&pace=1', 20, 300],
  ['mud', 'scene=mud&pace=2', 1400, 2280],
];
const IDS = ['intro', ...CASES.flatMap(([id]) => [`${id}save`, `${id}run`, `${id}load`, `${id}same`]), 'close'];

const statusText = (page) => page.locator('#status').textContent();
/** Waits until the live run is paused at `step`; returns the hash on the status line. */
async function pausedAt(page, step) {
  await page.waitForFunction(
    (s) => {
      const t = document.getElementById('status').textContent;
      return t.startsWith('paused') && t.includes(` step ${s} (`);
    },
    step,
    { timeout: 300000 },
  );
  const m = /hash (0x[0-9a-f]+)/.exec(await statusText(page));
  if (!m) throw new Error('no hash on the status line');
  return m[1];
}
async function openRecordingMenu(page, video) {
  const open = await page.locator('details.pop:has(#save-world)').evaluate((d) => d.open);
  if (!open) await video.click(page.locator('details.pop:has(#save-world) > summary'));
}

export default defineVideo({
  baseURL: 'http://127.0.0.1:5187',
  viewport: { width: 1280, height: 720 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5187'],
    url: 'http://127.0.0.1:5187/web/craft.html',
    reuseExistingServer: true,
  },
  segments: IDS.map((id) => ({ id, audio: A + id + '.wav', narration: id, caption: id })),
  async ready(page) {
    await page.goto(`/web/craft.html?${CASES[0][1]}&stopat=${CASES[0][2]}`);
    await page.waitForFunction(() => document.body.innerText.includes('Craft lab'));
  },
  async run({ page, video }) {
    await video.segment('intro', async () => { await video.hold(1500); });
    for (const [id, query, saveAt, endAt] of CASES) {
      const file = SAVES + `${id}.rcws`;
      let ran = '';
      await video.segment(`${id}save`, async () => {
        if (id !== CASES[0][0]) await page.goto(`/web/craft.html?${query}&stopat=${saveAt}`);
        await pausedAt(page, saveAt);
        await openRecordingMenu(page, video);
        const [download] = await Promise.all([page.waitForEvent('download'), video.click(page.locator('#save-world'))]);
        await download.saveAs(file);
        await page.waitForFunction(() => /Saved the world at step/.test(document.getElementById('status').textContent));
        await video.hold(1500);
      });
      await video.segment(`${id}run`, async () => {
        await page.evaluate((s) => window.__ribcage.stopAt(s), endAt);
        await video.click(page.locator('#pause'));
        ran = await pausedAt(page, endAt);
        await video.hold(1500);
      });
      await video.segment(`${id}load`, async () => {
        await openRecordingMenu(page, video);
        await page.locator('#load-world').setInputFiles(file);
        await page.waitForFunction(() => /Loaded .* step \d+, hash/.test(document.getElementById('status').textContent));
        await video.hold(2500);
      });
      await video.segment(`${id}same`, async () => {
        await page.evaluate((s) => window.__ribcage.stopAt(s), endAt);
        await video.click(page.locator('#pause'));
        const again = await pausedAt(page, endAt);
        if (again !== ran) throw new Error(`${id}: the loaded world ended on ${again}, the first run on ${ran}`);
        console.log(`${id}: both runs end on ${ran} at step ${endAt}`);
        await video.hold(2500);
      });
    }
    await video.segment('close', async () => { await video.hold(1000); });
  },
});
