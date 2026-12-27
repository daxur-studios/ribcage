import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5216';
const lines = {
  afloat: "This is a ship with the Titanic's main proportions. Nothing holds it up but the water pushing on its sixteen compartments. New this time: water inside the hull finds its own level, runs to the low end, and spills from room to room.",
  hit: "At twenty two knots, it scrapes along an iceberg. The plates near the bow give way at a few seams, and the sea leaks in through those cracks.",
  sink: "Four rooms are holed. As the bow settles, water pours over the bulkheads into the next room, and then the next.",
  brink: "Two minutes after the hit, the bow is under and the stern has lifted. The hull is now holding up its own weight, and it bends.",
  part: "And it breaks in the middle, by itself. The stern falls back almost level, while the bow hangs below it.",
  below: "From under the water, you can see the bow hanging from the last strands of the keel.",
  last: "Then the stern fills too, tips up on end, and follows the bow down.",
  strong: "Same course, same speed, but with a hull equally strong all over. It shrugs the ice off, and stays dry.",
  end: "Nobody scripted where or when it breaks. But I did make the middle of the ship weaker, and I set how much, so that it parts about where the Titanic did. The cracks are also wider than the real ones, so it sinks in about three minutes instead of over two and a half hours. The strength of the steel and ice is my assumption.",
};
const open = async page => {
  await page.goto(`${base}/web/liner.html?stepped=1`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
};
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepColony?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5216'],
    url: base + '/web/liner.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/liner/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) { await open(page); },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const seconds = s => { let i = 0; const n = Math.round(s * 24); return video.advanceUntil(() => ++i >= n, { maxFrames: n + 10, timeoutMs: 600_000 }); };
    // Steps the ship on without recording, to `to` seconds after the button was pressed: a jump cut.
    const skip = to => page.evaluate(async end => {
      while (window.colonyTime() < end) { window.stepColony(100); await new Promise(r => setTimeout(r)); }
    }, to);
    await video.segment('afloat', async () => { await seconds(4); });
    await video.segment('hit', async () => { await press('Hit the iceberg'); await press('Bow'); await seconds(10); });
    await video.segment('sink', async () => { await press('Whole'); await skip(60); await seconds(6); });
    await skip(124);
    await video.segment('brink', async () => { await seconds(6); });
    await skip(134);
    await video.segment('part', async () => { await seconds(12); });
    await video.segment('below', async () => { await press('Under water'); await seconds(6); });
    await skip(172);
    await video.segment('last', async () => { await press('Whole'); await seconds(15); });
    await open(page);
    await video.segment('strong', async () => { await press('Hit it, stronger hull'); await seconds(14); });
    await video.segment('end', async () => { await seconds(3); });
  },
});
