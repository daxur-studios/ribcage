import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5203';
// Same text as shorts/sky-base.mjs, which is not part of a take's snapshot.
const segments = [
  ['drift', 'This base floats in thick air. Drifting is free, but the wind decides where it goes.'],
  ['zone', 'In zone mode it floats freely inside the circle. When the wind turns, it comes back by itself, so the propellers barely run.'],
  ['hold', 'Holding one point means fighting the wind all the time. Watch the power. Twice the wind costs about eight times as much.'],
  ['drop', 'Or drop an anchor. The heavy chain settles on the ground, and the rope above it bends in the wind.'],
  ['storm', 'In stronger wind the chain lifts, and the gusts still arrive softly. Push harder, and the anchor starts to drag.'],
  ['free', 'Let the line go, and it falls and stays where it lands.'],
];
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate((t) => window.stepSky?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5203'],
    url: base + '/web/sky-base.html',
    reuseExistingServer: false,
  },
  segments: segments.map(([id, text]) => ({ id, audio: `../../artifacts/videos/sky-base/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto('/web/sky-base.html?stepped=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const mode = (id) => video.click(page.locator(`#modes button[data-mode="${id}"]`));
    const wind = (v) => page.evaluate((n) => { const s = document.getElementById('speed'); s.value = String(n); s.dispatchEvent(new Event('input')); }, v);
    // Set from the page, because the caption covers these buttons.
    const tap = (id) => page.evaluate((n) => document.getElementById(n).click(), id);
    const wait = async (seconds) => {
      let frames = 0;
      await video.advanceUntil(() => ++frames > seconds * 24, { maxFrames: seconds * 24 + 48, timeoutMs: 600_000 });
    };
    await video.segment('drift', async () => { await wind(12); await wait(5); });
    await video.segment('zone', async () => { await mode('zone'); await tap('fast'); await wait(16); });
    await video.segment('hold', async () => { await tap('fast'); await tap('marker'); await mode('hold'); await wait(4); await wind(20); await wait(4); });
    await video.segment('drop', async () => { await wind(8); await mode('anchor'); await wait(9); });
    await video.segment('storm', async () => { await wind(15); await wait(6); await wind(24); await wait(8); });
    await video.segment('free', async () => { await mode('drift'); await wait(6); });
  },
});
