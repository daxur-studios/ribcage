import { fileURLToPath } from 'node:url';
const { defineVideo }=await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL='http://127.0.0.1:5197';
const cases=[['open',288],['sweep',364],['right',549],['left',549]];
export default defineVideo({
  baseURL,viewport:{width:1280,height:760},captureFps:20,
  browser:process.env.BROWSER_PATH ? {executablePath:process.env.BROWSER_PATH} : {channel:'chrome'},
  webServer:{
    command:[process.execPath,fileURLToPath(new URL('../serve.mjs',import.meta.url)),'5197'],
    url:baseURL+'/web/plume-deflector.html',reuseExistingServer:false,
  },
  segments:cases.map(([id])=>({
    id,audio:'../../artifacts/videos/plume-deflector/audio/'+id+'.wav',narration:id,caption:id,
  })),
  async ready(page) {
    await page.goto('/web/plume-deflector.html');
    await page.waitForFunction(()=>!document.getElementById('play').disabled);
  },
  async run({page,video}) {
    for (const [id,peak] of cases) await video.segment(id,async()=>{
      await video.click(page.locator('#'+id));
      await video.click(page.locator('#play'));
      await page.waitForFunction(()=>document.getElementById('play').textContent==='Replay');
      if (Math.abs(parseFloat(await page.locator('#temp').textContent())-peak)>1)
        throw Error('Unexpected shield temperature for '+id);
    });
  },
});
