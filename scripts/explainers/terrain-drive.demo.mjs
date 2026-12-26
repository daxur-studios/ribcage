import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL = 'http://127.0.0.1:5268';
const lines = [
  [
    "flat",
    "On a flat map, the rover leaves ordinary ground and takes the ramp."
  ],
  [
    "cut",
    "Here’s the same drive in slow motion. The blue rover stays on the roof while the orange one passes underneath."
  ],
  [
    "planet",
    "Now the ground is on an Earth-sized planet. We drive through the tunnel and back onto ordinary ground."
  ]
];
export default defineVideo({
  baseURL, viewport: { width: 1280, height: 800 },
  captureFps: 20, captureMode: 'stepped',
  stepFrame: (page, ms) => page.evaluate(t => window.stepTerrain?.(t), ms),
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs', import.meta.url)), '5268'],
    url: baseURL + '/web/terrain-drive.html', reuseExistingServer: false,
  },
  segments: lines.map(([id,text]) => ({id,audio:'../../artifacts/videos/terrain-drive/audio/'+id+'.wav',narration:text,caption:text})),
  async ready(page) {
    page.on('pageerror', e=>console.error(e.message));
    await page.goto('/web/terrain-drive.html?stepped=1');
    await page.waitForFunction(()=>document.documentElement.dataset.ready==='1');
  },
  async run({page,video}) {
    for (const [id] of lines) {
      await video.segment(id, async ()=>{
        await page.evaluate(mode=>window.selectTerrain(mode), id);
        await video.advanceUntil(()=>page.evaluate(key=>{
          const elapsed = parseFloat(document.getElementById('time').textContent.split('/')[1]);
          return elapsed >= ({flat:4.85,cut:7.1,planet:8.9})[key];
        },id),{maxFrames:155,timeoutMs:300000});
      });
    }
  },
});
