import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {checkpoint,heartbeat} from './progress.ts';
import {Comparison,flowStats,HZ,N,runny,thick,Valley,valleyBed,WALL} from '../web/valley-sim.ts';

const wasm=new WebAssembly.Module(readFileSync(new URL('../dist/web/valley.wasm',import.meta.url)));
const bed=valleyBed();

test('all pours rewind together and the original water state stays byte identical',()=>{
  const lab=new Comparison(wasm,true);
  const [water,thin,dense]=lab.runs;
  assert.deepEqual(water.depth,thin.depth);
  assert.deepEqual(water.depth,dense.depth);
  for(let i=0;i<10*HZ;i++) lab.tick();
  const fronts=lab.runs.map(r=>flowStats(r).reach);
  assert.ok(fronts[0]>fronts[1] && fronts[1]>fronts[2] && fronts[2]>0, String(fronts));
  const snapshot=lab.runs.map(r=>r.depth.slice());
  lab.seekBack(7*HZ);
  while(lab.frame<10*HZ) lab.tick();
  lab.runs.forEach((r,i)=>assert.deepEqual(r.depth,snapshot[i]));
  while(lab.frame<30*HZ) lab.tick();
  assert.equal(createHash('sha256').update(water.depth).update(water.x).update(water.z).digest('hex'),
    '5dfb23ba25fa9926739f8ba656e7a94ac2a5c6e505a2e5ae410f3b956ec53ea9');
  lab.reset({width:4,offset:9});
  assert.ok(lab.runs.every(r=>r.start===71 && r.volume(WALL)===0));
});

for(const [name,lava] of [['runny',runny],['thick',thick]] as const) {
  test(name+' lava rests behind the dam and respects obstacles',()=>{
    const run=new Valley(wasm,1,bed,lava);
    run.reset({width:0,offset:0});
    const initial=run.depth.slice();
    for(let i=0;i<3*HZ;i++) run.tick();
    assert.deepEqual(run.depth,initial);
    assert.ok(run.x.every(q=>q===0) && run.z.every(q=>q===0));
    run.reset({width:10,offset:0});
    for(let z=run.start;z<run.end;z++) run.solid[z*N+WALL+1]=1;
    run.tick();
    assert.deepEqual(run.depth,initial);
  });

  test(name+' lava stops below yield, restarts and matches uniform slope speed without yield',()=>{
    const slope=.1, gravity=9.81;
    const ramp=Float32Array.from(bed,(_,i)=>-slope*(i%N));
    const run=new Valley(wasm,1,ramp,lava);
    const centre=N*N/2+64;
    const threshold=lava.strength/(gravity*slope*lava.density);
    run.depth.fill(threshold*.99);
    run.tick();
    assert.equal(Math.abs(run.x[centre]),0);
    run.depth.fill(threshold*1.01);
    run.tick();
    assert.ok(run.x[centre]>0);
    const simple=new Valley(wasm,1,ramp,{...lava,strength:0});
    simple.depth.fill(1);
    for(let i=0;i<3*HZ;i++) simple.tick();
    const predicted=gravity*slope*lava.density/(3*lava.viscosity);
    assert.ok(Math.abs(simple.current(centre)[0]/predicted-1)<.05);
  });

  test(name+' lava front and volume across step sizes',t=>{
    function trial(hz:number) {
      const run=new Valley(wasm,1,bed,lava);
      const initial=run.volume();
      let arrival=0, drift=0, peak=0;
      for(let i=1;i<=30*hz;i++) {
        run.lavaStep(1/hz);
        if(!arrival) {
          for(let j=WALL+10;j<N*N;j+=N) if(run.depth[j]>=.02) arrival=i/hz;
        }
        if(i%hz===0) {
          heartbeat(i/hz);
          assert.ok(run.depth.every(h=>h>=0 && h<12));
          assert.ok(run.x.every(Number.isFinite) && run.z.every(Number.isFinite));
          drift=Math.max(drift,Math.abs(run.volume()-initial));
          peak=Math.max(peak,flowStats(run).depth);
        }
      }
      const {reach}=flowStats(run);
      t.diagnostic(JSON.stringify({hz,arrival,reach,peak,drift}));
      assert.ok(peak>2 && arrival>0 && drift<.1);
      return {arrival,reach};
    }
    checkpoint(0,4,name+' reference');
    const reference=trial(120);
    for(const [idx,hz] of [60,HZ,15].entries()) {
      checkpoint(idx+1,4,name+' at '+hz+' Hz');
      const r=trial(hz);
      if(hz>=HZ) {
        assert.ok(Math.abs(r.arrival/reference.arrival-1)<.05);
        assert.ok(Math.abs(r.reach/reference.reach-1)<.05);
      }
    }
  });
}
