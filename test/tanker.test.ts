import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {Core} from '../src/core.ts';
import {Checkpoints,heartbeat} from './progress.ts';
import {Tanker,Tank,height,length,width,capacity,duration,trigger,type Drive,type Layout} from '../web/tanker-sim.ts';

test('the clipped surface keeps volume and shifts the gravitational moment without adding weight',()=>{
  for(const fill of [.25,.5,.75]) {
    const t=new Tank(fill);
    let roof=false,floor=false;
    for(let frame=0;frame<240;frame++) {
      t.step(frame<100?.9:-.8,frame<100?.65:-.6);
      let litres=0;
      for(let i=0;i<16;i++) for(let j=0;j<8;j++) {
        const h=t.level+t.along.slope*length*((i+.5)/16-.5)+t.across.slope*width*((j+.5)/8-.5);
        roof ||= h>height;
        floor ||= h<0;
        litres+=Math.max(0,Math.min(height,h))*length*width*1000/128;
      }
      assert.ok(Math.abs(litres-fill*capacity)<.01);
      const [a,b,c,d]=[0,1,2,3].map(i=>t.load(i));
      assert.ok(Math.abs(a+b+c+d)<1e-8);
      assert.ok(Math.abs((a+d)*length-t.mass*9.81*t.x)<1e-8);
      assert.ok(Math.abs((a+b)*width-t.mass*9.81*t.z)<1e-8);
      if(frame===90) assert.ok(t.x>0 && t.z>0);
    }
    assert.ok(roof && floor && t.x<0 && t.z<0);
  }
});

test('partial loads rebound after braking and settle, empty and full bypass slosh',()=>{
  for(const fill of [0,.5,1]) {
    const t=new Tank(fill);
    let hi=0,lo=0;
    for(let n=0;n<2400;n++) {
      t.step(n<90?.7:0,0);
      hi=Math.max(hi,t.x); lo=Math.min(lo,t.x);
      assert.ok(Math.abs(t.z)<1e-10);
    }
    if(fill===.5) assert.ok(hi>.5 && lo<-.1);
    else assert.ok(hi===0 && lo===0);
    assert.ok(Math.abs(t.x)<1e-6);
  }
});

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
function compare(fill:number,drive:Drive,layout:Layout='open') {
  const fixed=new Tanker(core,fill,drive,layout!=='open'), live=new Tanker(core,fill,drive,true,layout);
  try {
    for(let i=0;i<duration && !live.tipped && !fixed.tipped;i++) {
      if(i===trigger) assert.deepEqual(live.world.positions(),fixed.world.positions());
      fixed.tick(); live.tick();
      if(!live.moving) assert.deepEqual(live.world.positions(),fixed.world.positions());
      assert.ok(Number.isFinite(live.y+live.x+live.z+live.roll+live.pitch));
      if(i%60===0) heartbeat(i/60);
    }
    assert.ok(live.startSpeed>13 && live.startSpeed<14);
    assert.equal(live.startSpeed,fixed.startSpeed);
    assert.equal(live.hubs().length,4);
    if(layout!=='open') while(!live.tipped && live.frame<duration) live.tick();
    return [fixed,live];
  } finally {fixed.free();live.free();}
}

test('Ribcage brakes and suspension respond to moving cargo at matched entry speed',()=>{
  const cp=new Checkpoints(5,'fill');
  for(const fill of [0,.25,.5,.75,1]) {
    const [rigid,liquid]=compare(fill,'brake');
    assert.ok(liquid.speed<.05 && rigid.speed<.05);
    assert.equal(liquid.moving,fill!==0 && fill!==1);
    if(liquid.moving) assert.ok(liquid.surge>.35 && liquid.reach>rigid.reach);
    const [control,turn]=compare(fill,'turn');
    assert.ok(turn.z < -10 && !turn.tipped);
    if(turn.moving) assert.ok(turn.sway>.15 && turn.maxRoll>control.maxRoll);
    cp.next(String(fill));
  }
});

test('a rapid reversal can cross the 60 degree cutoff with half a tank, replay is exact',()=>{
  const [fixed,live]=compare(.5,'swerve');
  assert.ok(!fixed.tipped && live.tipped && live.frame<duration);
  const [,again]=compare(.5,'swerve');
  assert.deepEqual([again.frame,again.x,again.z,again.roll],[live.frame,live.x,live.z,live.roll]);
});

test('openings exchange water conservatively and drain back to equal levels',()=>{
  for(const layout of ['cross','grid'] as const) for(const fill of [.01,.25,.5,.75,.99]) {
    const t=new Tank(fill,layout);
    const cols=16/t.cols,rows=8/t.rows;
    for(let frame=0;frame<360;frame++) {
      t.step(frame<180?1:-1,.8);
      let litres=0;
      for(const [j,h] of t.levels.entries()) {
        assert.ok(t.depths[j]>=0 && t.depths[j]<=height);
        let sum=0;
        for(let x=0;x<cols;x++) for(let z=0;z<rows;z++) {
          const y=h+.25*((x+.5-cols/2)*t.along.slope+(z+.5-rows/2)*t.across.slope);
          sum+=Math.max(0,Math.min(height,y));
        }
        assert.ok(Math.abs(sum/(cols*rows)-t.depths[j])<1e-6);
        litres+=sum*1000*.25*.25;
      }
      assert.ok(Math.abs(litres-fill*capacity)<.01);
      assert.ok(Math.abs(t.load(0)+t.load(1)+t.load(2)+t.load(3))<1e-8);
      if(frame===179) assert.ok(t.depths[3]>t.depths[0]);
    }
    for(let n=0;n<12000;n++) t.step(0,0);
    for(const d of t.depths) assert.ok(Math.abs(d-height*fill)<1e-5);
  }
});

test('cross plates shorten surge, a centre divider also limits sideways shift',()=>{
  const cp=new Checkpoints(5,'fill');
  for(const fill of [0,.25,.5,.75,1]) {
    const [open,grid]=compare(fill,'brake','grid');
    const [turn,baffled]=compare(fill,'turn','grid');
    if(grid.moving) {
      assert.ok(grid.surge<open.surge && grid.reach<open.reach);
      assert.ok(baffled.sway<turn.sway && baffled.maxRoll<turn.maxRoll);
      const [,cross]=compare(fill,'brake','cross');
      assert.ok(cross.surge<open.surge);
      const [,across]=compare(fill,'turn','cross');
      assert.ok(across.sway>baffled.sway);
    }
    cp.next(String(fill));
  }
  const [plain,split]=compare(.5,'swerve','grid');
  assert.ok(plain.tipped && !split.tipped && split.frame===duration);
});
