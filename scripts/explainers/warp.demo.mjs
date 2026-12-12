// Purpose: record the Warp short (plan 025, phase 25.6): the craft page's "Warp on rails" scene. The hopper arrives
// off rails at 50 km, Warp 100x packs it and the page's rails carry it to the 90 km floor, where it unpacks live; then
// Warp 10x and Stop warp by hand. Each unpack is checked on the status line: no beam broken since the pack.
// Each segment is narrated (local Kokoro, made by `node scripts/explainers/run.mjs warp`).
// Usage: node scripts/explainers/run.mjs warp
// Needs: STOP_MOTION_CLI and STOP_MOTION_LIB when the package is not installed here; Chrome (channel 'chrome').
import { fileURLToPath } from 'node:url';

const lib = process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui';
let defineVideo;
try {
  ({ defineVideo } = await import(lib));
} catch (error) {
  throw new Error(`could not load stop-motion-ui from "${lib}"; set STOP_MOTION_LIB to its lib/index.mjs (${error.message})`);
}

const A = '../../artifacts/videos/warp/audio/';
const status = (page) => page.locator('#status').textContent();

/** Opens the Warp scene with the status line showing, and waits for its first live second. */
async function open(page) {
  await page.goto('/web/craft.html?scene=warp');
  await page.waitForFunction(() => Number(/ step (\d+) \(/.exec(document.getElementById('status').textContent)?.[1] ?? -1) >= 30, null, { timeout: 120000 });
  await page.evaluate(() => { document.getElementById('details').open = true; });
}
/** Waits for the unpack and fails the take if any beam broke after the pack. */
async function unpacked(page, what) {
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('unpacked'), null, { timeout: 300000 });
  const t = await status(page);
  if (!/beams broken since pack 0\b/.test(t)) throw new Error(`${what}: beams broke after the unpack: ${t}`);
  console.log(`${what}: ${/unpacked[^·]*·[^·]*/.exec(t)?.[0]}`);
}

export default defineVideo({
  baseURL: 'http://127.0.0.1:5188',
  viewport: { width: 1280, height: 720 },
  captureFps: 15,
  browser: { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5188'],
    url: 'http://127.0.0.1:5188/web/craft.html',
    reuseExistingServer: true,
  },
  segments: [
    { id: 'intro', audio: A + 'intro.wav', narration: 'intro', caption: 'Warp on rails: the hopper arrives at 50 km, live' },
    { id: 'warp', audio: A + 'warp.wav', narration: 'warp', caption: 'Warp 100x: packed, carried on the rails' },
    { id: 'unpack', audio: A + 'unpack.wav', narration: 'unpack', caption: 'unpacked live at 90 km' },
    { id: 'stop', audio: A + 'stop.wav', narration: 'stop', caption: 'Warp 10x, then Stop warp' },
    { id: 'close', audio: A + 'close.wav', narration: 'close', caption: 'the rails are the game\'s' },
  ],
  async ready(page) {
    await open(page);
  },
  async run({ page, video }) {
    await video.segment('intro', async () => { await video.hold(1500); });
    await video.segment('warp', async () => {
      await video.click(page.locator('#mech button[data-mech="warp100"]'));
      await page.waitForFunction(() => document.getElementById('status').textContent.includes('warp 100×'), null, { timeout: 60000 });
      await video.hold(2000);
    });
    await video.segment('unpack', async () => {
      await unpacked(page, 'warp 100x to the floor');
      await video.hold(2500);
    });
    await open(page);
    await video.segment('stop', async () => {
      await video.click(page.locator('#mech button[data-mech="warp10"]'));
      await page.waitForFunction(() => document.getElementById('status').textContent.includes('warp 10×'), null, { timeout: 60000 });
      await video.hold(3000);
      await video.click(page.locator('#mech button[data-mech="unwarp"]'));
      await unpacked(page, 'warp 10x, stopped by hand');
      await video.hold(2000);
    });
    await video.segment('close', async () => { await video.hold(1500); });
  },
});
