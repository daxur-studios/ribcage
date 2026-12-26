import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5196', route = '/web/cargo.html?stepped=1';
const lines = {
  "ship": "A cargo ship, three hundred and sixty metres long, ninety kilometres up, with seventeen thousand tonnes of water, soil and metal aboard.",
  "hit": "Something hits it. The holds near the middle burst, and what was inside flies out.",
  "burn": "It meets the air at seven and a half kilometres a second. Small fragments heat up and burn away. Bigger ones survive.",
  "frame": "The frame glows, and the thickening air pulls more of it apart.",
  "fall": "The air slows everything. Most of the load comes down within a few tens of kilometres. Stray pieces land more than a hundred kilometres short.",
  "ground": "Where it lands, it stays: heaps of soil and metal, and puddles. They are drawn far bigger than life. This load really raises the ground by millimetres.",
  "moon": "The same ship on the Moon. With no air, nothing burns, and nothing slows down.",
  "wreck": "So all of it lands, and the frame breaks apart across the surface.",
  "end": "With air, about ninety four parts in a hundred reach the ground and three burn. The world here is flat, and the frame itself never melts."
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
    await video.segment('hit', async () => { await press('Hit it'); await to(9); });
    await video.segment('burn', async () => { await press('4×'); await press('Wide'); await to(45); });
    await video.segment('frame', async () => { await press('Ship'); await to(70); });
    await video.segment('fall', async () => { await press('16×'); await press('Above'); await to(230); });
    await video.segment('ground', async () => { await press('4×'); await press('From the ground'); await to(300); });
    await video.segment('moon', async () => { await press('1×'); await press('No air (Moon)'); await press('Ship'); await to(1); await press('Hit it'); await to(6); await press('4×'); await to(40); });
    await video.segment('wreck', async () => { await press('16×'); await press('Wide'); await to(85); await press('4×'); await press('From the ground'); await to(120); });
    await video.segment('end', async () => { await press('1×'); });
  },
});
