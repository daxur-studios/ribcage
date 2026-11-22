import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, COMMAND_BYTES } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { onePartCraft, POD, TANK } from "../src/dock-scenes.ts";
import { loadCraft } from "../src/parts/craft-file.ts";
import { faceOpenings, largestOpening, PROBE_DIAMETER } from "../src/parts/gap.ts";
import type { Part } from "../src/parts/part.ts";
import { PROBE_AIMS, PROBE_WING, wingFixture } from "../src/probe-scenes.ts";

// Plan 008, phase 8.9. core/tests/probe.rs fires the probe (a 0.10 m surface node of 1.851 kg) at
// the tank, the pod and the wing from these fixture bytes and pins two shots' hashes after 120 steps
// on 1 and 8 threads; WebAssembly must give the same. The launches are copied as f64 bits, since
// probe.rs takes them from the placed part's node positions.
const TANK_FACE_200_HASH = 0x50d608ecc23393d0n;
const WING_NODE_100_HASH = 0xaec8aa558207a9f2n;
const TANK_FACE_200_LAUNCH = [0xbfb397e885588781n, 0x401a888888888889n, 0xbfc7a6bca5c20a9en, 0x8000000000000000n, 0xc0d5b10000000000n, 0x8000000000000000n];
const WING_NODE_100_LAUNCH = [0x3ff0000000000000n, 0x400b555555555556n, 0n, 0n, 0xc0c5b10000000000n, 0n];
const PROBE_MASS = 1.851;
const PROBE_RADIUS = 0.05;
const SHOT_STEPS = 120;
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}.cmds`, import.meta.url)));
const CRAFTS = ["hopper", "plane", "raft", "tall-rocket"];

const partOf = (type: string, params: object): Part => loadCraft(onePartCraft(type, params)).craft;
const PARTS: Record<keyof typeof PROBE_AIMS, Part> = {
  tank: partOf("tank", TANK),
  pod: partOf("pod", POD),
  wing: partOf("wing", PROBE_WING),
};

function real(bits: bigint): number {
  const v = new DataView(new ArrayBuffer(8));
  v.setBigUint64(0, bits, true);
  return v.getFloat64(0, true);
}

/** A part's records placed upright at the origin, the same sums as support/parts.rs `place`. */
function upright(part: Uint8Array): Uint8Array {
  const out = part.slice();
  const v = new DataView(out.buffer);
  for (let o = 0; o < out.byteLength; o += COMMAND_BYTES) {
    if (v.getUint32(o, true) !== 1) continue;
    const g = (i: number) => v.getFloat64(o + 16 + 8 * i, true);
    const [x, y, z] = [g(0), g(1), g(2)];
    v.setFloat64(o + 16, 1 * x + 0 * y + 0 * z + 0, true);
    v.setFloat64(o + 24, 0 * x + 1 * y + 0 * z + 0, true);
    v.setFloat64(o + 32, -0 * x + 0 * y + 1 * z + 0, true);
  }
  return out;
}

async function shot(part: Uint8Array, launch: bigint[]): Promise<bigint> {
  const [x, y, z, fx, fy, fz] = launch.map(real) as [number, number, number, number, number, number];
  const records = upright(part);
  const nodes = countNodes(records);
  const probe = new CommandBatch();
  probe.addNode(x, y, z, 1 / PROBE_MASS, PROBE_RADIUS);
  probe.setCollide("nodes", nodes, [true]);
  probe.addForce(nodes, fx, fy, fz);
  const all = new Uint8Array(records.byteLength + probe.bytes.byteLength);
  all.set(records);
  all.set(probe.bytes, records.byteLength);
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const h = core.hostNew();
  assert.equal(core.applyCommands(h, CommandBatch.fromBytes(all)).rejected, 0, "a shot command was rejected");
  for (let s = 0; s < SHOT_STEPS; s++) core.step(h);
  return core.stateHash(h);
}

function countNodes(records: Uint8Array): number {
  const v = new DataView(records.buffer, records.byteOffset);
  let n = 0;
  for (let o = 0; o < records.byteLength; o += COMMAND_BYTES) if (v.getUint32(o, true) === 1) n++;
  return n;
}

test("the wing fixture is the generator's wing", () => {
  assert.deepEqual(fixture("wing"), wingFixture());
});

test("each aimed face is its part's widest opening, under the probe diameter", () => {
  for (const [name, part] of Object.entries(PARTS) as [keyof typeof PROBE_AIMS, Part][]) {
    const faces = [...part.hull.map((t) => t.nodes), ...part.quads];
    const aimed: readonly number[] = PROBE_AIMS[name].face;
    const at = faces.findIndex((f) => f.length === aimed.length && f.every((n, i) => n === aimed[i]));
    assert.ok(at >= 0, `${name}: the aimed face is a face`);
    const widest = largestOpening(part);
    // Symmetric faces tie up to rounding (the tank has four of them).
    assert.ok(widest - faceOpenings(part)[at]! < 1e-9, `${name}: aimed at the widest opening`);
    assert.ok(widest < PROBE_DIAMETER);
    assert.ok(aimed.includes(PROBE_AIMS[name].node));
    assert.ok(PROBE_AIMS[name].edge.every((n) => aimed.includes(n)));
  }
});

test("the gap rule's largest opening per part and per craft (logged)", () => {
  const rows: Record<string, number> = {};
  for (const [name, part] of Object.entries(PARTS)) rows[name] = largestOpening(part);
  for (const name of CRAFTS) {
    const craft = loadCraft(readFileSync(new URL(`./fixtures/${name}.craft.json`, import.meta.url), "utf8")).craft;
    rows[`${name} craft`] = largestOpening(craft);
  }
  for (const [name, d] of Object.entries(rows)) {
    console.log(`largest opening, ${name}: ${d.toFixed(4)} m`);
    assert.ok(d < PROBE_DIAMETER, name);
  }
});

test("the probe at the tank's widest face at 200 m/s gives the native hash in WebAssembly", async () => {
  assert.equal(await shot(fixture("tank"), TANK_FACE_200_LAUNCH), TANK_FACE_200_HASH);
});

test("the probe at the wing's node at 100 m/s gives the native hash in WebAssembly", async () => {
  assert.equal(await shot(fixture("wing"), WING_NODE_100_LAUNCH), WING_NODE_100_HASH);
});
