import { fileURLToPath } from 'node:url';
const { defineVideo }=await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL='http://127.0.0.1:5198';
const cases=[
  ['open','open',false,67],
  ['heavy','right',false,82],
  ['thin','right',true,50],
  ['sweep','sweep',true,35],
];
export default defineVideo({
  baseURL,viewport:{width:1280,height:760},captureFps:20,
  browser:process.env.BROWSER_PATH ? {executablePath:process.env.BROWSER_PATH} : {channel:'chrome'},
  webServer:{
    command:[process.execPath,fileURLToPath(new URL('../serve.mjs',import.meta.url)),'5198'],
    url:baseURL+'/web/plume-deflector.html',reuseExistingServer:false,
  },
  segments:cases.map(([id])=>({
    id,audio:'../../artifacts/videos/plume-sand/audio/'+id+'.wav',narration:id,caption:id,
  })),
  async ready(page) {
    await page.goto('/web/plume-deflector.html');
    await page.waitForFunction(()=>!document.getElementById('play').disabled);
    await page.locator('#sand').check();
  },
  async run({page,video}) {
    for (const [id,mode,thin,depth] of cases) await video.segment(id,async()=>{
      if (await page.locator('#thin').isChecked()!==thin) await video.click(page.locator('#thin'));
      await video.click(page.locator('#'+mode));
      await video.click(page.locator('#play'));
      await page.waitForFunction(()=>document.getElementById('play').textContent==='Replay');
      const state=await page.locator('#state').textContent();
      if ((await page.locator('#coverage').textContent())!==depth+' cm' ||
          state.includes('Melted')!==(id==='thin')) throw Error('Unexpected sand trial '+id);
    });
  },
});
