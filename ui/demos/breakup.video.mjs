// Purpose: the narrated demo of the aircraft break-up example. It uses the real app at DEMO_URL, with live physics.
// Make the speech first, one file per line of breakup.lines.mjs, in artifacts/videos/breakup/audio.
import { lines } from './breakup.lines.mjs';

const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');

export default defineVideo({
  baseURL: process.env.DEMO_URL ?? 'http://127.0.0.1:4200',
  viewport: { width: 1280, height: 800 },
  // Draw on the graphics card. Headless Chromium otherwise draws 3D in software, too slowly for live physics.
  browser: { args: ['--enable-gpu', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])] },
  // One page frame per picture, so a busy machine cannot make the flight jerky. Waits inside a segment go through `video.advanceUntil`.
  captureMode: 'stepped',
  stepPageFrames: true,
  segments: Object.entries(lines).map(([id, narration]) => ({ id, narration, caption: '', audio: `../artifacts/videos/breakup/audio/${id}.wav` })),
  async ready(page) {
    await page.goto('/breakup');
    await page.locator('rc-stage[data-ready=true]').waitFor();
  },
  async run({ page, video }) {
    const button = (name) => page.getByRole('button', { name, exact: true });
    const until = (locator) => video.advanceUntil(() => locator.isVisible(), { timeoutMs: 180_000 });
    const status = (text) => until(page.locator('rc-stage .now', { hasText: text }));
    const pick = async (name) => {
      await video.click(page.locator('rc-choice label', { hasText: name }));
      await until(page.locator('rc-stage[data-ready=true]'));
    };
    const broken = async () => Number.parseInt(await page.locator('dd.broken').innerText(), 10);
    const expectBroken = async (yes) => {
      if ((await broken()) > 0 !== yes) throw new Error(`Expected ${yes ? 'some' : 'no'} broken beams, found ${await broken()}`);
    };

    await video.segment('open', () => video.hold(800));
    await video.segment('pull', async () => {
      await video.click(button('Pull up'));
      await status('Pulling');
    });
    await video.segment('snap', async () => {
      await status('Breaking up');
      await video.hold(3500);
      await expectBroken(true);
    });
    await video.segment('slow', async () => {
      const speed = page.getByRole('slider', { name: 'Speed' });
      await speed.focus();
      while (Number(await speed.getAttribute('aria-valuenow')) > 100) {
        await speed.press('ArrowLeft');
        await video.hold(80);
      }
      await status('Flying level');
      await video.click(button('Pull up'));
    });
    await video.segment('stall', async () => {
      await status('Stalled');
      await video.hold(1500);
      await expectBroken(false);
    });
    await video.segment('wing', async () => {
      await pick('Lose a wing');
      await video.click(button('Cut the wing'));
      await status('Down');
      await video.hold(1500);
    });
    await video.segment('tail', async () => {
      await pick('Lose the tail');
      await video.click(button('Cut the tail'));
      await status('Down');
      await video.hold(1500);
    });
    await video.segment('dive', async () => {
      await pick('Dive');
      await status('Down');
      await video.hold(3500);
      await expectBroken(true);
    });
  },
});
