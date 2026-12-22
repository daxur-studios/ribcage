import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL='http://127.0.0.1:5196';
const cases=[
  ['Bare',0,true,1542],
  ['Thin',1,true,956],
  ['Aluminium',1,false,495],
  ['Steel',0,false,288],
];
export default defineVideo({
  baseURL, viewport:{width:1280,height:760}, captureFps:15,
  browser:process.env.BROWSER_PATH ? {executablePath:process.env.BROWSER_PATH} : {channel:'chrome'},
  webServer:{
    command:[process.execPath,fileURLToPath(new URL('../serve.mjs',import.meta.url)),'5196'],
    url:baseURL+'/web/landing-wash.html', reuseExistingServer:false,
  },
  segments:cases.map(([id])=>({
    id,audio:'../../artifacts/videos/plume-strike/audio/'+id+'.wav',narration:id,caption:id,
  })),
  async ready(page) {
    await page.goto('/web/landing-wash.html?scene=strike');
    await page.waitForFunction(()=>!document.getElementById('play').disabled);
  },
  async run({page,video}) {
    const click=id=>video.click(page.locator('#'+id));
    const text=id=>page.locator('#'+id).textContent();
    for (const [id,holes,fire,peak] of cases) await video.segment(id,async()=>{
      await click(id);
      if (id==='Thin'||id==='Aluminium') await click('slow');
      await click('play');
      await page.waitForFunction(()=>document.getElementById('play').textContent==='Replay');
      if (await text('far')!==(fire?'Burning':'Leaking') ||
          await text('distance')!==(id==='Bare'?'None':holes+' / 3') ||
          Math.abs(parseFloat(await text('peak'))-peak)>1 ||
          parseFloat(await text('thrust'))!==0 || parseFloat(await text('height'))>.02)
        throw Error('Unexpected direct strike result for '+id);
    });
  },
});
