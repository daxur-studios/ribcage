import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const route = '/web/soar.html';
export default defineVideo({
  baseURL: 'http://127.0.0.1:5195',
  viewport: {width:1280,height:760},
  captureFps: 15,
  browser: {channel:'chrome'},
  webServer: {
    command:[process.execPath,fileURLToPath(new URL('../serve.mjs',import.meta.url)),'5195'],
    url:'http://127.0.0.1:5195'+route,
    reuseExistingServer:false,
  },
  segments:['glide','centre','offset','exit'].map(id=>({
    id,audio:'../../artifacts/videos/soar/audio/'+id+'.wav',narration:id,caption:id,
  })),
  async ready(page) {
    await page.goto(route);
    await page.waitForFunction(()=>document.documentElement.dataset.ready==='1');
  },
  async run({page,video}) {
    const seek=async tick=>{
      await page.locator('#time').fill(String(tick));
      await page.waitForFunction(v=>document.querySelector('#time').value===String(v),tick);
    };
    await video.segment('glide',async()=>{
      await video.click(page.locator('#restart'));
      await video.hold(6800);
    });
    await video.segment('centre',async()=>{
      await seek(235);
      await video.click(page.locator('#centre'));
      await video.hold(2100);
    });
    await video.segment('offset',async()=>{
      await video.click(page.locator('#edge'));
      await video.hold(1600);
      await video.click(page.locator('#pilot'));
      await seek(285);
      await video.hold(1700);
    });
    await video.segment('exit',async()=>{
      await video.click(page.locator('#pilot'));
      await page.selectOption('#cam',{label:'Side'});
      await video.click(page.locator('#restart'));
      await video.hold(7100);
      await seek(475);
      await video.hold(600);
    });
  },
});
