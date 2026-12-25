import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5198', route = '/web/spill.html?stepped=1';
const lines = {
  inside: 'This is the thirty two kilometre colony again. Now it carries six cubic kilometres of water, held against the walls by its spin, plus soil and air.',
  spin: 'First, in orbit. We spin it up until it breaks. The water makes the hull heavier, so it is pulling the colony apart too.',
  torn: 'Every broken beam opens a hole. The water pours out, and keeps the speed the hull gave it.',
  cloud: 'Nothing is there to catch it. It drifts apart in straight lines, and slowly starts to freeze.',
  fall: 'Now the same colony, falling on the Moon at four hundred metres a second.',
  crash: 'The hull crumples from the bottom up. The wreck becomes rubble, the soil lands on top and raises the ground, and the water runs off downhill.',
  lake: 'A minute later, nearly all the water and soil belong to the Moon. This is the new lake, lying against the wreckage.',
  end: 'The totals add up: whatever leaves the hull is in flight, on the ground, or boiled away. The mist and the size of the drops are only drawn. There is no impact crater yet, and the lake does not freeze.',
};
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepSpill?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5198'],
    url: base + '/web/spill.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/spill/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const until = (id, n) => video.advanceUntil(() => page.evaluate(([i, k]) => parseInt(document.getElementById(i).textContent.replace(/,/g, '')) >= k, [id, n]), { maxFrames: 1500, timeoutMs: 600_000 });
    const since = s => video.advanceUntil(() => page.evaluate(n => {
      const m = /, (\d+) s ago/.exec(document.getElementById('hint').textContent);
      return m !== null && Number(m[1]) >= n;
    }, s), { maxFrames: 1500, timeoutMs: 600_000 });
    // How a break-up goes depends on the moment the button is pressed, so wait for simulated time, not for a result.
    const pass = async s => {
      const time = () => page.evaluate(() => Number(document.querySelector('canvas').dataset.time)), end = await time() + s;
      await video.advanceUntil(async () => await time() >= end, { maxFrames: 1500, timeoutMs: 600_000 });
    };
    await video.segment('inside', async () => { await press('Inside'); });
    await video.segment('spin', async () => { await press('Whole'); await press('4×'); await press('Spin it apart'); await until('broken', 40); });
    await video.segment('torn', async () => { await press('Close'); await pass(32); });
    await video.segment('cloud', async () => { await press('Whole'); await press('16×'); await pass(170); });
    await video.segment('fall', async () => { await press('1×'); await press('Over the Moon'); await press('Drop it'); await since(1); });
    await video.segment('crash', async () => { await press('From the ground'); await since(14); await press('4×'); await since(35); });
    await video.segment('lake', async () => { await press('16×'); await press('Above'); await since(110); });
    await video.segment('end', async () => { await press('1×'); });
  },
});
