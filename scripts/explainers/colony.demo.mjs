import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5198', route = '/web/colony.html?stepped=1';
const lines = {
  whole: 'This space colony is thirty two kilometres long. About eight hundred real joints and nearly five thousand beams hold it together.',
  inside: 'Inside, the land wraps all the way around you.',
  beams: 'These are the live beams. Spinning the colony faster stretches the hull, and the load climbs from blue towards red.',
  crash: 'Now we drop it. It hits at five hundred metres a second. The nose crumples first, and the breakup runs back along the hull.',
  ground: 'Here is the same crash, seen from the ground.',
  burst: 'Spin it far too fast, and it tears itself apart without touching anything.',
  end: 'The bending and tearing is real physics. So is wreckage landing on wreckage, and what comes to rest becomes rubble ground. The loose plates and the dust are only drawn.',
};
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 24,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepColony?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5198'],
    url: base + '/web/colony.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/colony/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const since = s => video.advanceUntil(() => page.evaluate(n => {
      const m = /, (\d+) s ago/.exec(document.getElementById('hint').textContent);
      return m !== null && Number(m[1]) >= n;
    }, s), { maxFrames: 1500, timeoutMs: 600_000 });
    const broken = n => video.advanceUntil(() => page.evaluate(k => parseInt(document.getElementById('broken').textContent.replace(/,/g, '')) >= k, n), { maxFrames: 2000, timeoutMs: 600_000 });
    const spin = v => page.evaluate(g => { const s = document.getElementById('spin'); s.value = String(g); s.dispatchEvent(new Event('input')); }, v);
    await video.segment('whole', async () => {});
    await video.segment('inside', async () => { await press('Inside'); });
    await video.segment('beams', async () => { await press('Whole'); await press('Show beams'); await spin(3); });
    await video.segment('crash', async () => { await press('Show beams'); await spin(1); await press('Drop it'); await since(24); });
    await video.segment('ground', async () => { await press('Start again'); await press('From the ground'); await press('Drop it'); await since(26); });
    await video.segment('burst', async () => { await press('Start again'); await press('Whole'); await press('4×'); await spin(8); await broken(900); });
    await video.segment('end', async () => { await press('1×'); });
  },
});
