// Automatic slow motion (Plan 038, phase 38.7): the Rubble field twice, side by side. Left, late steps
// make the picture stutter (`?slowmo=off`); right, it eases into slow motion. Two worlds and a recorder
// cannot run live on one machine, so each side is told the step times measured on the page alone (ms).
import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5199';
const crash = [5, 13.4, 6.6, 6, 7.2, 7.2, 5.6, 6.1, 7, 27.3, 19.5, 15.7, 15, 28.4, 26.7, 20, 25.9, 20.7, 22.1, 17.8, 30, 29.7, 19.8, 14.1, 9.9, 9, 10.3, 11.5, 12.5, 11.9, 11.3, 11.4, 11.3, 10.2, 10.5, 7.9, 9.1, 12.7, 9.2, 9.6, 7.2, 9.8, 8.6, 10, 9.9, 7.9, 8.6, 9.5, 7.3, 12.9, 9.9, 8.1, 8.1, 8.6, 9.9, 5.7, 8.9, 9.1, 5.5, 7.9, 9.2, 8.6, 14.8, 13.6, 10, 10.2, 8.5, 7.7, 9.5, 7.5, 7.3, 11.4, 7.7, 7.9, 9.4, 7.6, 8.7, 7.6, 8.7, 9.1, 9.7, 8.4, 11.4, 12.6, 12.1, 10.8, 10.8, 9.6, 11.6, 17, 9, 10.6, 11.2, 11.9, 12.5, 12.1, 10.6, 10.7, 9.8, 9.3, 11.5, 19.9, 10.9, 17.8, 9.1, 7.4, 10.4, 8.6, 8.1, 7.3, 14.7, 11, 9.8, 10.8, 10.3, 11.2, 12.1, 15, 11.5, 14.3, 13.8, 11, 10.7, 10.5, 9.8, 18.5, 11.2, 12.9, 14.5, 16.5, 13, 10.9, 23.5, 10.9, 12.4, 10.9, 13.2, 13, 14, 11, 11.9, 12.1, 18.3, 12.5, 18.7, 17.8, 14.8, 14.7, 16.4, 15.1, 17.8, 19, 18.4, 17.3, 17.8, 20.7, 18.4, 20.2, 19, 21.1, 17.3, 18.5, 15.7, 16.8, 14.7, 20.3, 19.9, 22, 20.3, 16.6, 15.5, 14.5, 14, 14.9, 15.5, 16.4, 14.2, 16.4, 16.6, 17.3, 14.3, 13.7, 14.6, 15.9, 14.9, 15.8, 17, 12.2, 12.6, 16.3, 12.3, 15, 14.2, 11.5, 12.2, 11.5, 12.7, 14.2, 15.8, 17.4];
const blast = [3.7, 37.7, 25.9, 24.7, 32.6, 21.1, 38.5, 34.1, 28.9, 24.6, 25.3, 40.4, 20.7, 38.4, 27.9, 29.4, 30.6, 36.1, 32.1, 25.8, 28.1, 29, 21.5, 25, 32.5, 22.3, 42, 19, 21.7, 23.1, 16.6, 28, 24.8, 19.9, 17.5, 15.1, 18.4, 17.1, 22.2, 15.4, 13.5, 7.7, 11, 15.7, 15.8, 12.9, 9.1, 15.8, 8.8, 6.1, 14.4, 7.8, 5.7, 6, 5.1, 15.2, 6.5, 9.3, 5.6, 5, 4.8, 4.7, 4.3, 6.4, 8.9, 5, 3.7, 3.5, 3.8, 3.3, 3.5, 3.8, 3.5, 4.6, 3.5, 4, 3.7, 4, 3.7, 3.4, 3.5, 3.6, 5, 3.9, 3.6, 3.5, 3.4, 3.5, 3.7, 3.7, 4.1, 4, 4, 3.4, 4.1, 3.7, 3.5, 3.5, 4.3, 4.2, 5.3, 3.9, 3.4, 3.7, 3.6, 3.5, 3.5, 3.4, 3.6, 3.8, 3.3, 3.8, 3.4, 4.9, 3.4, 3.5, 3.4, 3.5, 3.5, 3.6, 3.4, 3.5, 3.5, 3.6, 3.6, 4, 3.5, 3.5, 3.6, 3.7];
const lines = {
  intro: 'When a crash costs more than the computer can keep up with, today the picture stutters. On the right, automatic slow motion.',
  crash: 'Two rovers, head on. The left freezes and jumps. The right eases down to about half speed, stays smooth, then comes back.',
  blast: 'And a blast. The slow motion lasts under two seconds.',
  same: 'Both sides run exactly the same steps, so the wreckage ends up the same. Only the pace you see is different.',
};
export default defineVideo({
  baseURL: base,
  viewport: { width: 1280, height: 720 },
  // Every frame of a 60 Hz screen: at 30 most of the stutter would fall between frames.
  captureFps: 60,
  captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(async t => { if (window.both) for (const f of window.both) await f.contentWindow.liveRubble(t); }, ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5199'],
    url: base + '/web/rubble.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/rubble-slowmo/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) {
    await page.goto(base + '/web/home.html');
    await page.evaluate(() => {
      document.head.innerHTML = `<style>
        body{margin:0;display:grid;grid-template-columns:1fr 1fr;gap:4px;height:100vh;background:#0a1626;overflow:hidden}
        div{position:relative}iframe{width:100%;height:100%;border:0;display:block}
        b{position:absolute;left:14px;top:14px;background:#0a1626d9;color:#f5f8ff;border-radius:10px;padding:10px 16px;font:700 22px system-ui}</style>`;
      document.body.innerHTML = '<div><iframe src="/web/rubble.html?stepped=1&pool=2&slowmo=off"></iframe><b>Today</b></div><div><iframe src="/web/rubble.html?stepped=1&pool=2"></iframe><b>Auto slow-mo</b></div>';
    });
    await page.waitForFunction(() => [...document.querySelectorAll('iframe')].every(f => f.contentDocument?.documentElement.dataset.ready === '1'), null, { timeout: 240_000 });
    await page.evaluate(() => {
      const frames = [...document.querySelectorAll('iframe')];
      for (const f of frames) {
        const d = f.contentDocument, s = d.createElement('style');
        s.textContent = '.title,footer,#graph,#key,.stats div{display:none!important}.stats div:has(#speed){display:flex!important}header{justify-content:flex-end!important}.stats{font-size:19px!important;width:200px!important}';
        d.head.append(s);
      }
      window.both = frames;
    });
  },
  async run({ page, video }) {
    const go = (id, ms) => page.evaluate(([id, ms]) => {
      for (const f of window.both) { f.contentWindow.replayRubble(ms); f.contentDocument.getElementById(id).click(); }
    }, [id, ms]);
    const until = to => video.advanceUntil(() => page.evaluate(n => window.both[1].contentWindow.rubble.stats().steps >= n, to), { maxFrames: 900, timeoutMs: 600_000 });
    const steps = () => page.evaluate(() => window.both[1].contentWindow.rubble.stats().steps);
    await video.segment('intro', async () => {});
    await video.segment('crash', async () => { await go('crash', crash); await until(await steps() + 200); });
    await video.segment('blast', async () => { await go('blast', blast); await until(await steps() + 150); });
    await video.segment('same', async () => {});
  },
});
