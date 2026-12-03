import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, COMMAND_BYTES } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { podFixture, tankFixture } from "../src/dock-scenes.ts";

// Plan 008, phase 8.7. core/tests/dock.rs builds these two scenes from the same fixture bytes (a
// tank spawned half inside another on rock, 120 steps; two tanks in free fall docked ring to ring
// while drifting at 0.3 m/s, 60 steps after the dock) and pins their hashes on 1 and 8 threads;
// WebAssembly must give the same.
const SPAWN_HASH = 0xedeef6573a60cb3cn;
const DOCK_HASH = 0x28e0fdf8516dbc73n;
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const TANK = new Uint8Array(readFileSync(new URL("./fixtures/tank.cmds", import.meta.url)));
const POD = new Uint8Array(readFileSync(new URL("./fixtures/pod.cmds", import.meta.url)));
const NONE = 0xffff_ffff;
const STEP = 1 / 60;
const LIFT = 0.22;

const f = (i: number) => 16 + 8 * i;

/** A running count of what a scene holds, for numbering the next part's commands. */
interface Counts {
  nodes: number;
  beams: number;
  segments: number;
  compartments: number;
  parts: number;
  groups: number;
}

/** `part`'s records appended to `out`, upright, moved by `at`, its indices after `n`; as dock.rs. */
function place(out: Uint8Array[], part: Uint8Array, n: Counts, at: [number, number, number]): number[] {
  const c0 = { ...n };
  const node = (i: number) => i + c0.nodes;
  const seg = (i: number) => (i === NONE ? NONE : i + c0.segments);
  const nodes: number[] = [];
  for (let o = 0; o < part.byteLength; o += COMMAND_BYTES) {
    const r = part.slice(o, o + COMMAND_BYTES);
    const v = new DataView(r.buffer);
    const kind = v.getUint32(0, true);
    const a = v.getUint32(4, true);
    const b = v.getUint32(8, true);
    const g = (i: number) => v.getFloat64(f(i), true);
    const set = (i: number, x: number) => v.setFloat64(f(i), x, true);
    switch (kind) {
      case 1: {
        // The same sums as the native placing (cos 1, sin 0), so even zeros' signs match.
        const [x, z] = [g(0), g(2)];
        set(0, 1 * x + 0 * z + at[0]);
        set(1, g(1) + at[1]);
        set(2, -0 * x + 1 * z + at[2]);
        nodes.push(n.nodes++);
        break;
      }
      case 2:
        v.setUint32(4, node(a), true);
        v.setUint32(8, node(b), true);
        n.beams++;
        break;
      case 11:
        v.setUint32(4, seg(a), true);
        n.segments++;
        break;
      case 12:
        v.setUint32(4, node(a), true);
        v.setUint32(8, seg(b), true);
        break;
      case 13:
        v.setUint32(4, seg(a), true);
        v.setUint32(8, seg(b), true);
        break;
      case 30:
        v.setUint32(4, node(a), true);
        v.setUint32(8, node(b), true);
        set(0, node(Math.trunc(g(0))));
        if (g(1) >= 0) set(1, g(1) + c0.compartments);
        for (let i = 2; i < 5; i++) if (g(i) > 0) set(i, g(i) + c0.beams);
        break;
      case 31:
        n.compartments++;
        break;
      case 32:
        v.setUint32(8, b + (a === 0 ? c0.nodes : c0.beams), true);
        break;
      case 33:
        v.setUint32(4, node(a), true);
        v.setUint32(8, node(b), true);
        set(1, g(1) + c0.parts);
        break;
      case 36:
        v.setUint32(4, node(a), true); // structural damping (13.4): the node range moves with the part
        break;
      case 49:
        v.setUint32(4, node(a), true); // part tag (16.1): the node moves with the part
        break;
      case 50:
        break; // self-collision mode (16.3): no index
      case 37:
        n.groups++; // break groups (13.5b)
        break;
      case 38:
        v.setUint32(4, a + c0.groups, true);
        for (let i = 0; i < b; i++) set(i, g(i) + c0.beams);
        break;
      default:
        throw new Error(`the part has a command kind ${kind} this scene does not copy`);
    }
    out.push(r);
  }
  n.parts++;
  return nodes;
}

function joined(records: Uint8Array[]): CommandBatch {
  const all = new Uint8Array(records.length * COMMAND_BYTES);
  records.forEach((r, i) => all.set(r, i * COMMAND_BYTES));
  return CommandBatch.fromBytes(all);
}

function counts(): Counts {
  return { nodes: 0, beams: 0, segments: 0, compartments: 0, parts: 0, groups: 0 };
}

/** A node's inverse mass from a part's records (its `index`-th add-node record). */
function invMass(part: Uint8Array, index: number): number {
  const v = new DataView(part.buffer, part.byteOffset, part.byteLength);
  let seen = 0;
  for (let o = 0; o < part.byteLength; o += COMMAND_BYTES) {
    if (v.getUint32(o, true) !== 1) continue;
    if (seen++ === index) return v.getFloat64(o + f(3), true);
  }
  throw new Error(`no node ${index}`);
}

/** The tank's ring beam (node 0 to node 1): compliance, damping, yield, break. */
function ringBeam(): [number, number, number, number] {
  const v = new DataView(TANK.buffer, TANK.byteOffset, TANK.byteLength);
  for (let o = 0; o < TANK.byteLength; o += COMMAND_BYTES) {
    const [a, b] = [v.getUint32(o + 4, true), v.getUint32(o + 8, true)];
    if (v.getUint32(o, true) === 2 && Math.min(a, b) === 0 && Math.max(a, b) === 1) {
      return [v.getFloat64(o + f(1), true), v.getFloat64(o + f(2), true), v.getFloat64(o + f(3), true), v.getFloat64(o + f(4), true)];
    }
  }
  throw new Error("no ring beam");
}

async function load(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

test("the tank and pod fixtures are the generators' own lone parts", () => {
  assert.deepEqual(tankFixture(), TANK);
  assert.deepEqual(podFixture(), POD);
});

test("a tank spawned half inside another gives the native hash in WebAssembly", async () => {
  const core = await load();
  const h = core.hostNew();
  const rock = new CommandBatch();
  rock.setTerrain(65, 65, -16, -16, 0.5, 0.8);
  const out: Uint8Array[] = [rock.bytes.slice()];
  const n = counts();
  place(out, TANK, n, [0, LIFT, 0]);
  place(out, TANK, n, [0.6, LIFT, 0]);
  assert.equal(core.applyCommands(h, joined(out)).rejected, 0, "a scene command was rejected");
  for (let s = 0; s < 120; s++) core.step(h);
  assert.equal(core.stateHash(h), SPAWN_HASH);
});

test("a dock while drifting gives the native hash in WebAssembly", async () => {
  const core = await load();
  const h = core.hostNew();
  const out: Uint8Array[] = [];
  const n = counts();
  const a = place(out, TANK, n, [0, 10, 0]);
  const b = place(out, TANK, n, [0, 10 + 1.8 + 0.45, 0]);
  assert.equal(core.applyCommands(h, joined(out)).rejected, 0, "a scene command was rejected");
  const push = new CommandBatch();
  b.forEach((i, k) => push.addForce(i, 0, -0.3 / (invMass(TANK, k) * STEP), 0));
  assert.equal(core.applyCommands(h, push).rejected, 0);
  core.step(h);
  const spec = ringBeam();
  const dock = new CommandBatch();
  for (let k = 0; k < 8; k++) dock.dock(a[8 + k], b[k], ...spec);
  assert.equal(core.applyCommands(h, dock).rejected, 0, "a dock was rejected");
  for (let s = 0; s < 60; s++) core.step(h);
  assert.equal(core.stateHash(h), DOCK_HASH);
});

test("the dock command checks its nodes and numbers", async () => {
  const core = await load();
  const h = core.hostNew();
  const nodes = new CommandBatch();
  nodes.addNode(0, 1, 0, 1, 0.1);
  nodes.addNode(0.5, 1, 0, 1, 0.1);
  nodes.addNode(0.5, 1, 0, 1, 0.1);
  assert.equal(core.applyCommands(h, nodes).rejected, 0);
  const spec = ringBeam();
  const b = new CommandBatch();
  b.dock(0, 0, ...spec); // one node
  b.dock(0, 7, ...spec); // no such node
  b.dock(1, 2, ...spec); // the two at one place: no length to keep
  b.dock(0, 1, -1, spec[1], spec[2], spec[3]); // negative compliance
  b.dock(0, 1, ...spec); // good
  const r = core.applyCommands(h, b);
  assert.equal(r.rejected, 4);
  assert.notEqual(r.results[4], 0xffff_ffff);
});
