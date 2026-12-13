// Purpose: record the Surface loads short (plan 030, phase 30.7) on the craft page's "Surface loads" scene: a scripted
// exhaust load comes down on regolith, crosses the pad's edge, settles on sand beside a parked rover and lifts off.
// One page load at half pace; each segment waits for the scene's step and checks the status line's eroded tally.
// Each segment is narrated (local Kokoro, made by `node scripts/explainers/run.mjs surface`).
// Usage: node scripts/explainers/run.mjs surface
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB (a file:// URL on Windows) when the package is not installed here; Chrome.
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

const PORT = 5191;
const A = '../../artifacts/videos/surface-loads/audio/';
const status = (page) => page.locator('#status').textContent();
/** Waits until the page has drawn step `n` or later. */
const at = (page, n) => page.waitForFunction((s) => Number(/step (\d+)/.exec(document.getElementById('status').textContent)?.[1] ?? -1) >= s, n, { timeout: 300000 });
/** The eroded kilograms per row, from the status line: [regolith, sand, pad]. */
async function eroded(page) {
  const t = await status(page);
  const m = /\(regolith (\d+), sand (\d+), pad (\d+)\)/.exec(t);
  if (!m) throw new Error(`no eroded tally on the status line: ${t}`);
  return m.slice(1).map(Number);
}

export default defineVideo({
  baseURL: `http://127.0.0.1:${PORT}`,
  viewport: { width: 1280, height: 720 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), String(PORT)],
    url: `http://127.0.0.1:${PORT}/web/craft.html`,
    reuseExistingServer: true,
  },
  segments: [
    { id: 'intro', audio: A + 'intro.wav', narration: 'intro', caption: 'Surface loads: a scripted exhaust load on regolith, a pad and sand' },
    { id: 'regolith', audio: A + 'regolith.wav', narration: 'regolith', caption: '12 kN at 1.5 m over regolith' },
    { id: 'pad', audio: A + 'pad.wav', narration: 'pad', caption: 'across the pad: nothing to erode' },
    { id: 'sand', audio: A + 'sand.wav', narration: 'sand', caption: 'settled on sand beside a parked rover' },
    { id: 'launch', audio: A + 'launch.wav', narration: 'launch', caption: 'launch: 16 kN, then the load climbs away' },
    { id: 'close', audio: A + 'close.wav', narration: 'close', caption: 'same hash every run, debris capped, no beam broken' },
  ],
  async ready(page) {
    // Paused at step 60, the moment the load switches on, with the status line open.
    await page.goto('/web/craft.html?scene=exhaust&stopat=60&pace=0.5');
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('step 60'), null, { timeout: 120000 });
    await page.evaluate(() => { document.getElementById('details').open = true; });
    await page.waitForTimeout(1000);
  },
  async run({ page, video }) {
    await video.segment('intro', async () => { await video.hold(2500); });
    await video.segment('regolith', async () => {
      await video.click(page.locator('#pause'));
      await at(page, 560);
      const [r] = await eroded(page);
      if (!(r > 0)) throw new Error(`regolith: nothing eroded by step 560`);
      console.log(`regolith: ${(await status(page)).slice(0, 200)}`);
    });
    await video.segment('pad', async () => {
      await at(page, 940);
      const [, , p] = await eroded(page);
      if (p !== 0) throw new Error(`pad: the pad eroded ${p} kg`);
    });
    await video.segment('sand', async () => {
      await at(page, 1250);
      const [, s] = await eroded(page);
      if (!(s > 0)) throw new Error(`sand: nothing eroded by step 1250`);
    });
    await video.segment('launch', async () => { await at(page, 1500); });
    await video.segment('close', async () => {
      await at(page, 1800);
      const t = await status(page);
      console.log(`close: ${t.slice(0, 240)}`);
      await video.hold(2500);
    });
  },
});
