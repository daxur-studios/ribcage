import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const route = '/web/harbour.html';
export default defineVideo({
  baseURL: 'http://127.0.0.1:5196',
  viewport: { width: 1280, height: 760 },
  captureFps: 15,
  browser: process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: 'chrome' },
  webServer: {
    command: [process.execPath, fileURLToPath(new URL('../serve.mjs',import.meta.url)), '5196'],
    url: 'http://127.0.0.1:5196' + route,
    reuseExistingServer: false,
  },
  segments: [{ id:'crossing', audio:'../../artifacts/videos/hurricane/audio/crossing.wav',
    narration:'crossing', caption:'crossing' }],
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
    await page.getByRole('button',{name:'Hurricane'}).click();
    await page.locator('#vectors').check();
  },
  async run({page,video}) {
    await video.segment('crossing',async()=>{
      await video.click(page.locator('#play'));
      await page.waitForFunction(()=>document.getElementById('play').textContent==='Replay');
      const values=await page.evaluate(()=>['walls','result','result2'].map(k=>
        parseFloat(document.getElementById(k).textContent)));
      if (values.join()!=='16,8,8') throw Error('Unexpected hurricane damage '+values);
    });
  },
});
