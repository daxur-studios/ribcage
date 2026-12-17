import {fileURLToPath} from 'node:url';

const {defineVideo}=await import(process.env.STOP_MOTION_LIB??'@daxur-studios/stop-motion-ui');
const baseURL='http://127.0.0.1:5189';

export default defineVideo({
  baseURL,
  viewport:{width:1440,height:960},
  captureFps:15,
  browser:{channel:'chrome'},
  webServer:{
    command:[process.execPath,fileURLToPath(new URL('../serve.mjs',import.meta.url)),'5189'],
    url:baseURL+'/web/valley.html',
    reuseExistingServer:false,
  },
  segments:['release','water','runny','thick'].map(id=>({
    id,audio:'../../artifacts/videos/liquids/audio/'+id+'.wav',narration:id,
  })),
  async ready(page) {
    await page.goto('/web/valley.html?liquids');
    await page.locator('#play:enabled').waitFor();
    await page.locator('#active').filter({hasText:'Water'}).waitFor();
  },
  async run({page,video}) {
    const play=page.locator('#play');
    const time=page.locator('#time');
    await video.segment('release',async()=>{
      await video.click(play);
      await page.waitForFunction(()=>parseFloat(document.querySelector('#time').textContent)>=5);
    });
    await video.segment('water',async()=>{
      await video.click(play);
      await page.locator('#seek').evaluate(slider=>{
        slider.value='300';
        slider.dispatchEvent(new Event('input'));
      });
      await time.filter({hasText:'10.0 s'}).waitFor();
      await video.hold(1300);
    });
    for(const [id,name] of [['runny','Runny lava'],['thick','Thick lava']]) {
      await video.segment(id,async()=>{
        await video.click(page.locator('.model').filter({hasText:name}));
        await page.locator('#active').filter({hasText:name}).waitFor();
        if(await time.innerText()!=='10.0 s') throw Error('Clocks diverged');
        await video.hold(1700);
        if(id==='thick') {
          await video.click(play);
          await video.hold(4700);
        }
      });
    }
  },
});
