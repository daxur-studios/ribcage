/**
 * Plan 015, phase 15.6: the render origin. The rule that picks it from the camera target; the core's
 * render read taking it off in 64 bits before the 32-bit cast (through `World` and across `SimHost`), with
 * the state and its hash untouched; the water shader's 32-bit copy packed for it still matching the core
 * far from the world origin; and the contact lines drawn relative to it.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { contactLines } from '../src/collision-page.ts';
import { CommandBatch } from '../src/commands.ts';
import { Core, type CraftPairView } from '../src/core.ts';
import { RENDER_ORIGIN_SNAP, relativeTo, RenderOrigin, renderOriginFor } from '../src/render-origin.ts';
import { SimHost } from '../src/sim-host.ts';
import { debrisAt, debrisAtF32 } from '../src/effects/debris.ts';
import { dustAt, dustAtF32 } from '../src/effects/dust.ts';
import * as skin from '../src/skin.ts';
import { packSea, surfaceF32 } from '../src/water-f32.ts';
import { addSea, SEA, seaWater } from '../src/water-scenes.ts';
import { World, type Snapshot } from '../src/world.ts';

const WASM = new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));

test('the origin is zero near the world origin and a multiple of 512 m elsewhere', () => {
  assert.equal(RENDER_ORIGIN_SNAP, 512);
  assert.deepEqual(renderOriginFor([0, 0, 0]), [0, 0, 0]);
  assert.deepEqual(renderOriginFor([512, -512, 511.9]), [0, 0, 0]);
  assert.deepEqual(renderOriginFor([512.5, 3, -7]), [512, 0, 0]);
  assert.deepEqual(renderOriginFor([1000, 3, -7]), [1024, 0, 0]);
  assert.deepEqual(renderOriginFor([1e6 + 0.37, 12, -2.5e6]), [999936, 0, -2500096]);
  assert.deepEqual(renderOriginFor([Number.NaN, 0, 0]), [0, 0, 0]);
  for (const v of renderOriginFor([123456789.1, -98765.4, 5e5])) {
    assert.equal(Math.abs(v % RENDER_ORIGIN_SNAP), 0);
  }
});

test('the origin follows a target given relative to it, and reports exact shifts', () => {
  const o = new RenderOrigin();
  assert.equal(o.update([10, 2, -30]), null);
  assert.deepEqual(o.update([5000, 0, 0]), [5120, 0, 0]);
  assert.deepEqual(o.origin, [5120, 0, 0]);
  // The target is now relative: 5000 - 5120 = -120 stays put.
  assert.equal(o.update([-120, 0, 0]), null);
  // Back near the world origin: the origin returns to zero.
  assert.deepEqual(o.update([-5120 + 3, 0, 0]), [-5120, 0, 0]);
  assert.deepEqual(o.origin, [0, 0, 0]);
});

test('the render read takes the origin off in 64 bits and leaves the state and hash alone', async () => {
  const core = await Core.load(WASM);
  const w = new World(core);
  const b = new CommandBatch();
  const far = 1e6 + 0.1234567;
  b.addNode(far, 2.25, -far, 1, 0.1);
  b.addNode(3.5, 1, -0.75, 1, 0.1);
  assert.equal(w.apply(b).rejected, 0);
  const hash = w.stateHash;
  const p = w.positions();
  const o = renderOriginFor([p[0]!, p[1]!, p[2]!]);
  const at = w.snapshot(o).positions;
  assert.equal(w.stateHash, hash);
  assert.deepEqual(Array.from(w.positions()), Array.from(p));
  for (let i = 0; i < p.length; i++) {
    assert.equal(at[i], Math.fround(p[i]! - o[i % 3]!));
  }
  // The far node, within 2,048 m of the origin, is drawn within 0.1 mm (K5).
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(at[i]! - (p[i]! - o[i]!)) < 1e-4);
  // The plain cast at this distance is off by more than a millimetre.
  assert.ok(Math.abs(Math.fround(far) - far) > 1e-3);
  // No origin is the world origin: what ABI 30 wrote.
  const plain = w.snapshot().positions;
  for (let i = 0; i < p.length; i++) assert.equal(plain[i], Math.fround(p[i]!));

  // The same read across the simulation host, by name with the origin as its argument.
  const host = new SimHost(await Core.load(WASM));
  await host.call('apply', [b.bytes]);
  const [snap, h] = (await host.call('reads', [[['snapshot', o], ['stateHash']]])) as [Snapshot, bigint];
  assert.equal(h, hash);
  assert.deepEqual(Array.from(snap.positions), Array.from(at));
  w.free();
});

test('the 32-bit water packed for a far origin matches the core at the world point', async () => {
  const core = await Core.load(WASM);
  const w = new World(core);
  const b = new CommandBatch();
  addSea(b, SEA);
  assert.equal(w.apply(b).rejected, 0);
  const water = seaWater(SEA);
  // At the world origin the packed sea is exactly what it was without one.
  for (const step of [0, 77, 1234.5]) {
    const a = packSea(water, step);
    const z = packSea(water, step, [0, 0, 0]);
    assert.equal(z.level, a.level);
    assert.deepEqual(Array.from(z.waves), Array.from(a.waves));
  }
  for (let s = 0; s < 321; s++) w.step();
  const step = Number(w.stepCount);
  let worst = 0;
  for (const centre of [[1.5e3, 0, -2e3], [1e5 + 7.7, 0, 3e4], [1e6 + 0.3, 0, -1e6 - 0.6]] as const) {
    const o = renderOriginFor(centre);
    const sea = packSea(water, step, o);
    for (let i = -6; i <= 6; i++) {
      for (let j = -6; j <= 6; j++) {
        const x = centre[0] + i * 9.3;
        const z = centre[2] + j * 7.1;
        const g = surfaceF32(sea, x - o[0], z - o[2]);
        const c = w.waterSample(x, z);
        worst = Math.max(worst, Math.abs(g.height + o[1] - c.height));
      }
    }
  }
  w.free();
  console.log(`  worst height error far from the world origin ${worst.toExponential(2)} m`);
  assert.ok(worst < 5e-5, `height error ${worst}`);
});

test('contact lines are drawn relative to the origin', () => {
  const far = 2e6 + 0.123;
  const pairs: CraftPairView = {
    kind: new Uint32Array([0]),
    a: new Uint32Array([0]),
    b: new Uint32Array([1]),
    gap: new Float64Array([0.01]),
    pa: new Float64Array([far, 1.5, -far]),
    pb: new Float64Array([far + 0.02, 1.5, -far]),
  };
  const o = renderOriginFor([far, 0, -far]);
  const l = contactLines(pairs, 4096, o);
  const rel = relativeTo(pairs.pa, o);
  for (let k = 0; k < 3; k++) assert.equal(l.positions[k], Math.fround(rel[k]!));
  assert.ok(Math.abs(l.positions[3]! - l.positions[0]! - 0.02) < 1e-5);
  // With no origin the lines are what they were.
  const plain = contactLines(pairs);
  assert.equal(plain.positions[0], Math.fround(far));
});

/** Worst 32-bit skin position error for a deformed unit cube moved by `d` (relative to the origin). */
function skinError(d: readonly number[]): number {
  const rest: number[] = [];
  for (let k = 0; k < 8; k++) rest.push(k & 1 ? 1 : 0, k & 2 ? 1 : 0, k & 4 ? 1 : 0);
  const cells = [{ tets: [[0, 1, 2, 4], [7, 6, 5, 3], [1, 0, 3, 5], [2, 3, 0, 6], [4, 5, 6, 0], [3, 2, 1, 7], [5, 4, 7, 1], [6, 7, 4, 2]] }];
  const pos: number[] = [];
  const nrm: number[] = [];
  for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
    const u = 0.05 + i * 0.18;
    const v = 0.05 + j * 0.18;
    pos.push(u, v, 1, u, 1, v, 1, u, v);
    nrm.push(0, 0, 1, 0, 1, 0, 1, 0, 0);
  }
  const count = pos.length / 3;
  const b = skin.bindMesh(rest, cells as never, pos, nrm, new Uint32Array(count));
  const moved = rest.map((x, i) => x + 0.02 * Math.sin(i * 1.7) + d[i % 3]!);
  const p64 = new Float64Array(count * 3);
  skin.skinMesh(b, moved, p64, new Float64Array(count * 3));
  const tex = new Float32Array(skin.NODE_TEXTURE_WIDTH * 4);
  skin.packNodeTexture(moved, tex);
  const attrs = skin.skinAttributes(b);
  const o = new Float64Array(6);
  let worst = 0;
  for (let v = 0; v < count; v++) {
    skin.shadeVertexF32(tex, attrs, v, o);
    for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(o[k]! - p64[v * 3 + k]!));
  }
  return worst;
}

test('effects and skin near the camera are drawn within 0.1 mm at every distance (Plan 025, 25.2)', () => {
  // Camera targets at the worst spots of the rule (just inside and outside the zero zone on every
  // axis, half a snap from a rounded origin) and at 1, 10, 100 and 1,000 km; effects spawn within a
  // few tens of metres of the target, as the follow camera sees them.
  const h = RENDER_ORIGIN_SNAP / 2 - 0.01;
  const targets: [number, number, number][] = [
    [511.9, 511.9, -511.9], [512.1, 300, 512.1], [1000, 2, -3], [1e3 + h, h, -1e3 - h],
    [1e4 + 3.7, 1.9, -2.3], [1e5, 4, 1e5], [1e6 + 3.7, 1.9, -1e6 - 2.3], [-1e6 + h, -h, 1e6 - h],
  ];
  let debris = 0;
  let dust = 0;
  let skinWorst = 0;
  const o64 = new Float64Array(3);
  const o32 = new Float64Array(3);
  for (const t of targets) {
    const o = renderOriginFor(t);
    for (let k = 0; k < 50; k++) {
      const p0 = [t[0] + 3.1 + k * 0.7, t[1] + 2.3, t[2] - 1.7 + k * 0.3];
      const rel = [p0[0]! - o[0], p0[1]! - o[1], p0[2]! - o[2]];
      const v0 = [1.3 - k * 0.05, 4.2, -0.8 + k * 0.03];
      for (let age = 0; age < 3; age += 0.05) {
        debrisAt(p0, v0, age, 2.5, o64);
        debrisAtF32(rel, v0, age, 2.5, o32);
        for (let q = 0; q < 3; q++) debris = Math.max(debris, Math.abs(o32[q]! - (o64[q]! - o[q]!)));
        if (dustAt({ p0, v0, end: 1.4 }, age, o64) && dustAtF32({ p0: rel, v0, end: 1.4 }, age, o32)) {
          for (let q = 0; q < 3; q++) dust = Math.max(dust, Math.abs(o32[q]! - (o64[q]! - o[q]!)));
        }
      }
    }
    skinWorst = Math.max(skinWorst, skinError([t[0] - o[0], t[1] - o[1], t[2] - o[2]]));
  }
  assert.ok(debris < 1e-4, `debris ${debris}`);
  assert.ok(dust < 1e-4, `dust ${dust}`);
  assert.ok(skinWorst < 1e-4, `skin ${skinWorst}`);
  console.log(`drawn error near the camera: debris ${debris.toExponential(2)} dust ${dust.toExponential(2)} skin ${skinWorst.toExponential(2)} m`);
});
