import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core, World } from '../src/index.ts';
import { fuelVolume } from '../web/fuel-volume.ts';
import { advance, angle, length, radius, slosh, stage, ticks, type Vector } from '../web/rocket-slosh-trial.ts';
import { Checkpoints } from './progress.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const bore = radius*Math.sqrt(3/Math.PI); // equal area to the 12-sided shell
const near = (a: number, b: number, tolerance: number) => assert.ok(Math.abs(a-b) < tolerance, a+' vs '+b);

// Integrate the actual liquid extent independently of the mass node.
function integrate(volume: ReturnType<typeof fuelVolume>, centre: Vector, fill = .35) {
  const [x,y,z] = centre, r = Math.hypot(x,z);
  let total = 0, first = 0, second = 0;
  for (const s of volume.shape(r,y)) {
    assert.ok(s.start >= 0 && s.end >= s.start && s.end <= length+1e-12);
    const v = s.area*(s.end-s.start);
    total += v;
    first += v*s.x;
    second += v*(s.start+s.end)/2;
  }
  near(total, Math.PI*bore*bore*length*fill, 1e-9);
  return Math.hypot(first/total-r,second/total-y);
}

test('known centres for axial, inclined and sideways fills', () => {
  for (const fill of [.1,.35,.5,.8]) {
    const volume = fuelVolume(bore,length,fill);
    const depth = fill*length;
    near(integrate(volume,[0,depth/2,0],fill),0,1e-9);
    near(integrate(volume,[0,length-depth/2,0],fill),0,1e-9);
    // Unclipped tilted plane h(x) = depth + slope*x. Mean x² of a disk = R²/4.
    const slope = .7, r = slope*bore**2/(4*depth);
    near(integrate(volume,[0,depth/2+slope*r/2,r],fill),0,.0005);
  }
  const half = fuelVolume(bore,length,.5);
  near(half.maxR,4*bore/(3*Math.PI),1e-8);
  near(integrate(half,[half.maxR,2,0],.5),0,1e-8);
});

test('volume centre and steering compared under equal inputs, with replay and conservation', () => {
  const fixed = slosh(core,true).frames;
  const demo = slosh(core,false).frames;
  const models = ['bulk','bulkFine','bulkWall','column','hex','rotated','finerDense'] as const;
  const progress = new Checkpoints(models.length,'models');
  const reference = slosh(core,false,'both','bulk');
  assert.deepEqual(slosh(core,false,'both','bulk'),reference);
  const coast = slosh(core,false,'coast','bulk');
  for (const f of coast.frames) {
    near(f.centre[1],.7,1e-9);
    near(f.rate,0,1e-8);
  }
  const rows = [];
  for (const name of models) {
    const bulk = name.startsWith('bulk');
    const volume = fuelVolume(bore,length,.35,name === 'bulkFine' ? 192 : 96);
    const run = name === 'bulk' ? reference : slosh(core,false,'both',name);
    const brake = slosh(core,false,'brake',name).frames;
    const turn = slosh(core,false,'turn',name).frames;
    let cutoffJ = 0, endJ = 0, gainJ = 0;
    if (bulk) {
      const w = new World(core);
      try {
        const tank = stage(w,false,name);
        for (let i = 0; i < ticks; i++) {
          advance(w,i,'both',tank);
          if (i < 173) continue;
          // Kinetic energy relative to the coasting centre of mass.
          // This planar slew has no spin about the symmetry axis.
          const body = w.bodies(), fuel = w.vesselProps(w.vessels().nodeVessel[tank.first]);
          const reduced = body.mass[0]*fuel.mass/(body.mass[0]+fuel.mass);
          const speed = Math.hypot(...fuel.momentum.map((p,k) => p/fuel.mass-body.vel[k]));
          const energy = (reduced*speed**2+tank.transverse*Math.hypot(...body.omega)**2)/2;
          if (i === 173) cutoffJ = energy;
          else gainJ = Math.max(gainJ,energy-endJ);
          endJ = energy;
        }
        assert.equal(w.stateHash,run.hash);
      } finally { w.free(); }
    }
    near(run.fuel,1016.4,1e-6);
    const { frames } = run;
    let free = 0, settled = 0, spin = 0, drift = 0, delta = 0, lateral = 0, sum = 0, mismatch = 0;
    for (const [i,f] of frames.entries()) {
      const t = f.t;
      const elapsed = Math.max(0,t-.5), burn = Math.min(elapsed,.7);
      if (t <= 2) free = Math.max(free,Math.abs(brake[i].centre[1]-(.7+2400/1100*burn*(elapsed-burn/2))));
      if (t >= 3) settled = Math.max(settled,Math.abs(brake[i].centre[1]-3.3));
      drift = Math.max(drift,angle(brake[i].axis,[0,1,0]));
      delta = Math.max(delta,angle(f.axis,reference.frames[i].axis));
      lateral = Math.max(lateral,Math.hypot(f.centre[0],f.centre[2]));
      sum += f.centre.reduce((s,x,k) => s+(x-demo[i].centre[k])**2,0);
      for (const flight of [frames,brake,turn]) {
        const sample = flight[i];
        near(sample.mass,2116.401,1e-6);
        mismatch = Math.max(mismatch,integrate(volume,sample.centre));
        for (let k = 0; k < 3; k++) {
          near(sample.momentum[k],flight === turn ? 0 : fixed[i].momentum[k],1e-6);
          if (i >= 173) spin = Math.max(spin,Math.abs(sample.spin[k]-flight[173].spin[k]));
        }
      }
    }
    const gap = (i: number) => angle(frames[i].axis,fixed[i].axis);
    rows.push({name,free,settled,spin,drift,delta,lateral,rms:Math.sqrt(sum/ticks),mismatch,cutoffJ,endJ,gainJ,
      gap3:gap(179),gap8:gap(479),turn3:angle(turn[179].axis,fixed[179].axis)});
    progress.next(name);
  }
  for (const row of rows) console.log(JSON.stringify(row));
  for (const row of rows.filter(r => r.name.startsWith('bulk'))) {
    assert.ok(row.free < .004 && row.settled < .0001 && row.drift < 1e-6);
    assert.ok(row.spin < 1e-6 && row.mismatch < .002);
    assert.ok(row.endJ < row.cutoffJ && row.gainJ < .001*row.cutoffJ);
    assert.ok(row.lateral > .01 && row.gap3 > .1);
    assert.ok(row.delta < (row.name === 'bulkWall' ? 1e-6 : .5));
  }
});
