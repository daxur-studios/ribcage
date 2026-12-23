import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5201', route = '/web/megadome.html?stepped=1';
const lines = {
  standing: 'This dome is one point two kilometres across, with a small city under it. It uses the same crash code as the tower and the bridge.',
  overload: 'First, ash piles up on the crown. The colours show how hard each beam is working. It carries over a hundred thousand tonnes, then the roof gives way.',
  drop: 'Next, a thirty thousand tonne block falls on it, seen from inside. It punches through the roof and comes down among the buildings.',
  blast: 'Then a charge in the city, using the same blast system as the explosions. It is enormous, twenty thousand tonnes of T N T. The buildings break and the crown falls in.',
  wall: 'Last, a charge at the foot on one side. The roof sags toward the damage.',
  end: 'No break is scripted. The glass, walls, ash, fire and dust are only drawn. The weights and steel strengths are my assumptions.',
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
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5201'],
    url: base + '/web/megadome.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/megadome/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) { await open(page); },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const since = s => video.advanceUntil(() => page.evaluate(n => {
      const m = /(\d+) s ago/.exec(document.getElementById('hint').textContent);
      return m !== null && Number(m[1]) >= n;
    }, s), { maxFrames: 1500, timeoutMs: 600_000 });
    await video.segment('standing', async () => {});
    await video.segment('overload', async () => { await press('Pile on ash'); await press('Show load'); await since(14); await press('2×'); await since(45); });
    await open(page);
    await video.segment('drop', async () => { await press('Inside'); await press('Drop 30,000 t'); await since(9); await press('Whole'); await since(18); });
    await open(page);
    await video.segment('blast', async () => { await press('Blast inside'); await since(8); await press('2×'); await since(28); });
    await open(page);
    await video.segment('wall', async () => { await press('Blast the wall'); await since(8); await press('2×'); await since(26); });
    await video.segment('end', async () => {});
  },
});
