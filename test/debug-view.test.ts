import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BufferAttribute, Scene } from "three";
import { Core, DEBUG } from "../src/core.ts";
import { createDebugView } from "../src/debug-view.ts";
import { decodeRecording, Player } from "../src/recording.ts";
import { World } from "../src/world.ts";

// Plan 026, phase 26.2: the Three.js adapter draws the core's debug records, folds in the effects
// lines, skips the core at mask 0 and allocates nothing per frame after warm-up.
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);

async function playing(): Promise<{ core: Core; world: World; player: Player }> {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const world = new World(core);
  const rec = decodeRecording(new Uint8Array(readFileSync(new URL("./fixtures/mech-unit.rcrd", import.meta.url))));
  const player = new Player(world, rec);
  player.start();
  return { core, world, player };
}

test("mask 0 hides the mesh and never calls writeDebug", async () => {
  const { core, world } = await playing();
  try {
    let calls = 0;
    const spy = { host: world.host, core: { writeDebugView: (...a: Parameters<Core["writeDebugView"]>) => (calls++, core.writeDebugView(...a)) } };
    const view = createDebugView(new Scene(), spy);
    view.update();
    assert.equal(calls, 0);
    assert.equal(view.mesh.visible, false);
    view.setMask(DEBUG.effects); // host-side only: still no core call
    view.update();
    assert.equal(calls, 0);
    view.setMask(DEBUG.colliders | DEBUG.joints);
    view.update();
    assert.equal(calls, 1);
    assert.ok(view.segments > 0 && view.mesh.visible);
    view.setMask(0);
    view.update(); // one call to tell the core to stop keeping forces
    view.update();
    view.update();
    assert.equal(calls, 2);
    assert.equal(view.segments, 0);
    assert.equal(view.mesh.visible, false);
    view.dispose();
  } finally {
    world.free();
  }
});

test("no allocation per frame after warm-up, and growth doubles", async () => {
  const { world, player } = await playing();
  try {
    const scene = new Scene();
    const view = createDebugView(scene, world, { initialSegments: 64 });
    view.setMask(DEBUG.core);
    const start = view.capacity;
    for (let i = 0; i < 10; i++) {
      player.advance();
      view.update([0, 0, 0]);
    }
    assert.ok(view.capacity > start, "a small buffer grew");
    assert.equal(view.capacity % start, 0);
    assert.ok(Math.log2(view.capacity / start) % 1 === 0, "capacity only doubles");
    const geometry = view.mesh.geometry;
    const pos = geometry.getAttribute("position") as BufferAttribute;
    const col = geometry.getAttribute("color") as BufferAttribute;
    const posArray = pos.array;
    const colArray = col.array;
    const cap = view.capacity;
    const inst = view.spheres.instanceMatrix;
    const instCol = view.spheres.instanceColor!;
    const instArray = inst.array;
    const instColArray = instCol.array;
    let max = 0;
    let maxSpheres = 0;
    for (let i = 0; i < 120 && !player.done; i++) {
      player.advance();
      view.update([0, 0, 0]);
      max = Math.max(max, view.segments);
      maxSpheres = Math.max(maxSpheres, view.sphereCount);
    }
    assert.ok(maxSpheres > 0, "colliders draw as instanced spheres");
    assert.equal(view.spheres.count, view.sphereCount);
    assert.equal(view.spheres.instanceMatrix, inst, "instance buffers are not replaced after warm-up");
    assert.equal(view.spheres.instanceColor, instCol);
    assert.equal(view.spheres.instanceMatrix.array, instArray);
    assert.equal(view.spheres.instanceColor!.array, instColArray);
    const m = instArray as Float32Array;
    for (let i = 0; i < view.sphereCount; i++) {
      const o = i * 16;
      assert.ok(m[o]! > 0 && m[o]! === m[o + 5] && m[o]! === m[o + 10] && m[o + 15] === 1, "uniform scale, unit w");
      assert.ok(Number.isFinite(m[o + 12]!) && Number.isFinite(m[o + 13]!) && Number.isFinite(m[o + 14]!));
    }
    assert.ok(max > 100, `drew ${max} segments`);
    if (max <= cap) {
      assert.equal(view.capacity, cap);
      assert.equal(geometry.getAttribute("position"), pos);
      assert.equal(geometry.getAttribute("color"), col);
      assert.equal(pos.array, posArray);
      assert.equal(col.array, colArray);
    }
    assert.equal(view.mesh.geometry.drawRange.count, view.segments * 2);
    // Run a second time at the settled size: nothing may be replaced.
    const p2 = geometry.getAttribute("position");
    const a2 = (p2 as BufferAttribute).array;
    for (let i = 0; i < 60; i++) {
      view.update([0, 0, 0]);
    }
    assert.equal(geometry.getAttribute("position"), p2);
    assert.equal((geometry.getAttribute("position") as BufferAttribute).array, a2);
    // Every vertex is finite.
    const a = (geometry.getAttribute("position") as BufferAttribute).array as Float32Array;
    for (let i = 0; i < view.segments * 6; i++) assert.ok(Number.isFinite(a[i]!));
    view.dispose();
    assert.equal(scene.children.length, 0);
  } finally {
    world.free();
  }
});

test("effects lines are drawn for the effects bit, shifted by the origin, with their own colours", async () => {
  const { world } = await playing();
  try {
    const view = createDebugView(new Scene(), world, {
      effects: () => ({ positions: [10, 0, 0, 11, 0, 0], colours: [1, 0, 0, 0, 0, 1] }),
    });
    view.setMask(DEBUG.effects);
    view.update([4, 0, 0]);
    assert.equal(view.segments, 1);
    const p = (view.mesh.geometry.getAttribute("position") as BufferAttribute).array as Float32Array;
    const c = (view.mesh.geometry.getAttribute("color") as BufferAttribute).array as Float32Array;
    assert.deepEqual([...p.subarray(0, 6)], [6, 0, 0, 7, 0, 0]);
    assert.deepEqual([...c.subarray(0, 6)], [1, 0, 0, 0, 0, 1]);
    view.setMask(DEBUG.joints | DEBUG.gravity);
    view.update();
    assert.ok(view.segments > 1, "joints and gravity replace the effects line");
    view.dispose();
  } finally {
    world.free();
  }
});

test("sphere instance buffers double on overflow and then stay put", async () => {
  const { world, player } = await playing();
  try {
    const view = createDebugView(new Scene(), world, { initialSpheres: 4 });
    view.setMask(DEBUG.colliders);
    for (let i = 0; i < 5; i++) {
      player.advance();
      view.update([0, 0, 0]);
    }
    const count = view.sphereCount;
    assert.ok(count > 4, `drew ${count} spheres from a buffer of 4`);
    const buf = view.spheres.instanceMatrix.array;
    assert.equal(buf.length % (4 * 16), 0);
    assert.ok(Math.log2(buf.length / (4 * 16)) % 1 === 0, "capacity only doubles");
    const inst = view.spheres.instanceMatrix;
    for (let i = 0; i < 20; i++) view.update([0, 0, 0]);
    assert.equal(view.spheres.instanceMatrix, inst);
    view.dispose();
  } finally {
    world.free();
  }
});
