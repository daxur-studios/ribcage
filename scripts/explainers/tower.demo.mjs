import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5199', route = '/web/tower.html?stepped=1';
const lines = {
  standing: 'This skyscraper is one point six kilometres tall. About two hundred and fifty real joints hold it up. It breaks and settles with the same code as the space colony.',
  side: 'I cut the columns on three sides of the bottom storey. Nothing else is scripted. It leans, buckles, and comes down.',
  settle: 'What falls and stops becomes rubble ground, as before. What is still standing stays live.',
  base: 'Start again, and cut the whole base instead. It drops into itself and falls a different way.',
  end: 'The glass, loose panes and dust are only drawn. The beams and the rubble heights are real.',
};
const open = async page => {
  await page.goto(base + route);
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
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5199'],
    url: base + '/web/tower.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/tower/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) { await open(page); },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const since = s => video.advanceUntil(() => page.evaluate(n => {
      const m = /Cut (\d+) s ago/.exec(document.getElementById('hint').textContent);
      return m !== null && Number(m[1]) >= n;
    }, s), { maxFrames: 1500, timeoutMs: 600_000 });
    await video.segment('standing', async () => {});
    await video.segment('side', async () => { await press('Cut one side'); await since(8); await press('2×'); await since(30); });
    await video.segment('settle', async () => { await press('From the street'); await since(50); });
    await open(page);
    await video.segment('base', async () => { await press('Cut the base'); await press('2×'); await since(32); });
    await video.segment('end', async () => { await press('From the street'); });
  },
});
