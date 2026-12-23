import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5202', route = '/web/arcology.html?stepped=1';
const lines = {
  standing: 'This is an arcology, a city in one building, six hundred and forty metres high. It uses the same crash code as the tower, the bridge and the dome.',
  storey: 'First, demolition charges cut every column of one low storey. Everything above drops onto what is below, and it pancakes.',
  drop: 'Next, a hundred and fifty thousand tonne block lands on the top. It drives down through the upper storeys, but the base holds.',
  blast: 'Then a charge inside the lowest storey. It is enormous, fifteen thousand tonnes of T N T.',
  corner: 'Last, a smaller charge at one corner, ten thousand tonnes.',
  end: 'Only the storey cut is ordered. The walls, floor slabs, fire and dust are only drawn. The weights and steel strengths are my assumptions.',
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
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5202'],
    url: base + '/web/arcology.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/arcology/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) { await open(page); },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const since = s => video.advanceUntil(() => page.evaluate(n => {
      const m = /(\d+) s ago/.exec(document.getElementById('hint').textContent);
      return m !== null && Number(m[1]) >= n;
    }, s), { maxFrames: 1500, timeoutMs: 600_000 });
    await video.segment('standing', async () => {});
    await video.segment('storey', async () => { await press('Low'); await press('Cut a storey'); await since(8); await press('2×'); await since(24); });
    await open(page);
    await video.segment('drop', async () => { await press('Drop 150,000 t'); await since(12); await press('2×'); await since(28); });
    await open(page);
    await video.segment('blast', async () => { await press('Blast inside'); await since(10); await press('2×'); await since(26); });
    await open(page);
    await video.segment('corner', async () => { await press('Blast a corner'); await since(10); await press('2×'); await since(30); });
    await video.segment('end', async () => {});
  },
});
