import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, COMMAND_BYTES } from "../src/commands.ts";
import { Core } from "../src/core.ts";

// Plan 013, phase 13.4. core/tests/structural_damping.rs builds this scene natively (the rover
// driving on rock from its fixture, a 4-bay box truss dropped beside it, every node damped at 2.0)
// and pins its hash after 600 steps on 1, 2 and 8 threads; WebAssembly must give the same.
const DAMPED_ROVER_TRUSS_600 = 0x919a51a6ad23489an;
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const ROVER = new Uint8Array(readFileSync(new URL("./fixtures/rover.cmds", import.meta.url)));

/** The box truss of structural_damping.rs: `bays` bays of 1 m, a 1 m square section, from `at`. */
function truss(batch: CommandBatch, base: number, at: [number, number, number], bays: number, invMass: number, compliance: number): number {
  const corner = (k: number, c: number): [number, number, number] => [at[0] + k * 1, at[1] + (c & 1) * 1, at[2] + (c >> 1) * 1];
  for (let k = 0; k <= bays; k++) {
    for (let c = 0; c < 4; c++) batch.addNode(...corner(k, c), invMass, 0.05);
  }
  const id = (k: number, c: number) => base + 4 * k + c;
  const beam = (ka: number, ca: number, kb: number, cb: number) => {
    const [p, q] = [corner(ka, ca), corner(kb, cb)];
    const [x, y, z] = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
    const rest = Math.sqrt(x * x + y * y + z * z);
    batch.addBeam(id(ka, ca), id(kb, cb), { rest, compliance, damping: 0, yieldStrain: 1, breakStrain: 2 });
  };
  const ring: [number, number][] = [[0, 1], [1, 3], [3, 2], [2, 0]];
  for (let k = 0; k <= bays; k++) {
    for (const [a, b] of ring) beam(k, a, k, b);
    beam(k, 0, k, 3);
    if (k < bays) {
      for (let c = 0; c < 4; c++) beam(k, c, k + 1, c);
      for (const [a, b] of ring) beam(k, a, k + 1, b);
    }
  }
  return 4 * (bays + 1);
}

test("a damped rover and truss give the native hash in WebAssembly", async () => {
  let roverNodes = 0;
  for (let o = 0; o < ROVER.byteLength; o += COMMAND_BYTES) {
    if (new DataView(ROVER.buffer, ROVER.byteOffset + o, COMMAND_BYTES).getUint32(0, true) === 1) roverNodes++;
  }
  const rock = new CommandBatch();
  rock.setTerrain(65, 65, -16, -16, 0.5, 0.8);
  const rest = new CommandBatch();
  const trussNodes = truss(rest, roverNodes, [0, 1, 4], 4, 0.2, 1e-6);
  rest.setStructDamp(0, roverNodes + trussNodes, 2.0);
  const parts = [rock.bytes, ROVER, rest.bytes];
  const all = new Uint8Array(parts.reduce((s, r) => s + r.byteLength, 0));
  parts.reduce((o, r) => (all.set(r, o), o + r.byteLength), 0);

  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const h = core.hostNew();
  assert.equal(core.applyCommands(h, CommandBatch.fromBytes(all)).rejected, 0, "a scene command was rejected");
  for (let s = 0; s < 600; s++) core.step(h);
  assert.equal(core.stateHash(h), DAMPED_ROVER_TRUSS_600);
});

test("a rate below zero or past the last node is rejected", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const h = core.hostNew();
  const b = new CommandBatch();
  b.addNode(0, 1, 0, 1, 0.05);
  b.setStructDamp(0, 1, -1);
  b.setStructDamp(0, 2, 1);
  b.setStructDamp(0, 0, 1);
  b.setStructDamp(0, 1, 1);
  assert.equal(core.applyCommands(h, b).rejected, 3);
});
