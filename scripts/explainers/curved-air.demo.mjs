import { fileURLToPath } from 'node:url';
const { defineVideo }=await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL='http://127.0.0.1:5198';
const cases=['planet','inside','outside'];
export default defineVideo({
  baseURL,viewport:{width:1280,height:760},captureFps:20,
  browser:process.env.BROWSER_PATH ? {executablePath:process.env.BROWSER_PATH} : {channel:'chrome'},
  webServer:{
    command:[process.execPath,fileURLToPath(new URL('../serve.mjs',import.meta.url)),'5198'],
    url:baseURL+'/web/curved-air.html',reuseExistingServer:false,
  },
  segments:cases.map(id=>({
    id,audio:'../../artifacts/videos/curved-air/audio/'+id+'.wav',narration:id,caption:id,
  })),
  async ready(page) {
    await page.goto('/web/curved-air.html');
    await page.waitForFunction(()=>!document.getElementById('play').disabled);
  },
  async run({page,video}) {
    for (const id of cases) await video.segment(id,async()=>{
      if (id!=='planet') await video.click(page.locator('#'+id));
      await video.click(page.locator('#play'));
      await page.waitForFunction(()=>document.getElementById('play').textContent==='Replay');
      const force=await page.locator('#force').textContent();
      if (!force.startsWith(id==='inside'?'↓':'↑') || (await page.locator('#lift').textContent())!=='28.0 m/s')
        throw Error('Unexpected returning storm on '+id);
    });
  },
});
