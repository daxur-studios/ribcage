import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, COMMAND_BYTES } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { roverFixture } from "../src/ground-scenes.ts";
import { decodeRecording } from "../src/recording.ts";
import { SAND } from "../src/surface.ts";
import { World } from "../src/world.ts";

// Plan 008, phase 8.1. The 16-hopper scene of core/tests/threads.rs, built from the same bytes:
// natively it gives this hash on 1, 2 and 8 threads and with the island tasks reversed and
// permuted; here (WebAssembly, one thread) it must give the same.
const HOPPERS_HASH = 0x4e99db58a2cae94en;
const HOPPER_STEPS = 600;

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const RIGID_FIXTURE = new URL("./fixtures/hard-landing-rigid.rcrd", import.meta.url);
const NONE = 0xffffffff;
const SPOTS = [-12, -4, 4, 12];

/** One 64-byte record per command of list 0 of the rigid hard landing. */
function craftRecords(): Uint8Array[] {
  const list = decodeRecording(new Uint8Array(readFileSync(RIGID_FIXTURE))).lists[0]!;
  const out: Uint8Array[] = [];
  for (let o = 0; o < list.byteLength; o += COMMAND_BYTES) out.push(list.slice(o, o + COMMAND_BYTES));
  return out;
}

/** The scene: flat sand ground with a deform grid, 16 copies of the craft, air, sleeping. */
function hopperScene(): CommandBatch {
  const all = craftRecords();
  const kind = (r: Uint8Array) => new DataView(r.buffer, r.byteOffset).getUint32(0, true);
  const craft = all.filter((r) => ![7, 8, 17, 19].includes(kind(r)));
  const air = all.find((r) => kind(r) === 19)!;
  const count = (k: number) => craft.filter((r) => kind(r) === k).length;
  const [nodes, segments, elements] = [count(1), count(11), count(20)];

  const ground = new CommandBatch();
  ground.setTerrain(65, 65, -16, -16, 0.5, 0.8);
  ground.setSurface(1, SAND.kp, SAND.cp, SAND.friction, SAND.bearing, SAND.maxDepth);
  ground.allSurfaceCells(new Array<number>(64 * 64).fill(1));
  ground.setDeformGrid(-16, -16);

  const parts: Uint8Array[] = [ground.bytes];
  for (let k = 0; k < 16; k++) {
    const [x, z, lift] = [SPOTS[k % 4]!, SPOTS[Math.floor(k / 4)]!, 1 + 0.25 * k];
    const node = (i: number) => (i === NONE ? NONE : i + k * nodes);
    const seg = (i: number) => (i === NONE ? NONE : i + k * segments);
    const el = (i: number) => i + k * elements;
    for (const src of craft) {
      const r = src.slice();
      const v = new DataView(r.buffer);
      const [a, b] = [v.getUint32(4, true), v.getUint32(8, true)];
      const f = (i: number) => 16 + 8 * i;
      switch (kind(r)) {
        case 1:
          v.setFloat64(f(0), v.getFloat64(f(0), true) + x, true);
          v.setFloat64(f(1), v.getFloat64(f(1), true) + lift, true);
          v.setFloat64(f(2), v.getFloat64(f(2), true) + z, true);
          break;
        case 2:
        case 9:
          v.setUint32(4, node(a), true);
          v.setUint32(8, node(b), true);
          break;
        case 11:
          v.setUint32(4, seg(a), true);
          break;
        case 12:
          v.setUint32(4, node(a), true);
          v.setUint32(8, seg(b), true);
          break;
        case 13:
          v.setUint32(4, seg(a), true);
          v.setUint32(8, seg(b), true);
          break;
        case 20:
          break;
        case 21:
          v.setUint32(4, el(a), true);
          v.setUint32(8, node(b), true);
          break;
        case 22:
          v.setUint32(4, el(a), true);
          v.setUint32(8, node(b), true);
          for (let i = 0; i < 3; i++) v.setFloat64(f(i), node(v.getFloat64(f(i), true)), true);
          break;
        default:
          throw new Error(`the hopper craft has a command kind ${kind(r)} this scene does not copy`);
      }
      parts.push(r);
    }
  }
  const tail = new CommandBatch();
  tail.setSleeping(true);
  parts.push(air, tail.bytes);

  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of parts) {
    bytes.set(p, o);
    o += p.byteLength;
  }
  return CommandBatch.fromBytes(bytes);
}

test("the 16-hopper scene gives the native hash for every thread count in WebAssembly", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const world = new World(core);
  assert.equal(world.apply(hopperScene()).rejected, 0, "a scene command was rejected");
  for (let s = 0; s < HOPPER_STEPS; s++) world.step();
  assert.equal(world.stateHash, HOPPERS_HASH);
});

// Phase 8.2. core/tests/threads.rs drives two copies of the milestone 7 rover through one patch of
// mud from this file; it must stay the rover the ground scenes build.
test("the rover fixture is the ground scenes' rover", () => {
  const file = readFileSync(new URL("./fixtures/rover.cmds", import.meta.url));
  assert.deepEqual(Buffer.from(roverFixture()), file, "run node scripts/rover-fixture.mjs");
});

// Phase 8.6. The join-and-separate scene of core/tests/threads.rs: four rovers on flat rock, every
// node and beam flagged for craft contact, driven into each other in pairs from step 120 and backed
// apart from step 360. Natively it gives this hash on 1, 2 and 8 threads and every task order.
const JOIN_HASH = 0x2e22d08c4d365da4n;
const JOIN_STEPS = 1200;
const JOIN_SETTLE = 120;
const JOIN_BACK = 360;
const JOIN_AT: [number, number][] = [[-2.5, 3], [2.5, 3], [-2.7, -3], [2.7, -3]];
const ROVER_DRIVE = 4;

function joinScene(): { setup: CommandBatch; go: CommandBatch; back: CommandBatch } {
  const fixture = roverFixture();
  const all: Uint8Array[] = [];
  for (let o = 0; o < fixture.byteLength; o += COMMAND_BYTES) all.push(fixture.slice(o, o + COMMAND_BYTES));
  const kind = (r: Uint8Array) => new DataView(r.buffer, r.byteOffset).getUint32(0, true);
  const count = (k: number) => all.filter((r) => kind(r) === k).length;
  const [nodes, segments, joints] = [count(1), count(11), count(15)];
  const ground = new CommandBatch();
  ground.setTerrain(65, 65, -16, -16, 0.5, 0.8);
  const setup: Uint8Array[] = [ground.bytes];
  const go: Uint8Array[] = [];
  const back: Uint8Array[] = [];
  JOIN_AT.forEach(([x, z], k) => {
    const node = (i: number) => (i === NONE ? NONE : i + k * nodes);
    const seg = (i: number) => (i === NONE ? NONE : i + k * segments);
    const toward = k % 2 === 0 ? 1 : -1;
    all.forEach((src, n) => {
      const r = src.slice();
      const v = new DataView(r.buffer);
      const [a, b] = [v.getUint32(4, true), v.getUint32(8, true)];
      const f = (i: number) => 16 + 8 * i;
      switch (kind(r)) {
        case 1:
          v.setFloat64(f(0), v.getFloat64(f(0), true) + x, true);
          v.setFloat64(f(2), v.getFloat64(f(2), true) + z, true);
          break;
        case 2:
        case 15:
          v.setUint32(4, node(a), true);
          v.setUint32(8, node(b), true);
          if (kind(r) === 15) for (let i = 0; i < 4; i++) v.setFloat64(f(i), node(v.getFloat64(f(i), true)), true);
          break;
        case 11:
          v.setUint32(4, seg(a), true);
          break;
        case 12:
          v.setUint32(4, node(a), true);
          v.setUint32(8, seg(b), true);
          break;
        case 13:
          v.setUint32(4, seg(a), true);
          v.setUint32(8, seg(b), true);
          break;
        case 16:
          v.setUint32(4, a + k * joints, true);
          break;
        default:
          throw new Error(`the rover has a command kind ${kind(r)} this scene does not copy`);
      }
      if (n < all.length - ROVER_DRIVE) {
        setup.push(r);
      } else {
        const [g, h] = [r.slice(), r.slice()];
        const speed = v.getFloat64(f(0), true);
        new DataView(g.buffer).setFloat64(f(0), speed * toward, true);
        new DataView(h.buffer).setFloat64(f(0), -speed * toward, true);
        go.push(g);
        back.push(h);
      }
    });
  });
  const flags = new CommandBatch();
  flags.allCollide("nodes", new Array<boolean>(4 * nodes).fill(true));
  flags.allCollide("beams", new Array<boolean>(4 * count(2)).fill(true));
  setup.push(flags.bytes);
  const join = (parts: Uint8Array[]) => {
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
    let o = 0;
    for (const p of parts) {
      bytes.set(p, o);
      o += p.byteLength;
    }
    return CommandBatch.fromBytes(bytes);
  };
  return { setup: join(setup), go: join(go), back: join(back) };
}

test("rovers that join and separate give the native hash in WebAssembly", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const world = new World(core);
  const { setup, go, back } = joinScene();
  assert.equal(world.apply(setup).rejected, 0, "a scene command was rejected");
  for (let s = 0; s < JOIN_STEPS; s++) {
    if (s === JOIN_SETTLE) assert.equal(world.apply(go).rejected, 0);
    if (s === JOIN_BACK) assert.equal(world.apply(back).rejected, 0);
    world.step();
  }
  assert.equal(world.stateHash, JOIN_HASH);
});
