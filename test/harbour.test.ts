import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { Harbour, type Trial } from '../src/harbour-scene.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

function run(mode: Trial, strength: number) {
  const h = new Harbour(core,mode,strength);
  try {
    let peak = 0, early = 0, wave = 0;
    const roofs = h.bodies.filter(b => b.kind === 'roof');
    const cars = h.bodies.filter(b => b.kind === 'car');
    for (let i = 0; i < 720; i++) {
      h.step();
      for (const car of cars) peak = Math.max(peak,h.centreOf(car)[1]);
      if (i === 179) early = h.lost;
      if (mode === 'Storm') wave = Math.max(wave,h.world.waterSample(0,-20).height+1.4);
      if (mode === 'Sailboat') assert.ok(h.p[25] > .5 && h.p[37] < -.5);
    }
    assert.ok(h.p.every(Number.isFinite));
    for (const r of roofs.filter(r => r.reinforced)) assert.ok(r.ties.every(i => !h.broken.has(i)));
    const moved = cars.map(c => Math.abs(h.centreOf(c)[0]-c.origin[0]));
    return {peak,early,wave,moved,lost:h.lost,broken:h.broken.size,pos:h.centreOf(h.bodies[0]),hash:h.world.stateHash};
  } finally { h.world.free(); }
}

test('calm and weak passes leave every fixing intact', () => {
  for (const mode of ['Tornado','Storm'] as const) for (const s of [0,.2]) {
    const result = run(mode,s);
    assert.equal(result.broken,0);
    assert.ok(result.moved.every(x => x < .1));
  }
});

test('the moving vortex breaks ties in sequence, lofts cars and repeats', () => {
  const a = run('Tornado',1);
  assert.ok(a.early > 0 && a.early < 8 && a.lost === 8);
  assert.ok(a.peak > 3 && a.moved.every(x => x > 2));
  assert.deepEqual(run('Tornado',1),a);
});

test('coastal gusts pull roofs off while prescribed waves pass the shore', () => {
  const a = run('Storm',1);
  assert.ok(a.lost > 0 && a.wave > .5 && a.moved.some(x => x > 1));
});

test('the sealed boat crosses the wind and stays afloat without a motor', () => {
  assert.ok(Math.abs(run('Sailboat',0).pos[0]) < .05);
  const [x,y,z] = run('Sailboat',1).pos;
  assert.ok(x > 15 && Math.abs(z) < x/2 && y > 0);
});

test('the envelope rises in still air and drifts in wind', () => {
  const [x,y] = run('Airship',0).pos;
  assert.ok(Math.abs(x) < .01 && y > 30);
  const [east,height] = run('Airship',1).pos;
  assert.ok(east > 40 && height > 30);
});
