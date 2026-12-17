import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const route = '/web/wind.html';
export default defineVideo({
  baseURL: 'http://127.0.0.1:5194',
  viewport: {width:1280,height:760},
  captureFps: 15,
  browser: {channel:'chrome'},
  webServer: {
    command:[process.execPath,fileURLToPath(new URL('../serve.mjs',import.meta.url)),'5194'],
    url:'http://127.0.0.1:5194'+route,
    reuseExistingServer:false,
  },
  segments:['volume','calm','lift','force'].map(id=>({
    id,audio:'../../artifacts/videos/wind/audio/'+id+'.wav',narration:id,caption:id,
  })),
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(()=>document.documentElement.dataset.ready==='1');
  },
  async run({page,video}) {
    await video.segment('volume',async()=>{await video.hold(1200);});
    await video.segment('calm',async()=>{
      await video.click(page.locator('#play'));
      await video.click(page.locator('#calm'));
      await page.waitForFunction(()=>document.querySelector('#speed').textContent==='0.00 m/s');
    });
    await video.segment('lift',async()=>{
      await page.selectOption('#slice',{label:'Vertical'});
      await video.click(page.locator('#thermal'));
      await page.waitForFunction(()=>document.querySelector('#vertical').textContent==='+7.00 m/s');
    });
    await video.segment('force',async()=>{
      await page.selectOption('#quantity',{label:'Wing force'});
      await video.click(page.locator('#play'));
      await video.hold(1500);
    });
  },
});
