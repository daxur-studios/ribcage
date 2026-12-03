import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, COMMAND_BYTES, COLLIDE_SLOTS_PER_RECORD } from "../src/commands.ts";
import { Core } from "../src/core.ts";

// Plan 008, phase 8.8. core/tests/stack.rs builds these two scenes from the same fixture bytes (a
// tank resting on a tank on rock; the rover parked on the raft's deck in still water) and pins
// their hashes after 300 steps on 1 and 8 threads; WebAssembly must give the same.
const STACK_HASH = 0xda090d81add5f151n;
const RAFT_HASH = 0x82868d493a852bd4n;
// The raft's lift to the draft of raft and rover together, then the rover's place (x, y, z), as
// f64 bits: stack.rs finds the draft natively and asserts these same bits.
const RAFT_PLACING = [0xbfa0bf775724885cn, 0x3ffa8c71326221afn, 0x3feaeb118d6ade05n, 0x3fefa01b8e8a3da1n];
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}.cmds`, import.meta.url)));
const TANK = fixture("tank");
const ROVER = fixture("rover");
const RAFT = fixture("raft");
const NONE = 0xffff_ffff;
const LIFT = 0.22;
const TANK_H = 1.8;
const RING_GAP = 2 * 0.215 + 0.005;
const STEPS = 300;

const f = (i: number) => 16 + 8 * i;

function real(bits: bigint): number {
  const v = new DataView(new ArrayBuffer(8));
  v.setBigUint64(0, bits, true);
  return v.getFloat64(0, true);
}

/** A running count of what a scene holds, for numbering the next part's commands. */
interface Counts {
  nodes: number;
  beams: number;
  segments: number;
  compartments: number;
  parts: number;
  joints: number;
  groups: number;
}

const counts = (): Counts => ({ nodes: 0, beams: 0, segments: 0, compartments: 0, parts: 0, joints: 0, groups: 0 });

/** `part`'s records appended to `out`, upright, moved by `at`, its indices after `n`; as support/parts.rs. */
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
        const [x, y, z] = [g(0), g(1), g(2)];
        set(0, 1 * x + 0 * y + 0 * z + at[0]);
        set(1, 0 * x + 1 * y + 0 * z + at[1]);
        set(2, -0 * x + 0 * y + 1 * z + at[2]);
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
      case 15:
        v.setUint32(4, node(a), true);
        v.setUint32(8, node(b), true);
        for (let i = 0; i < 4; i++) set(i, node(Math.trunc(g(i))));
        n.joints++;
        break;
      case 16:
        v.setUint32(4, a + c0.joints, true);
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
  const all = new Uint8Array(records.reduce((s, r) => s + r.byteLength, 0));
  records.reduce((o, r) => (all.set(r, o), o + r.byteLength), 0);
  return CommandBatch.fromBytes(all);
}

/** Collide flags on slots `start..start + count`, 144 to a record, as support/parts.rs. */
function collideFrom(batch: CommandBatch, target: "nodes" | "beams", start: number, count: number): void {
  for (let k = 0; k < count; k += COLLIDE_SLOTS_PER_RECORD) {
    batch.setCollide(target, start + k, new Array(Math.min(COLLIDE_SLOTS_PER_RECORD, count - k)).fill(true));
  }
}

async function run(records: Uint8Array[]): Promise<bigint> {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const h = core.hostNew();
  assert.equal(core.applyCommands(h, joined(records)).rejected, 0, "a scene command was rejected");
  for (let s = 0; s < STEPS; s++) core.step(h);
  return core.stateHash(h);
}

test("a tank resting on a tank on rock gives the native hash in WebAssembly", async () => {
  const rock = new CommandBatch();
  rock.setTerrain(65, 65, -16, -16, 0.5, 0.8);
  const out: Uint8Array[] = [rock.bytes.slice()];
  const n = counts();
  for (let k = 0; k < 2; k++) place(out, TANK, n, [0, LIFT + k * (TANK_H + RING_GAP), 0]);
  assert.equal(await run(out), STACK_HASH);
});

test("a rover parked on the raft's deck gives the native hash in WebAssembly", async () => {
  const water = new CommandBatch();
  water.setWater(0, 1025);
  const out: Uint8Array[] = [water.bytes.slice()];
  const n = counts();
  const [dy, x, y, z] = RAFT_PLACING.map(real) as [number, number, number, number];
  place(out, RAFT, n, [0, dy, 0]);
  const before = { ...n };
  const rover: Uint8Array[] = [];
  place(rover, ROVER, n, [x, y, z]);
  for (const r of rover) {
    const v = new DataView(r.buffer);
    if (v.getUint32(0, true) === 16) v.setFloat64(f(0), 0, true); // parked: drive speed zero
  }
  out.push(...rover);
  const flags = new CommandBatch();
  collideFrom(flags, "nodes", before.nodes, n.nodes - before.nodes);
  collideFrom(flags, "beams", before.beams, n.beams - before.beams);
  out.push(flags.bytes.slice());
  assert.equal(await run(out), RAFT_HASH);
});
