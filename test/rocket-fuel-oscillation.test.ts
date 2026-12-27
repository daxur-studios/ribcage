import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, Core, STEP_SECONDS as dt, World } from '../src/index.ts';
import { fuelVolume } from '../web/fuel-volume.ts';
import { length, radius, volumeContact, type Vector } from '../web/rocket-slosh-trial.ts';
import { Checkpoints } from './progress.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const bore = radius*Math.sqrt(3/Math.PI); // same capacity as the 12-sided shell

// NASA SP-8009 eq. 1. For a small, planar tilt released from rest,
// modal displacement is proportional to slosh mass / frequency squared
// (Dodge, The New Dynamic Behavior of Liquids in Moving Containers, ch. 3).
// First four positive roots of J1'. The rest account for <0.1% of x(0).
function reference(h: number, g: number) {
  const modes = [1.84118378134,5.33144277353,8.53631636635,11.70600490259].map(root => ({
    omega: Math.sqrt(g*root/bore * Math.tanh(root*h/bore)),
    share: 8/(root**2*(root**2-1)),
  }));
  return {
    period: 2*Math.PI/modes[0].omega,
    displacement: (t: number) => modes.reduce((sum,m) => sum+m.share*Math.cos(m.omega*t),0),
  };
}

// Positive control only. Step a single undamped pendulum at 60 Hz using
// Dodge's equivalent mass and length. The rest is attached to the tank.
// Return net centroid displacement divided by the original static offset.
function pendulum(h: number, g: number, ticks: number) {
  const root = 1.84118378134, factor = Math.tanh(root*h/bore);
  const arm = bore/(root*factor), fraction = 2*bore*factor/(root*h*(root**2-1));
  const x = [];
  let angle = 1, rate = 0; // per unit initial slope
  for (let i = 0; i <= ticks; i++) {
    x.push(fraction*arm*angle*4*h/bore**2);
    rate -= (i ? 1 : .5)*dt*g/arm*angle;
    angle += dt*rate;
  }
  return x;
}

// Prescribed upright shell (zero inverse mass and inertia). Only the fuel
// moves. Use the flight contact and actual native node integrator. Apply
// uniform apparent gravity as a force, without feeding it to the predictor.
function release(volume: ReturnType<typeof fuelVolume>, h: number, g: number, slope: number, ticks: number) {
  const w = new World(core);
  try {
    // Centre of an unclipped plane of depth h+slope*x over a disk.
    assert.ok(Math.abs(slope)*bore < Math.min(h,length-h));
    const x0 = slope*bore**2/(4*h), y0 = h/2+slope*x0/2;
    const mass = 800*Math.PI*bore**2*h+.001, base = 12;
    const setup = new CommandBatch();
    setup.setPlanet({ centre: [0,0,0], radius: 1, g0: 0 });
    setup.setAir(0,0,[0,0,0],340);
    setup.addNode(x0,base+y0,0,1/mass,.21);
    assert.equal(w.apply(setup).rejected,0);
    const x = [x0];
    let below = 0; // distance below the lowest physically possible centre
    for (let i = 0; i < ticks; i++) {
      const p = w.positions();
      const v: Vector = i === 0 ? [0,0,0] : w.vesselProps(0).momentum.map(u => u/mass) as Vector;
      const hit = volumeContact(volume,[0,1,0],[p[0],p[1]-base-length/2,p[2]],v);
      const b = new CommandBatch();
      b.addForce(0,0,-mass*g,0);
      if (hit) {
        const f = -hit.speed*mass/dt;
        b.addForce(0,f*hit.normal[0],f*hit.normal[1],f*hit.normal[2]);
      }
      assert.equal(w.apply(b).rejected,0);
      assert.equal(w.step(),4);
      const next = w.positions();
      x.push(next[0]);
      below = Math.max(below,h/2-(next[1]-base));
      assert.equal(next[2],0);
    }
    return { x, below, hash: w.stateHash };
  } finally { w.free(); }
}

// Interpolate downward crossings. Require a real swing to each side
// before counting another cycle, so small numerical chatter cannot pass.
function periods(x: number[]) {
  const times: number[] = [];
  let positive = x[0] >= .1, crossing = 0;
  for (let i = 1; i < x.length; i++) {
    if (x[i] >= .1) positive = true;
    if (positive && x[i-1] > 0 && x[i] <= 0) crossing = dt*(i-1+x[i-1]/(x[i-1]-x[i]));
    if (positive && x[i] <= -.1) {
      times.push(crossing);
      positive = false;
    }
  }
  return times.slice(1).map((t,i) => t-times[i]);
}

function measure(x: number[], ref: ReturnType<typeof reference>) {
  const cycles = periods(x);
  const rms = Math.sqrt(x.reduce((s,u,i) => s+(u-ref.displacement(i*dt))**2,0)/x.length);
  const first = cycles[0] ?? null;
  const pass = cycles.length === 2 && cycles.every(t => Math.abs(t/ref.period-1) <= .05) && rms <= .15;
  return { first, cycles: cycles.length, rms, pass };
}

test('cylindrical reference and period detector', () => {
  const ref = reference(1.4,9.81);
  assert.ok(Math.abs(ref.displacement(0)-1) < .001);
  assert.ok(Math.abs(ref.period-1.084) < .002);
  const signal = Array.from({ length: Math.ceil(3*ref.period/dt)+1 }, (_,i) => ref.displacement(i*dt));
  assert.ok(measure(signal,ref).pass);
  assert.equal(periods(signal.map(x => x*.05)).length,0);
  assert.equal(measure(signal.map(x => x*.5),ref).pass,false);
  assert.equal(measure(signal.map((_,i) => Math.cos(4*Math.PI*i*dt/ref.period)),ref).pass,false);
});

test('small tilt release under sustained acceleration compared with free-surface modes', () => {
  const cases = [[.05,96],[.1,96],[.35,96],[.35,192],[.7,96]];
  const progress = new Checkpoints(cases.length,'tanks');
  let rejected = 0, count = 0;
  for (const [fill,resolution] of cases) {
    const volume = fuelVolume(bore,length,fill,resolution), h = length*fill;
    if (fill === .35 && resolution === 96) {
      const rest = release(volume,h,9.81,0,180);
      assert.ok(rest.x.every(x => x === 0));
      assert.ok(rest.below < .014);
      console.log('Maximum drop below level centre at rest (m)',rest.below);
    }
    const inputs = [[.04,9.81]];
    if (fill === .35) inputs.push([.02,9.81],[.04,9.81/4]);
    for (const [slope,g] of inputs) {
      const ref = reference(h,g), ticks = Math.ceil(3*ref.period/dt);
      const run = release(volume,h,g,slope,ticks);
      assert.deepEqual(release(volume,h,g,slope,ticks),run);
      const result = measure(run.x.map(x => x/run.x[0]),ref);
      const control = measure(pendulum(h,g,ticks),ref);
      // Even with exact contact, a translating point on the smooth
      // boundary y=h/2+2h*x²/R² has a different restoring acceleration.
      const smooth = 2*Math.PI/Math.sqrt(4*g*h/bore**2);
      console.log(JSON.stringify({fill,resolution,slope,g,expected:ref.period,smooth,below:run.below,...result,control}));
      assert.ok(control.pass && control.rms < .02);
      count++;
      if (!result.pass) rejected++;
      // Bound regressions in a rejected model without requiring failure.
      assert.ok(result.first && result.first/ref.period > .2 && result.first/ref.period < 1.05);
      assert.ok(result.rms < .86 && run.below < .014*g/9.81);
    }
    progress.next(fill+' at '+resolution);
  }
  console.log('Volume cases rejected by period or waveform:',rejected,'of',count);
});
