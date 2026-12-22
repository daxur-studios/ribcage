import { fileURLToPath } from 'node:url';
const { defineVideo }=await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL='http://127.0.0.1:5198';
export default defineVideo({
  baseURL,viewport:{width:1280,height:720},captureFps:24,
  browser:process.env.BROWSER_PATH ? {executablePath:process.env.BROWSER_PATH} : {channel:'chrome'},
  webServer:{
    command:[process.execPath,fileURLToPath(new URL('../serve.mjs',import.meta.url)),'5198'],
    url:baseURL+'/web/giant.html',reuseExistingServer:false,
  },
  segments:['orbit','drop','deep'].map(id=>({
    id,audio:'../../artifacts/videos/giant/audio/'+id+'.wav',narration:id,caption:id,
  })),
  async ready(page) {
    await page.goto('/web/giant.html');
    await page.waitForFunction(()=>!document.getElementById('play').disabled);
  },
  async run({page,video}) {
    const wait=target=>page.waitForFunction(t=>Number(document.getElementById('seek').value)>=t,target);
    await video.segment('orbit',async()=>{
      await video.click(page.locator('#play'));
      await wait(105);
      await video.click(page.locator('#wind'));
      await wait(270);
    });
    await video.segment('drop',async()=>{
      await wait(565);
    });
    await video.segment('deep',async()=>{
      await wait(765);
      await video.click(page.locator('#wind'));
      await page.waitForFunction(()=>document.getElementById('play').textContent==='Replay');
      if (!(await page.locator('#read').textContent()).includes('3.90 bar')) throw Error('Incomplete descent');
    });
  },
});
