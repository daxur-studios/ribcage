import { fileURLToPath } from 'node:url';
const { defineVideo } = await import(process.env.STOP_MOTION_LIB ?? '@daxur-studios/stop-motion-ui');
const baseURL='http://127.0.0.1:5196';
export default defineVideo({
  baseURL, viewport:{width:1280,height:760}, captureFps:15,
  browser:process.env.BROWSER_PATH ? {executablePath:process.env.BROWSER_PATH} : {channel:'chrome'},
  webServer:{
    command:[process.execPath,fileURLToPath(new URL('../serve.mjs',import.meta.url)),'5196'],
    url:baseURL+'/web/wash.html', reuseExistingServer:false,
  },
  segments:['smoke','prop','rotor','vacuum','rocket'].map(id=>({
    id, audio:'../../artifacts/videos/wash/audio/'+id+'.wav', narration:id, caption:id,
  })),
  async ready(page) {
    await page.goto('/web/explosions.html?scene=tower&wind=10&paused=1');
    await page.waitForFunction(()=>typeof window.advance==='function');
    await page.evaluate(()=>window.advance(95));
  },
  async run({page,video}) {
    const click=id=>video.click(page.locator('#'+id));
    const both=min=>page.waitForFunction(m=>['left','right'].every(id=>
      parseFloat(document.getElementById(id).textContent)>m),min);
    await video.segment('smoke',async()=>{
      await click('pause');
      await page.waitForFunction(()=>parseInt(document.getElementById('status').textContent.slice(5))>=235);
      await click('reverse');
      await page.waitForFunction(()=>document.getElementById('status').textContent.includes('hash'));
      if (!(await page.locator('#plain').textContent()).includes('3 of 24 walls')) throw Error('Tower damage changed');
    });
    await video.segment('prop',async()=>{
      await page.goto('/web/wash.html');
      await page.waitForFunction(()=>document.getElementById('sleep').textContent==='3 / 3');
      await click('play');
      await page.waitForFunction(()=>parseFloat(document.getElementById('right').textContent)>.9);
      if (await page.locator('#sleep').textContent()!=='2 / 3') throw Error('Unexpected wake');
    });
    await video.segment('rotor',async()=>{
      await video.click(page.getByText('Rotor',{exact:true}));
      await click('shield');
      await click('play');
      await both(.6);
    });
    await video.segment('vacuum',async()=>{
      await click('vacuum');
      await click('reset');
      await click('play');
      await video.hold(1700);
      if (await page.locator('#sleep').textContent()!=='3 / 3') throw Error('Vacuum disturbed panels');
    });
    await video.segment('rocket',async()=>{
      await video.click(page.getByText('Rocket',{exact:true}));
      await click('play');
      await both(6);
      await video.hold(1300);
    });
  },
});
