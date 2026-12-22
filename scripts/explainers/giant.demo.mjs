import { fileURLToPath } from 'node:url';
const { defineVideo }=await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL='http://127.0.0.1:5198';
export default defineVideo({
  baseURL,viewport:{width:1280,height:720},captureFps:24,
  captureMode:'stepped',
  stepFrame:(page,ms)=>page.evaluate(t=>window.stepGiant?.(t),ms),
  browser:process.env.BROWSER_PATH ? {executablePath:process.env.BROWSER_PATH} : {channel:'chrome'},
  webServer:{
    command:[process.execPath,fileURLToPath(new URL('../serve.mjs',import.meta.url)),'5198'],
    url:baseURL+'/web/giant.html',reuseExistingServer:false,
  },
  segments:['orbit','approach','drop','deep'].map(id=>({
    id,audio:'../../artifacts/videos/giant/audio/'+id+'.wav',narration:id,caption:id,
  })),
  async ready(page) {
    await page.goto('/web/giant.html?stepped=1');
    await page.waitForFunction(()=>!document.getElementById('play').disabled);
  },
  async run({page,video}) {
    const wait=target=>video.advanceUntil(
      ()=>page.evaluate(t=>Number(document.getElementById('seek').value)>=t,target),
      {maxFrames:500,timeoutMs:300_000});
    await video.segment('orbit',async()=>{
      await video.click(page.locator('#play'));
      await wait(183);
    });
    await video.segment('approach',async()=>{
      await wait(510);
    });
    await video.segment('drop',async()=>{
      await video.click(page.locator('#wind'));
      await wait(720);
    });
    await video.segment('deep',async()=>{
      await wait(840);
      await video.click(page.locator('#wind'));
      await video.advanceUntil(()=>page.evaluate(()=>document.getElementById('play').textContent==='Replay'),
        {maxFrames:300,timeoutMs:300_000});
      if (!(await page.locator('#read').textContent()).includes('3.90 bar')) throw Error('Incomplete descent');
    });
  },
});
