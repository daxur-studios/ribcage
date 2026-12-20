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
  segments: ['weak','full','coast'].map(id => ({
    id, audio: '../../artifacts/videos/tornado/audio/' + id + '.wav', narration: id, caption: id,
  })),
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  },
  async run({page,video}) {
    for (const [id,power,seconds,count] of [['weak',20,7,0],['full',100,10,32],['coast',100,8,8]]) {
      await video.segment(id,async()=>{
        if (id==='coast') await video.click(page.getByRole('button',{name:'Storm',exact:true}));
        await page.locator('#power').fill(String(power));
        await video.click(page.locator('#play'));
        await page.waitForFunction(t=>parseFloat(document.getElementById('time').textContent)>=t,seconds);
        const [walls,roofs,car]=await page.evaluate(()=>['walls','result','result2'].map(k=>
          parseFloat(document.getElementById(k).textContent)));
        if (walls!==count || roofs!==(power===20?0:8) || (id==='full' && car<10))
          throw Error(id+' failed '+[walls,roofs,car]);
      });
    }
  },
});
