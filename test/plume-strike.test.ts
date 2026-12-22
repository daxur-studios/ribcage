import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Core, EVENT_MELTED, EVENT_TANK_LIT } from '../src/core.ts';
import { PadYard } from '../src/pad-yard.ts';
import type { Guard } from '../src/plume-strike.ts';
import { TANK_FIRES } from '../src/propellants.ts';
import { Checkpoints, heartbeat } from './progress.ts';

const core=await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm',import.meta.url)));
const hopper=readFileSync(new URL('fixtures/hopper.craft.json',import.meta.url),'utf8');

test('the guard takes the first hit until melt, then the same burn can light an open leak',()=>{
  const cp=new Checkpoints(6,'landings');
  function land(guard:Guard,enabled=true) {
    const h=new PadYard(core,hopper,'Exposed','Sand',guard),s=h.site!,r=s.strike!;
    h.enabled=enabled;
    let melt=0,hit=0,lit=0,closed=0,travel=0;
    try {
      while (h.tick<300) {
        const covered=r.strips.length && !r.strips[1].open;
        h.step();
        if (h.tick%60===0) heartbeat(h.tick/60);
        const n=enabled?-h.jet.axis[1]*h.jet.engine:0;
        assert.ok(Math.abs(r.force+s.press/.99+s.radial-n)<1e-6);
        assert.ok(r.force+s.press*1.004+h.delivered<=n+1e-6);
        assert.ok(r.energy+s.absorbed<=s.available+1e-6);
        assert.ok(Math.abs(r.energy*h.jet.engine-r.force*s.available)<1e-4);
        if (!n) assert.equal(r.hits.length+r.energy+r.tankForce+s.rows.length,0);
        if (r.hits.length===13) {
          assert.ok(s.press+s.radial+h.delivered<1e-6);
          assert.equal(s.rows.length,0);
          closed++;
        }
        if (covered) assert.equal(r.tankForce,0);
        if (r.tankForce) hit||=h.tick;
        for (const e of h.vehicle.events()) {
          if (e.kind===EVENT_MELTED && e.index===r.strips[1]?.beam) {
            assert.ok(r.strips[1].open && !melt);
            melt=h.tick;
          }
          if (e.kind===EVENT_TANK_LIT) {
            assert.ok(!lit && hit && e.value>=TANK_FIRES.jet.ignition);
            lit=h.tick;
          }
        }
        travel=Math.max(travel,.43-r.centre[1]);
      }
      cp.next(enabled?guard:'off');
      return {rocket:h.rocket.stateHash,vehicle:h.vehicle.stateHash,debris:h.rubble.stateHash,
        melt,hit,lit,closed,travel,peak:r.peak,burned:r.burned,mass:s.mass,roll:h.travel,lost:h.lost};
    } finally { h.free(); }
  }
  const bare=land('Bare'),thin=land('Thin'),thick=land('Aluminium'),steel=land('Steel'),off=land('Bare',false);
  assert.deepEqual(land('Thin'),thin);
  for (const r of [thin,thick,steel,off]) assert.equal(r.rocket,bare.rocket);
  assert.ok(bare.lit>bare.hit && thin.lit>bare.lit && bare.burned>thin.burned && thin.burned>0);
  for (const r of [thin,thick]) assert.ok(r.melt>0 && r.hit===r.melt+1 && r.travel>.003);
  assert.ok(thin.melt<thick.melt && thick.peak>480 && thick.peak<TANK_FIRES.jet.ignition);
  assert.equal(thick.lit+thick.burned,0);
  assert.ok(steel.closed>20 && steel.travel<.001);
  assert.equal(steel.lit+steel.hit+steel.melt+steel.lost,0);
  assert.equal(steel.peak,288);
  assert.ok(steel.mass<thick.mass && thick.mass<bare.mass && steel.roll<bare.roll);
  assert.equal(off.burned+off.mass+off.lit+off.hit,0);
  assert.equal(off.peak,288);
});
