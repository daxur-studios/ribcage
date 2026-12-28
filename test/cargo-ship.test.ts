/** The cargo ship: it stays whole until hit, burns some of what it loses in air and none without, and loses track of no kilogram. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { BAYS, CargoShip, LOAD, STRUCK, joint, type Material, type World } from '../src/cargo-ship.ts';
import { Core } from '../src/core.ts';
import { heartbeat } from './progress.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const MATERIALS: readonly Material[] = [0, 1, 2];
const run = (s: CargoShip, seconds: number): void => { for (let i = 0; i < seconds / s.dt; i++) { s.step(); heartbeat(s.time); } };
const held = (s: CargoShip): void => {
  for (const m of MATERIALS) {
    const q = s.share(m), total = q.aboard + q.flying + q.ground + q.burnt + q.gone;
    assert.ok(Math.abs(total / LOAD[m]! - 1) < 1e-9, `material ${m} at ${s.time.toFixed(0)} s: ${total} from ${LOAD[m]}`);
  }
};

test('nothing moves before the hit, and then only what is in the holds that are hit', () => {
  const s = new CargoShip(core);
  try {
    run(s, 8);
    assert.equal(s.crash.brokenCount, 0);
    assert.equal(s.flying, 0);
    assert.equal(s.inside.loose, 0);
    held(s);
    s.strike();
    run(s, 6);
    held(s);
    const struck = new Set<number>(STRUCK);
    for (let i = 0; i < BAYS; i++) {
      assert.equal(s.inside.pressure(i) < 5000, struck.has(i), `hold ${i}: ${s.inside.pressure(i)} Pa`);
      assert.equal(s.inside.things.some(t => t.room === i && t.loose), struck.has(i), `hold ${i}`);
    }
    // The three open sides face 22, 67 and 112 degrees from straight up. Whatever is out has passed one of them.
    const { pos: p } = s.crash;
    let out = 0;
    for (let k = 0; k < s.flying; k++) if (s.closed[k]) {
      out++;
      const y = s.at[k * 3 + 1]! - (p[joint(6, 0) * 3 + 1]! + p[joint(6, 4) * 3 + 1]!) / 2, z = s.at[k * 3 + 2]! - (p[joint(6, 0) * 3 + 2]! + p[joint(6, 4) * 3 + 2]!) / 2;
      const past = Math.max(...[1, 3, 5].map(k => y * Math.cos(k * Math.PI / 8) + z * Math.sin(k * Math.PI / 8)));
      assert.ok(past > 25, `a container came out the wrong side, at ${y.toFixed(0)}, ${z.toFixed(0)}`);
    }
    assert.ok(out >= 3, `${out} containers are out`);
  } finally { s.dispose(); }
});

/** Hits the ship two seconds in, then follows it down. */
function fall(world: World, seconds: number): CargoShip {
  const s = new CargoShip(core, { world });
  run(s, 2);
  s.strike();
  for (let t = 20; t <= seconds; t += 20) { run(s, 20); held(s); }
  return s;
}

test('through air, small pieces burn and the rest joins the ground', () => {
  const s = fall('planet', 400);
  try {
    const burnt = MATERIALS.reduce<number>((a, m) => a + s.share(m).burnt, 0), all = LOAD.reduce((a, v) => a + v, 0);
    assert.ok(burnt > 0.01 * all && burnt < 0.6 * all, `${burnt / all} burnt`);
    for (const m of MATERIALS) assert.ok(s.share(m).ground > 0.6 * LOAD[m]!, `material ${m}: ${s.share(m).ground / LOAD[m]!} landed, ${s.share(m).gone / LOAD[m]!} lost off the map`);
    // Spread over kilometres the rise is millimetres, so count its volume.
    const added = s.crash.ground!.reduce((a, h) => a + h, 0) * s.crash.heap.cell ** 2;
    assert.ok(added > 3000, `the ground grew by ${added.toFixed(0)} m³`);
  } finally { s.dispose(); }
});

test('with no air nothing burns, and the same fall happens twice', () => {
  const once = (seconds: number): [bigint, number] => {
    const s = fall('moon', seconds);
    try {
      for (const m of MATERIALS) assert.equal(s.share(m).burnt, 0);
      if (seconds > 150) for (const m of MATERIALS) assert.ok(s.share(m).ground > 0.95 * LOAD[m]!, `material ${m}: ${s.share(m).ground / LOAD[m]!}`);
      return [s.crash.world.stateHash, s.flying];
    } finally { s.dispose(); }
  };
  once(200);
  assert.deepEqual(once(60), once(60));
});
