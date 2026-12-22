import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL='http://127.0.0.1:5196';
const cases=[['single',2.61,426],['half',.54,442],['both',7.45,536]];
export default defineVideo({
  baseURL,viewport:{width:1280,height:760},captureFps:20,
  browser:process.env.BROWSER_PATH ? {executablePath:process.env.BROWSER_PATH} : {channel:'chrome'},
  webServer:{
    command:[process.execPath,fileURLToPath(new URL('../serve.mjs',import.meta.url)),'5196'],
    url:baseURL+'/web/plume-crossing.html',reuseExistingServer:false,
  },
  segments:cases.map(([id])=>({
    id,audio:'../../artifacts/videos/plume-crossing/audio/'+id+'.wav',narration:id,caption:id,
  })),
  async ready(page) {
    await page.goto('/web/plume-crossing.html');
    await page.waitForFunction(()=>!document.getElementById('play').disabled);
  },
  async run({page,video}) {
    for (const [id,drift,peak] of cases) await video.segment(id,async()=>{
      await video.click(page.locator('#'+id));
      await video.click(page.locator('#play'));
      await page.waitForFunction(()=>document.getElementById('play').textContent==='Replay');
      if (parseFloat(await page.locator('#drift').textContent())!==drift ||
          Math.abs(parseFloat(await page.locator('#temp').textContent())-peak)>1)
        throw Error('Unexpected rover crossing result for '+id);
    });
  },
});
