import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const base = 'http://127.0.0.1:5218';
const lines = {
  land: "Planes can now land on the cloud base. This one weighs forty tonnes, and it is built from beams like everything else. Its wings lift it, and a simple pilot steers at the runway, which is floating and free to move.",
  brake: "Down. The wheels take the weight, the brakes grip, and it stops well before the end. The base dips by about a metre.",
  side: "With the plane parked, I tear four bags on one side. The deck tips over, the tyres lose their grip, and the plane slides off the edge.",
  leave: "It can take off too. Full power, down the runway, and it lifts off before the end.",
  ram: "Now one flies into a balloon, at almost a hundred metres a second.",
  close: "Again, from close up. It punches in through one side and out through the other. The front of the plane crumples, and gas pours out of both holes.",
  again: "The base sinks ten metres and leans over. Then the fans and the ballast bring it back. The torn bag keeps some gas, trapped above the holes.",
  end: "Where the bag tears, and what breaks off the plane, comes from the forces. The strengths are my assumptions. The windows, propellers and paint are only drawn.",
};
const open = async page => {
  await page.goto(`${base}/web/cloud-base.html?stepped=1`);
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
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5218'],
    url: base + '/web/cloud-base.html',
    reuseExistingServer: false,
  },
  segments: Object.entries(lines).map(([id, text]) => ({ id, audio: `../../artifacts/videos/cloud-planes/audio/${id}.wav`, narration: text, caption: text })),
  async ready(page) { await open(page); },
  async run({ page, video }) {
    const press = name => video.click(page.getByRole('button', { name, exact: true }));
    const seconds = s => { let i = 0; const n = Math.round(s * 24); return video.advanceUntil(() => ++i >= n, { maxFrames: n + 10, timeoutMs: 600_000 }); };
    // Steps the base on without recording, to `to` seconds after the button was pressed: a jump cut.
    const skip = to => page.evaluate(async end => {
      while (window.colonyTime() < end) { window.stepColony(100); await new Promise(r => setTimeout(r)); }
    }, to);
    await video.segment('land', async () => { await press('Plane'); await press('Land a plane'); await seconds(12.5); });
    await video.segment('brake', async () => { await seconds(9); });
    await video.segment('side', async () => { await press('Pop one side'); await seconds(6); await skip(37); await seconds(11); });
    await open(page);
    await video.segment('leave', async () => { await press('Plane'); await press('Take off'); await skip(7); await seconds(10); });
    await open(page);
    await video.segment('ram', async () => { await press('Fly into a bag'); await seconds(8); });
    await open(page);
    await video.segment('close', async () => { await press('Plane'); await press('Fly into a bag'); await skip(2.5); await seconds(9); });
    await video.segment('again', async () => { await press('Whole'); await seconds(5); await skip(45); await seconds(4); });
    await video.segment('end', async () => { await seconds(5); });
  },
});
