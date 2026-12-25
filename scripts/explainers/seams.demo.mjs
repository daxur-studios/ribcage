import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL = 'http://127.0.0.1:5198';
let frame = 0, yaw = -0.17;
let advance = () => {};
export default defineVideo({
  baseURL, viewport: { width: 1280, height: 800 }, captureFps: 24, captureMode: 'stepped',
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5198'],
    url: baseURL + '/web/tanks.html', reuseExistingServer: false,
  },
  segments: ['start', 'split', 'spread', 'sealed', 'release', 'ribs'].map(id => ({
    id, audio: '../../artifacts/videos/seams/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto('/web/tanks.html?stepped=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  stepFrame(page, ms) {
    advance(ms);
    return page.evaluate(([i, a]) => window.tankShot(i, a), [frame, yaw]);
  },
  async run({ page, video }) {
    // Scrub the same fixed-step recording as the slider. Only the view and
    // replay speed change. Hold at each stage of the crack.
    async function move(to, angle, duration) {
      const from = frame, start = yaw;
      let time = 0;
      advance = ms => {
        time = Math.min(duration, time + ms);
        frame = Math.round(from + (to - from) * time / duration);
        yaw = start + (angle - start) * time / duration;
      };
      await video.advanceUntil(() => time >= duration, { maxFrames: 180, timeoutMs: 180000 });
    }
    await video.segment('start', () => move(5, 0.06, 4200));
    await video.segment('split', async () => {
      await move(7, 0.12, 2200);
      await video.hold(1500);
      const leak = () => page.locator('.gap').last().innerText();
      if (await leak() !== 'Leak 36 cm²') throw Error('Missing initial opening');
      await move(8, 0.02, 1900);
      if (await leak() !== 'Leak 79 cm²') throw Error('Missing widening');
    });
    await video.segment('spread', async () => {
      await move(9, -0.08, 1100);
      if (await page.locator('.gap').last().innerText() !== 'Leak 207 cm²') throw Error('Missing propagation');
      await move(15, -0.46, 3400);
    });
    await video.segment('sealed', async () => {
      await move(20, -0.24, 2700);
      if (!(await page.locator('.status').first().innerText()).includes('2.87')) throw Error('Sealed onset');
      await video.hold(950);
      await move(30, 0.23, 2700);
    });
    await video.segment('release', async () => {
      await move(60, 0.52, 2600);
      await move(120, -0.05, 2700);
      const dents = await page.locator('.dent').allInnerTexts();
      if (dents.join() !== 'Dent 220 mm,Dent 0 mm,Dent 173 mm') throw Error('Recovery changed');
    });
    await video.segment('ribs', async () => {
      await video.click(page.locator('#beams'));
      await video.click(page.locator('#focus'));
      await move(120, -1.35, 5600);
    });
  },
});
