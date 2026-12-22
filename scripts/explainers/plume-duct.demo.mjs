import { fileURLToPath } from 'node:url';
const { defineVideo }=await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL='http://127.0.0.1:5198';
const cases=['single','full','gap'];
export default defineVideo({
  baseURL,viewport:{width:1280,height:760},captureFps:20,
  browser:process.env.BROWSER_PATH ? {executablePath:process.env.BROWSER_PATH} : {channel:'chrome'},
  webServer:{
    command:[process.execPath,fileURLToPath(new URL('../serve.mjs',import.meta.url)),'5198'],
    url:baseURL+'/web/plume-duct.html',reuseExistingServer:false,
  },
  segments:cases.map(id=>({
    id,audio:'../../artifacts/videos/plume-duct/audio/'+id+'.wav',narration:id,caption:id,
  })),
  async ready(page) {
    await page.goto('/web/plume-duct.html');
    await page.waitForFunction(()=>!document.getElementById('play').disabled);
  },
  async run({page,video}) {
    for (const id of cases) await video.segment(id,async()=>{
      await video.click(page.locator('#'+id));
      await video.click(page.locator('#play'));
      await page.waitForFunction(()=>document.getElementById('play').textContent==='Replay');
      if (await page.locator('#lift').textContent()!==(id==='full'?'6.13 kN':'0.00 kN') ||
          await page.locator('#pad').textContent()!==(id==='gap'?'8.90 kN':'0.00 kN'))
        throw Error('Unexpected load on '+id);
    });
  },
});
