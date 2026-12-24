// Pieces kept whole until something could hurt them (Plan 038, phase 38.10): the Rubble field twice with the
// same blast. Left, as usual (`?whole=0`); right, the page's default. Stepped, and slowed while the blast passes. The step times
// are hidden: two worlds share the machine here.
import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5199';
const lines = {
  field: "The same field twice, about to get the same blast. On the left, how it works today. On the right, each crate and rock stays in one piece until something could hurt it.",
  blast: "This is slowed down four times. Orange means awake. Nothing here is hit hard enough to break, so on the right the engine skips working out how each piece bends.",
  settle: "They move a little differently, but they land and go back to sleep in much the same way. In the busiest half second, this blast costs a bit over a quarter less.",
  breaks: "A piece that is hit hard still breaks. In two hundred test collisions, just as many crates bent, by just as many beams, with this on or off.",
  use: "It is off unless a game asks for it. It works on small loose things like crates, rocks and wreckage. Vehicles are not affected.",
};
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 800 },
  captureFps: 30,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(async t => {
    if (!window.both) return;
    for (const f of window.both) await f.contentWindow.stepRubble(t / window.slower);
  }, ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5199'],
    url: base + '/web/rubble.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/rubble-whole/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(base + '/web/home.html');
    await page.evaluate(() => {
      document.head.innerHTML = `<style>
        body{margin:0;display:grid;grid-template-columns:1fr 1fr;gap:4px;height:100vh;background:#0a1626;overflow:hidden}
        div{position:relative}iframe{width:100%;height:100%;border:0;display:block}
        b{position:absolute;left:14px;top:14px;background:#0a1626d9;color:#f5f8ff;border-radius:10px;padding:10px 16px;font:700 22px system-ui}</style>`;
      document.body.innerHTML = '<div><iframe src="/web/rubble.html?stepped=1&pool=2&whole=0"></iframe><b>Today</b></div><div><iframe src="/web/rubble.html?stepped=1&pool=2"></iframe><b>Whole until hurt</b></div>';
      window.slower = 1;
    });
    await page.waitForFunction(() => [...document.querySelectorAll('iframe')].every(f => f.contentDocument?.documentElement.dataset.ready === '1'), null, { timeout: 240_000 });
    await page.evaluate(() => {
      const frames = [...document.querySelectorAll('iframe')];
      for (const f of frames) {
        const d = f.contentDocument, s = d.createElement('style');
        s.textContent = '.title,footer,#graph,#key,.stats div:nth-child(n+4){display:none!important}header{justify-content:flex-end!important}.stats{font-size:17px!important;width:190px!important}';
        d.head.append(s);
        d.getElementById('follow').click();
        // Closer than the page's own overview: the middle of the field, where the blast is.
        for (let k = 0; k < 14; k++) d.getElementById('view').dispatchEvent(new f.contentWindow.WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }));
      }
      window.both = frames;
    });
  },
  async run({ page, video }) {
    const steps = () => page.evaluate(() => window.both[0].contentWindow.rubble.stats().steps);
    const until = to => video.advanceUntil(() => page.evaluate(n => window.both[0].contentWindow.rubble.stats().steps >= n, to), { maxFrames: 900, timeoutMs: 600_000 });
    const slow = by => page.evaluate(n => { window.slower = n; }, by);
    await video.segment('field', async () => {});
    await video.segment('blast', async () => {
      await slow(4);
      await page.evaluate(() => { for (const f of window.both) f.contentDocument.getElementById('blast').click(); });
      await until(await steps() + 70);
    });
    await video.segment('settle', async () => { await slow(2); await until(await steps() + 100); });
    await video.segment('breaks', async () => { await slow(1); });
    await video.segment('use', async () => {});
  },
});
