import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5200', route = '/web/megabridge.html?stepped=1';
const lines = {
  standing: 'This suspension bridge has a two kilometre main span, and uses the same crash code as the tower. Standing, its hardest working beam is at about a third of its yield strength.',
  overload: 'First, weight is piled on the middle. The colours show how hard each beam is working. It carries well over a hundred thousand tonnes before something gives way.',
  drop: 'Next, a forty thousand tonne block lands on the middle of the span. The deck under it comes down, and the cables hold.',
  blast: 'Then a charge on the deck, using the same blast system as the explosions. It is enormous, sixty thousand tonnes of T N T. The hangers snap and the road falls.',
  pier: 'Last, a charge at the foot of one tower. The tower survives, but the deck around it does not.',
  end: 'No break is scripted. The road slabs, containers, fire and dust are only drawn. The weights and steel strengths are my assumptions.',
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
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5200'],
    url: base + '/web/megabridge.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/megabridge/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) { await open(page); },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const since = s => video.advanceUntil(() => page.evaluate(n => {
      const m = /(\d+) s ago/.exec(document.getElementById('hint').textContent);
      return m !== null && Number(m[1]) >= n;
    }, s), { maxFrames: 1500, timeoutMs: 600_000 });
    await video.segment('standing', async () => {});
    await video.segment('overload', async () => { await press('Pile on weight'); await press('Show load'); await since(12); await press('2×'); await since(55); });
    await open(page);
    await video.segment('drop', async () => { await press('Mid-span'); await press('Drop 40,000 t'); await since(22); });
    await open(page);
    await video.segment('blast', async () => { await press('Blast mid-span'); await since(10); await press('2×'); await since(22); });
    await open(page);
    await video.segment('pier', async () => { await press('Blast a tower'); await since(8); await press('2×'); await since(30); });
    await video.segment('end', async () => {});
  },
});
