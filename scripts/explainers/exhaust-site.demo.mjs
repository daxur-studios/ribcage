import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL='http://127.0.0.1:5196';
export default defineVideo({
  baseURL, viewport:{width:1280,height:760}, captureFps:15,
  browser:process.env.BROWSER_PATH ? {executablePath:process.env.BROWSER_PATH} : {channel:'chrome'},
  webServer:{
    command:[process.execPath,fileURLToPath(new URL('../serve.mjs',import.meta.url)),'5196'],
    url:baseURL+'/web/landing-wash.html', reuseExistingServer:false,
  },
  segments:['slab','sand','protected'].map(id=>({
    id, audio:'../../artifacts/videos/exhaust-site/audio/'+id+'.wav', narration:id, caption:id,
  })),
  async ready(page) {
    await page.goto('/web/landing-wash.html?scene=site');
    await page.waitForFunction(()=>!document.getElementById('play').disabled);
  },
  async run({page,video}) {
    const click=id=>video.click(page.locator('#'+id));
    async function land(sand,shield) {
      await click('play');
      await page.waitForFunction(()=>document.getElementById('play').textContent==='Replay');
      const read=async id=>parseFloat(await page.locator('#'+id).textContent());
      const kg=await read('eroded'),cm=await read('cut'),travel=await read('distance'),temp=await read('temp');
      if (!(sand ? kg>490 && kg<520 && cm>9 && cm<10 : kg===0 && cm===0))
        throw Error('Unexpected erosion');
      if (!(shield ? travel===0 && temp<15 : travel>2.8 && temp>22) ||
          await read('far')!==(shield?0:6) || await read('thrust')!==0 || await read('height')>.02)
        throw Error('Unexpected landing or thermal exposure');
    }
    await video.segment('slab',async()=>{await click('Slab'); await land(false,false)});
    await video.segment('sand',async()=>{
      await click('Sand');
      await click('slow');
      await land(true,false);
    });
    await video.segment('protected',async()=>{
      await click('slow');
      await click('Barriers');
      await click('top');
      await land(true,true);
    });
  },
});
