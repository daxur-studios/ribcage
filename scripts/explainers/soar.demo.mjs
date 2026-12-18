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
  segments:['glide','bank','spiral','calm','ridge','reverse'].map(id=>({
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
      await video.click(page.locator('#pass'));
      await video.click(page.locator('#restart'));
      await video.hold(6800);
    });
    await video.segment('bank',async()=>{
      await video.click(page.locator('#circle'));
      await seek(390);
      await video.click(page.locator('#play'));
      await video.hold(7600);
    });
    await video.segment('spiral',async()=>{
      await seek(810);
      await page.selectOption('#cam',{label:'Valley'});
      await page.selectOption('#rate','4');
      await video.click(page.locator('#play'));
      await video.hold(8000);
      await seek(2830);
      await video.hold(1800);
    });
    await video.segment('calm',async()=>{
      await page.locator('#rise').fill('0');
      await page.waitForFunction(()=>document.querySelector('#delta').textContent==='0.0 m vs calm');
      await video.hold(3800);
      await page.locator('#rise').fill('7');
      await video.hold(3000);
    });
    await video.segment('ridge',async()=>{
      await page.selectOption('#rate','1');
      await page.selectOption('#cam',{label:'Chase'});
      await video.click(page.locator('#ridge'));
      await video.hold(6800);
      await seek(560);
    });
    await video.segment('reverse',async()=>{
      await page.selectOption('#cam',{label:'Valley'});
      await video.click(page.locator('#reverse'));
      await page.waitForFunction(()=>document.querySelector('#phase').textContent.includes('Leeward'));
      await video.hold(3100);
      await video.click(page.locator('#east'));
      await page.waitForFunction(()=>document.querySelector('#phase').textContent.includes('Windward'));
      await video.hold(3000);
    });
  },
});
