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
  segments:['control','exposed','anchors','barriers'].map(id=>({
    id, audio:'../../artifacts/videos/pad-yard/audio/'+id+'.wav', narration:id, caption:id,
  })),
  async ready(page) {
    await page.goto('/web/landing-wash.html?scene=yard');
    await page.waitForFunction(()=>!document.getElementById('play').disabled);
  },
  async run({page,video}) {
    const click=id=>video.click(page.locator('#'+id));
    async function land(moves,lost) {
      await click('play');
      await page.waitForFunction(()=>document.getElementById('play').textContent==='Replay');
      const read=async id=>parseFloat(await page.locator('#'+id).textContent());
      const travel=await read('distance');
      if ((moves ? !(travel>2.5 && travel<3.5) : travel!==0) || await read('far')!==lost ||
          await read('thrust')!==0 || await read('height')>.02) throw Error('Unexpected yard state');
    }
    await video.segment('control',async()=>{await click('off'); await land(false,0)});
    await video.segment('exposed',async()=>{
      await click('on');
      await click('slow');
      await land(true,6);
    });
    await video.segment('anchors',async()=>{
      await click('slow');
      await click('Reinforced');
      await land(true,0);
    });
    await video.segment('barriers',async()=>{
      await click('Barriers');
      await click('top');
      await land(false,0);
    });
  },
});
