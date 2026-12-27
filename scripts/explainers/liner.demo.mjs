import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5216';
const lines = {
  afloat: "This is a ship with the Titanic's main proportions. It is two hundred and sixty nine metres long, and weighs fifty four thousand tonnes. Nothing holds it up but the water pushing on its sixteen compartments.",
  hit: "Now it steams into an iceberg at twenty two knots. The iceberg is made of breakable beams too, and floats by its own weight. The riveted plates along the bow tear open.",
  sink: "Each torn compartment fills, and the bow goes down.",
  below: "From under the water, you can see the stern lift out as the flooded end drags it down. Nothing here is scripted.",
  strong: "Same course, same speed, but with plating as strong as the frame. Only two compartments flood, and it stays afloat.",
  ram: "Last, the riveted ship goes straight into the ice. This time the bow crumples, and more of the hull opens.",
  back: "And as it sinks, its back breaks.",
  end: "The real ship took over two and a half hours to sink. Here the holes are far bigger, so it takes about a minute. Water does not yet spill from one compartment into the next. The strength of the steel and the ice is my assumption, and the funnels, smoke and spray are only drawn.",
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
    await video.segment('afloat', async () => { await seconds(4); });
    await video.segment('hit', async () => { await press('Hit the iceberg'); await press('Bow'); await seconds(9); });
    await video.segment('sink', async () => { await press('Whole'); await seconds(5); });
    await video.segment('below', async () => { await press('Under water'); await seconds(13); });
    await open(page);
    await video.segment('strong', async () => { await press('Hit it, stronger hull'); await seconds(17); });
    await open(page);
    await video.segment('ram', async () => { await press('Ram it head-on'); await seconds(11); });
    await video.segment('back', async () => { await press('Under water'); await seconds(9); });
    await video.segment('end', async () => { await press('Whole'); await seconds(3); });
  },
});
