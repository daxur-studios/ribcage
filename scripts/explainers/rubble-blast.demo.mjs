// The loose pieces' rest rules (Plan 038, phase 38.6): the Rubble field twice, side by side, with the
// same blast. Left, the rules craft rest by (`?rest=usual`); right, the scene's own. Stepped, and
// slowed while the blast passes. The step times are hidden: two worlds share the machine here.
import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5199';
const lines = {
  field: 'The same field twice, about to get the same blast. Old rules on the left, new rules on the right. Orange means awake, and costing time.',
  blast: 'This is slowed down four times. On the left, the blast wakes hundreds of rocks, even ones it only nudges by a few millimetres. On the right, those stay asleep.',
  settle: 'Rocks that stop moving now go back to sleep after a quarter of a second, instead of a full second.',
  result: 'In our browser timing scene, the four seconds after a blast dropped from about twenty milliseconds a step to twelve. The worst step got shorter too, but it is still longer than one frame.',
  games: 'Each game can turn this on and choose its own limits. Ships and buildings keep the old rules.',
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
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/rubble-blast/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(base + '/web/home.html');
    await page.evaluate(() => {
      document.head.innerHTML = `<style>
        body{margin:0;display:grid;grid-template-columns:1fr 1fr;gap:4px;height:100vh;background:#0a1626;overflow:hidden}
        div{position:relative}iframe{width:100%;height:100%;border:0;display:block}
        b{position:absolute;left:14px;top:14px;background:#0a1626d9;color:#f5f8ff;border-radius:10px;padding:10px 16px;font:700 22px system-ui}</style>`;
      document.body.innerHTML = '<div><iframe src="/web/rubble.html?stepped=1&pool=2&rest=usual"></iframe><b>Old rules</b></div><div><iframe src="/web/rubble.html?stepped=1&pool=2"></iframe><b>New rules</b></div>';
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
      await until(await steps() + 60);
    });
    await video.segment('settle', async () => { await slow(2); await until(await steps() + 100); });
    await video.segment('result', async () => { await slow(1); });
    await video.segment('games', async () => {});
  },
});
