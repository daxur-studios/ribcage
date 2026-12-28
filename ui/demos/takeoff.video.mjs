// Purpose: the narrated demo of the take off and land example. It uses the real app at DEMO_URL, with live physics.
// Make the speech first, one file per line of takeoff.lines.mjs, in artifacts/videos/takeoff/audio.
import { lines } from './takeoff.lines.mjs';

const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');

export default defineVideo({
  baseURL: process.env.DEMO_URL ?? 'http://127.0.0.1:4200',
  viewport: { width: 1280, height: 800 },
  // Draw on the graphics card. Headless Chromium otherwise draws 3D in software, too slowly for live physics.
  browser: { args: ['--enable-gpu', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])] },
  // The waits below let the physics run on, so the recording keeps real time.
  captureMode: 'realtime',
  segments: Object.entries(lines).map(([id, narration]) => ({ id, narration, caption: '', audio: `../artifacts/videos/takeoff/audio/${id}.wav` })),
  async ready(page) {
    await page.goto('/');
    await page.getByRole('heading', { name: 'Take off and land' }).waitFor();
  },
  async run({ page, video }) {
    const flight = (name) => page.locator('rc-choice label', { hasText: name });
    const ready = () => page.locator('rc-stage[data-ready=true]').waitFor();
    const status = (text) => page.locator('rc-stage .now', { hasText: text }).waitFor({ timeout: 45_000 });
    const broken = async () => Number.parseInt(await page.locator('dd.broken').innerText(), 10);
    const expectBroken = async (yes) => {
      if ((await broken()) > 0 !== yes) throw new Error(`Expected ${yes ? 'some' : 'no'} broken beams, found ${await broken()}`);
    };

    await video.segment('home', () => video.hold(1200));
    await video.segment('open', async () => {
      await video.click(page.locator('main a[href="/takeoff"]'));
      await ready();
    });
    await video.segment('takeoff', async () => {
      await status('Climbing');
      await video.hold(2500);
      await expectBroken(false);
    });
    await video.segment('hard', async () => {
      await video.click(flight('Hard landing'));
      await status('Coming in to land');
    });
    await video.segment('hit', async () => {
      await status('Braking');
      await video.hold(2500);
      await expectBroken(true);
    });
    await video.segment('belly', async () => {
      await video.click(flight('Wheels up'));
      await status('Coming in to land');
      await status('Braking');
      await video.hold(2500);
      await expectBroken(false);
    });
    await video.segment('fly', async () => {
      await video.click(flight('Fly it'));
      await status('On the runway');
      await video.click(page.getByRole('button', { name: 'Full power' }));
      await status('Climbing');
      await video.hold(3000);
    });
    await video.segment('turn', async () => {
      await page.keyboard.down('d');
      await video.hold(6000);
      await page.keyboard.up('d');
      await expectBroken(false);
    });
  },
});
