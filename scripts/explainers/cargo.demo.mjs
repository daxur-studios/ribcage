import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5196', route = '/web/cargo.html?stepped=1';
const lines = {
  "ship": "This is the cargo ship again, but now its load is really inside it. Twelve holds, with a hundred and ninety two containers of water, soil and metal.",
  "asleep": "While nothing happens, none of the containers are simulated. They are only weight on the hull.",
  "hit": "Something hits two of the holds. The side tears open, the air rushes out, and tanks burst. Only those two holds wake up. The other ten stay asleep.",
  "out": "What is loose tumbles, bumps into the walls, and leaves through the hole.",
  "shake": "Lower down, the thick air shakes the ship harder than the fixings can hold. Now everything inside comes loose, and the ship breaks apart.",
  "fall": "Containers burst in the wind. Small fragments burn, and the rest comes down.",
  "ground": "Where it lands, it stays: heaps of soil and metal, drawn far bigger than life.",
  "moon": "The same hit above the Moon. There is no wind to shake the rest loose, so most of the load stays aboard.",
  "wreck": "Until the ship hits the ground. Then every hold breaks open at once.",
  "end": "The same interior is made to work for planes, colonies and passengers too. Those are not connected yet."
};
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepCargo?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5196'],
    url: base + '/web/cargo.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/cargo/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    // Wait on simulated time, not on a result.
    const to = async s => video.advanceUntil(async () => await page.evaluate(() => Number(document.querySelector('canvas').dataset.time)) >= s, { maxFrames: 1500, timeoutMs: 600_000 });
    await video.segment('ship', async () => { await to(1); });
    await video.segment('asleep', async () => { await press('Hold'); await to(3); });
    await video.segment('hit', async () => { await press('Hit it'); await to(9); });
    await video.segment('out', async () => { await to(16); });
    await video.segment('shake', async () => { await press('16×'); await press('Ship'); await to(43); await press('1×'); await to(53); });
    await video.segment('fall', async () => { await press('4×'); await press('Wide'); await to(75); await press('16×'); await press('Above'); await to(260); });
    await video.segment('ground', async () => { await press('From the ground'); await to(330); });
    await video.segment('moon', async () => { await press('1×'); await press('Ship'); await press('No air (Moon)'); await to(1); await press('Hit it'); await to(8); await press('16×'); await to(66); });
    await video.segment('wreck', async () => { await press('4×'); await press('Wide'); await to(100); });
    await video.segment('end', async () => { await press('1×'); });
  },
});
