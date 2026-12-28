// Purpose: the narrated tour of the example app. It uses the real app at DEMO_URL, with live physics.
// Make the speech first, one file per line of examples.lines.mjs, in artifacts/videos/examples/audio.
import { lines } from './examples.lines.mjs';

const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');

export default defineVideo({
  baseURL: process.env.DEMO_URL ?? 'http://127.0.0.1:4200',
  viewport: { width: 1280, height: 800 },
  // The words are spoken only: a caption would cover the controls that move along the bottom.
  // Draw on the graphics card. Headless Chromium otherwise draws 3D in software, too slowly for live physics.
  browser: { args: ['--enable-gpu', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])] },
  // The waits below let the physics run on, so the recording keeps real time.
  captureMode: 'realtime',
  segments: Object.entries(lines).map(([id, narration]) => ({ id, narration, caption: '', audio: `../artifacts/videos/examples/audio/${id}.wav` })),
  async ready(page) {
    await page.goto('/');
    await page.getByRole('heading', { name: 'Blast' }).waitFor();
  },
  async run({ page, video }) {
    const button = (name) => page.getByRole('button', { name, exact: true });
    const ready = () => page.locator('rc-stage[data-ready=true]').waitFor();
    const broken = async () => Number.parseInt(await page.locator('dd.broken').innerText(), 10);
    const expectBroken = async (yes) => {
      if ((await broken()) > 0 !== yes) throw new Error(`Expected ${yes ? 'some' : 'no'} broken beams, found ${await broken()}`);
    };
    const slide = async (name, to) => {
      const slider = page.getByRole('slider', { name });
      await slider.focus();
      while (Number(await slider.getAttribute('aria-valuenow')) < to) {
        await slider.press('ArrowRight');
        await video.hold(60);
      }
    };

    await video.segment('home', () => video.hold(1200));
    await video.segment('light', async () => {
      await video.click(button('Use light mode'));
      await video.hold(1200);
    });
    await video.segment('drop', async () => {
      await video.click(button('Use dark mode'));
      await video.click(page.locator('main a[href="/drop"]'));
      await ready();
    });
    await video.segment('fall', async () => {
      await video.click(button('Drop it'));
      await video.hold(3600);
      await expectBroken(true);
    });
    await video.segment('close', async () => {
      await video.click(button('Settings'));
      await page.locator('rc-stage ui--slider').waitFor();
      await video.hold(1200);
    });
    await video.segment('menu', async () => {
      await video.click(button('Menu'));
      await page.locator('header .steps').waitFor();
      await video.hold(1200);
    });
    await video.segment('bridge', async () => {
      await video.click(page.getByRole('link', { name: 'Next: Bridge load' }));
      await page.getByRole('slider', { name: 'Load' }).waitFor();
      await ready();
    });
    await video.segment('load', async () => {
      await slide('Load', 30);
      await video.hold(900);
      await expectBroken(false);
    });
    await video.segment('collapse', async () => {
      await slide('Load', 120);
      await video.hold(3200);
      await expectBroken(true);
    });
    await video.segment('back', async () => {
      await video.click(button('Settings'));
      await page.locator('.settings [portalWidgetSlot="main.panel"] ui--slider').waitFor();
      await video.click(button('Menu'));
      await video.hold(900);
    });
    await video.segment('blast', async () => {
      await video.click(button('Impacts'));
      await video.click(page.getByRole('link', { name: 'Blast', exact: true }));
      await page.getByRole('slider', { name: 'Charge' }).waitFor();
      await ready();
      await video.click(button('Set it off'));
      await video.hold(4200);
      await expectBroken(true);
    });
  },
});
