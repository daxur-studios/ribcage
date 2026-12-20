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
  segments:['control','burn','overhead','heavy'].map(id=>({
    id, audio:'../../artifacts/videos/landing-wash/audio/'+id+'.wav', narration:id, caption:id,
  })),
  async ready(page) {
    await page.goto('/web/landing-wash.html');
    await page.waitForFunction(()=>!document.getElementById('play').disabled);
  },
  async run({page,video}) {
    const click=id=>video.click(page.locator('#'+id));
    async function land(min,max) {
      await click('play');
      await page.waitForFunction(()=>document.getElementById('play').textContent==='Replay');
      const read=async id=>parseFloat(await page.locator('#'+id).textContent());
      const travel=await read('distance');
      if (!(travel>=min && travel<=max) || await read('far')!==0 ||
          await read('thrust')!==0 || await read('height')>.02) throw Error('Unexpected landing');
    }
    await video.segment('control',async()=>{await click('off'); await land(0,0)});
    await video.segment('burn',async()=>{await click('on'); await land(5,5.5)});
    await video.segment('overhead',async()=>{
      await click('reset');
      await click('top');
      await click('slow');
      await land(5,5.5);
    });
    await video.segment('heavy',async()=>{
      await click('heavy');
      await click('slow');
      await land(.5,.7);
    });
  },
});
