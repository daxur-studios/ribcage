import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { type SiteSurface } from '../src/exhaust-site.ts';
import { type YardMode, PadYard } from '../src/pad-yard.ts';
import { Checkpoints, heartbeat } from './progress.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const hopper=readFileSync(new URL('fixtures/hopper.craft.json',import.meta.url),'utf8');

test('one burn divides force, heats only exposed faces and digs only loose ground',()=>{
  const cp=new Checkpoints(5,'landings');
  function run(surface:SiteSurface,mode:YardMode,enabled=true) {
    const h=new PadYard(core,hopper,mode,surface),s=h.site!;
    h.enabled=enabled;
    let energy=0,impulse=0,peak=288;
    try {
      for (let step=1;step<=300;step++) {
        const fuel=h.fuel;
        h.step();
        if (step%60===0) heartbeat(step/60);
        assert.ok(s.press>=0 && s.radial>=0 && h.delivered<=s.radial+1e-6);
        assert.ok(1.004*s.press+s.radial<=h.jet.engine+1e-6);
        // Check the actual withdrawal before rounding the remaining tank balance.
        assert.equal(fuel-h.burned,h.fuel);
        assert.equal(s.available,enabled?h.burned*1.5e6:0);
        assert.ok(s.absorbed>=0 && s.absorbed<=s.available);
        if (!enabled || !h.jet.engine) {
          assert.equal(s.available+s.press+h.delivered+s.rows.length,0);
        } else {
          assert.ok(s.press>0);
          assert.ok(Math.abs(s.absorbed-s.available*h.vehicleLoad/h.jet.engine)<1e-6);
        }
        peak=Math.max(peak,...s.temperatures);
        energy+=s.absorbed;
        impulse+=s.radial/60;
      }
      const patch=h.vehicle.groundPatch()!;
      const kg=patch.removed.reduce((v,d)=>v+d*patch.spacing**2*1600,0);
      assert.ok(Math.abs(kg-s.mass)<1e-6);
      assert.equal(-Math.min(...patch.heights)||0,s.depth);
      cp.next(enabled?surface+' '+mode:'off');
      return {rocket:h.rocket.stateHash,rover:h.vehicle.stateHash,debris:h.rubble.stateHash,
        energy,impulse,peak,end:Math.max(...s.temperatures),mass:s.mass,depth:s.depth,
        centre:patch.removed[64*128+64],travel:h.travel,lost:h.lost};
    } finally {h.free()}
  }
  const sand=run('Sand','Exposed'),slab=run('Slab','Exposed'),shield=run('Sand','Barriers'),off=run('Sand','Exposed',false);
  assert.deepEqual(run('Sand','Exposed'),sand);
  for (const other of [slab,shield,off]) assert.equal(other.rocket,sand.rocket);
  assert.ok(sand.centre>.01 && sand.mass>100 && sand.depth>.03);
  assert.equal(shield.mass,sand.mass);
  assert.equal(slab.mass+slab.depth+off.mass+off.depth,0);
  assert.ok(sand.impulse<slab.impulse,'the growing hollow increases nozzle clearance');
  for (const hot of [sand,slab]) {
    assert.ok(hot.travel>2 && hot.lost===6 && hot.energy>0);
    assert.ok(hot.peak>295 && hot.peak>hot.end);
  }
  for (const safe of [shield,off]) {
    assert.ok(safe.travel<.001 && safe.lost===0 && safe.energy===0);
    assert.equal(safe.peak,288);
  }
});

test('one fuel-limited pulse between heat ticks arrives exactly once',()=>{
  const h=new PadYard(core,hopper,'Exposed','Sand'),s=h.site!;
  try {
    h.enabled=false;
    while (h.tick<110) h.step();
    const b=new CommandBatch();
    b.setFuel(0,.01);
    assert.equal(h.rocket.apply(b).rejected,0);
    h.enabled=true;
    h.step();
    assert.equal(s.available,15000);
    assert.ok(s.absorbed>0);
    const id=s.pending.indexOf(Math.max(...s.pending));
    const expected=288+s.pending[id]/(h.chassis.craft.nodes[id].mass*(id<12?900:490));
    assert.equal(s.temperatures[id],288);
    while (h.tick<114) h.step();
    assert.ok(Math.abs(s.temperatures[id]-expected)<1e-8);
    while (h.tick<126) h.step();
    assert.ok(s.temperatures[id]<=expected+1e-8 && s.absorbed===0);
    assert.equal(s.pending.some(Boolean),false);
  } finally {h.free()}
});
