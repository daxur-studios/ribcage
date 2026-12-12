// Purpose: a recipe builder for craft-page shorts made of cases (plan 025, phase 25.6): each case opens the craft page
// with its query and `stopat`, opens `details`, and holds on the paused status line while its narration plays. Used by
// engine-leftovers.demo.mjs and stability.demo.mjs.
import { fileURLToPath } from 'node:url';

/** Opens a case and waits until a few steps are drawn, with `details` (the status line) open. */
async function open(page, [, query, stop]) {
  await page.goto(`/web/craft.html?${query}&stopat=${stop}`);
  await page.waitForFunction(() => Number(/ step (\d+) \(/.exec(document.getElementById('status').textContent)?.[1] ?? -1) >= 5, null, { timeout: 120000 });
  await page.evaluate(() => { document.getElementById('details').open = true; });
  // A settle before the segment: the recorder can lag the page by a frame, which showed as a blank first frame.
  await page.waitForTimeout(1000);
}
/** Waits for the page to pause at its stop step. */
function reached(page, stop) {
  return page.waitForFunction((s) => document.getElementById('status').textContent.includes(` step ${s} (`), stop, { timeout: 300000 });
}

/**
 * A recipe: `intro`, one segment per case, `close`. `cases` are [id, query, stop step, caption]; `check(id, status)`
 * may throw to fail the take. `preload` runs the first case to its stop under the intro (a scene slow to load). `defineVideo` comes from the caller, which loads stop-motion-ui.
 */
export function craftCases(defineVideo, { port, audioDir, cases, intro, close, check = () => {}, preload = false }) {
  const ids = ['intro', ...cases.map((c) => c[0]), 'close'];
  const captions = Object.fromEntries([['intro', intro], ...cases.map((c) => [c[0], c[3]]), ['close', close]]);
  return defineVideo({
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1280, height: 720 },
    captureFps: 15,
    browser: { channel: 'chrome' },
    webServer: {
      command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), String(port)],
      url: `http://127.0.0.1:${port}/web/craft.html`,
      reuseExistingServer: true,
    },
    segments: ids.map((id) => ({ id, audio: `${audioDir}${id}.wav`, narration: id, caption: captions[id] })),
    async ready(page) {
      // With `preload`, the first case loads and runs to its stop before the intro, so the intro is not a loading screen.
      if (preload) {
        await open(page, cases[0]);
        await reached(page, cases[0][2]);
      } else {
        // Otherwise the intro shows the first case drawn and paused at step 1, before anything happens.
        await page.goto(`/web/craft.html?${cases[0][1]}&stopat=1`);
        await reached(page, 1);
        await page.evaluate(() => { document.getElementById('details').open = true; });
      }
    },
    async run({ page, video }) {
      await video.segment('intro', async () => { await video.hold(3000); });
      for (const [i, c] of cases.entries()) {
        const [id, , stop] = c;
        if (i > 0 || !preload) await open(page, c);
        await video.segment(id, async () => {
          await reached(page, stop);
          const t = await page.locator('#status').textContent();
          console.log(`${id}: ${t.slice(0, 240)}`);
          check(id, t);
          await video.hold(2500);
        });
      }
      await video.segment('close', async () => { await video.hold(2000); });
    },
  });
}
