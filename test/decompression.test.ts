import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { Decompression, initial, thickness, type Setup } from '../web/decompression-sim.ts';
import { HZ } from '../web/pressure-sim.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

function run(changes: Partial<Setup>, ticks = 60) {
  const s = new Decompression(core, {...initial,...changes});
  const start = s.positions;
  let lost = 0, peak = 0, maxTorsoTravel = 0;
  const contacts = new Set<number>();
  try {
    assert.equal(s.seated, s.setup.strapped);
    const hip = 3*s.walker.torso[0];
    const held = s.setup.strapped ? [s.walker.head,...s.walker.hands,...s.walker.feet] : [];
    const distance = (p: Float64Array, a: number, q: Float64Array, b: number) =>
      Math.hypot(p[a]-q[b], p[a+1]-q[b+1], p[a+2]-q[b+2]);
    for (let i=0; i<ticks; i++) {
      const pressure = s.gas.pressure;
      s.tick();
      assert.ok(s.positions.every(Number.isFinite));
      for (const n of held) {
        const reach = distance(s.positions,3*n,s.positions,hip);
        assert.ok(Math.abs(reach-distance(start,3*n,start,hip)) < 1e-6,
          `seated node ${n} moved relative to torso at tick ${i+1}`);
        assert.ok(distance(s.positions,3*n,start,3*n) < 0.001,
          `seat rocked at node ${n} at tick ${i+1}`);
      }
      assert.ok(s.gas.pressure <= pressure+1e-6 && s.gas.pressure >= s.setup.outside-1e-6);
      lost += s.flow/HZ;
      assert.ok(Math.abs(lost+s.gas.kg-100_000*24/(287*293)) < 1e-8);
      assert.ok(s.impulse <= s.jetImpulse+1e-8);
      peak = Math.max(peak,Math.abs(s.speed));
      const pairs = s.world.craftPairs();
      pairs.kind.forEach((kind,j) => {
        if (kind === 1 && pairs.gap[j] <= 0.002) contacts.add(pairs.a[j]);
      });
      for (const n of s.walker.torso) {
        maxTorsoTravel = Math.max(maxTorsoTravel,Math.abs(s.positions[3*n+2]-start[3*n+2]));
      }
    }
    return { hash: s.world.stateHash, peak, maxTorsoTravel, contacts, lost,
      pressure: s.gas.pressure, area: s.breach.area, contact: s.contactAt, clear: s.clearAt,
      walker: s.walker, nodes: s.positions.slice(0,3*s.walker.nodeCount) };
  } finally {
    s.world.free();
  }
}

test('the hatch passes the articulated human and repeats from reset', () => {
  const r = run({});
  assert.equal(r.contact,0);
  assert.ok(r.clear > 0 && r.clear <= 30);
  assert.ok(r.peak > 2);
  assert.ok(r.nodes.every((x,i) => i%3 !== 2 || x > thickness));
  assert.deepEqual(run({}),r);
});

test('hands and torso hit the window frame and restrict the leak', () => {
  const free = run({opening:'window'}), held = run({opening:'window',strapped:true});
  assert.ok(free.walker.hands.every(n => free.contacts.has(n)));
  assert.ok(free.walker.torso.some(n => free.contacts.has(n)));
  assert.ok(free.contact > 0 && free.contact < 30);
  assert.equal(free.clear,0);
  assert.ok(free.area < held.area*0.3 && free.pressure > held.pressure+10_000);
  assert.ok(free.walker.torso.every(n => free.nodes[3*n+2] < 0));
  assert.deepEqual(run({opening:'window'}),free);
});

test('the actual seat holds the whole human during and after the hatch flow', () => {
  const held = run({strapped:true}, 3*HZ);
  assert.equal(held.clear,0);
  assert.ok(held.maxTorsoTravel < 0.001);
  assert.ok(held.lost > 20);
});

test('distance and equal pressure suppress movement, vacuum still ejects', () => {
  const far = run({distance:3}), equal = run({outside:100_000});
  assert.equal(far.clear,0);
  assert.ok(far.peak < 0.01 && far.lost > 20);
  assert.equal(equal.lost,0);
  assert.ok(equal.maxTorsoTravel < 1e-6);
  assert.ok(run({outside:0}).clear > 0);
});
