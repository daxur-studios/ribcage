/**
 * Purpose: air on the parts (plan 006, phase 6.3). Every segment of the hopper, the rover and the
 * tall rocket has an element, the fallback station is sized from the bounding shape, and the
 * hopper dropped from a height reaches the terminal speed of its summed stations.
 * Value: nothing on a craft is without drag, and the numbers the generators declare are the numbers
 * the core flies on, to 2%.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Core } from "../src/core.ts";
import { CommandBatch, COMMAND_BYTES, CMD_ADD_AERO_ELEMENT, CMD_SET_AIR } from "../src/commands.ts";
import { Merger } from "../src/scale-merge.ts";
import { preparePlaneFlight } from "../src/plane-flight.ts";
import { compileCraft } from "../src/parts/assemble.ts";
import { prepareFlight } from "../src/flight.ts";
import { placeCraft } from "../src/landing.ts";
import { aeroElementsFor, fallbackStation, PI, FALLBACK_C_AXIAL } from "../src/parts/aero.ts";
import { emptyPart, partMass, type Part } from "../src/parts/part.ts";
import { compileRover, rover } from "../src/parts/rover.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const HOPPER = readFileSync(new URL("./fixtures/hopper.craft.json", import.meta.url), "utf8");
const TALL = readFileSync(new URL("./fixtures/tall-rocket.craft.json", import.meta.url), "utf8");

test("connected aero covers declared and fallback elements and leaves legacy commands unchanged", () => {
  const craft = prepareFlight(HOPPER).loaded.craft;
  const count = aeroElementsFor(craft).length;
  assert.ok(count > craft.aero.length && craft.aero.length > 0);
  for (const segments of [true, false]) {
    for (const requireConnectedAero of [true, undefined]) {
      const batch = new CommandBatch();
      compileCraft(batch, craft, { segments, aero: true, requireConnectedAero });
      const bytes = batch.bytes;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let seen = 0;
      for (let k = 0; k < bytes.byteLength; k += COMMAND_BYTES) {
        if (view.getUint32(k, true) !== CMD_ADD_AERO_ELEMENT) continue;
        assert.equal(view.getFloat64(k + 16 + 5 * 8, true), requireConnectedAero ? 1 : 0);
        seen++;
      }
      assert.equal(seen, count);
    }
  }
});

test("two craft inherit the world's air across spawn and reload", async () => {
  const core = await Core.load(readFileSync(WASM_PATH));
  const fleet = new Merger();
  for (const [x, segments] of [[-12, true], [12, false]] as const) {
    const { loaded } = prepareFlight(placeCraft(HOPPER, { x, y: 50, z: 0, yaw: 0 }));
    const b = new CommandBatch();
    compileCraft(b, loaded.craft, { segments, aero: "world" });
    fleet.add(b.bytes);
  }
  const setup = CommandBatch.fromBytes(fleet.bytes());
  const wind = [11, 2, -3] as const;
  for (const density of [0, 2.5]) {
    const w = new World(core);
    try {
      const air = new CommandBatch();
      air.setAir(density, 0, wind, 295);
      assert.equal(w.apply(air).rejected, 0);
      assert.equal(w.apply(setup).rejected, 0);
      const before = w.save();
      w.step();
      const { flow, force } = w.aero();
      assert.equal(flow.length, 3 * fleet.n.elements);
      assert.ok(flow.length > 0);
      if (density === 0) assert.ok(force.every(f => f === 0));
      else {
        assert.ok(force.some(f => Math.abs(f) > 1));
        assert.ok(flow.every((v, i) => v === wind[i % 3]));
      }
      const hash = w.stateHash;
      w.load(before);
      w.step();
      assert.equal(w.stateHash, hash);
    } finally {
      w.free();
    }
  }
});

test("world air removes only the default air record from flight and rover setups", () => {
  const plane = readFileSync(new URL("./fixtures/plane.craft.json", import.meta.url), "utf8");
  const vehicle = rover({
    length: 2, width: 1.2, height: 0.5, x: -6, z: 0, axleHeight: 0.452, chassisMass: 340, stub: 0.3,
    wheel: { rimNodes: 24, radius: 0.4, material: "steel", memberArea: 2e-4, mass: 30, nodeRadius: 0.05 },
  });
  function setups(aero: true | "world") {
    const b = new CommandBatch();
    compileRover(b, vehicle, { aero });
    return [b, prepareFlight(HOPPER, undefined, { aero }).setup, preparePlaneFlight(plane, { aero }).setup];
  }
  const shared = setups("world");
  setups(true).forEach((batch, i) => {
    const bytes = batch.bytes;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const expected = new Merger();
    for (let k = 0; k < bytes.length; k += COMMAND_BYTES) {
      if (view.getUint32(k, true) !== CMD_SET_AIR) expected.raw(bytes.subarray(k, k + COMMAND_BYTES));
    }
    assert.equal(expected.bytes().length, bytes.length - COMMAND_BYTES);
    assert.deepEqual(shared[i].bytes, expected.bytes());
  });
});

function everySegmentHasAnElement(name: string, part: Part): void {
  const els = aeroElementsFor(part);
  for (let s = 0; s < part.segments.length; s++) {
    assert.ok(els.some((e) => e.segment === s), `${name}: segment ${s} has no element`);
  }
  for (const e of els) {
    assert.ok(e.nodes.length > 0 && e.frame.length >= 2, `${name}: an element without nodes or frame`);
    assert.ok(e.coef.every((c) => Number.isFinite(c) && c >= 0), `${name}: a bad coefficient`);
  }
}

test("every segment of the hopper, the rover and the tall rocket has at least one element", () => {
  everySegmentHasAnElement("hopper", prepareFlight(HOPPER).loaded.craft);
  everySegmentHasAnElement("tall rocket", prepareFlight(TALL).loaded.craft);
  everySegmentHasAnElement("rover", rover({
    length: 2, width: 1.2, height: 0.5, x: -6, z: 0, axleHeight: 0.452, chassisMass: 340, stub: 0.3,
    wheel: { rimNodes: 24, radius: 0.4, material: "steel", memberArea: 2e-4, mass: 30, nodeRadius: 0.05 },
  }).craft);
});

test("the fallback station is sized from the bounding cylinder", () => {
  const part: Part = emptyPart("test");
  const node = (x: number, y: number, z: number, radius: number) => ({ x, y, z, mass: 1, radius, segment: 0, surface: true });
  part.nodes.push(node(0, 0, 0, 0.1), node(3, 0, 0, 0.1), node(1.5, 0.4, 0, 0.05));
  part.segments.push({ neverLive: false } as Part["segments"][number]);
  const e = fallbackStation(part, 0)!;
  const r = 0.45; // the third node: 0.4 off the axis plus its own radius
  const len = 3.2; // the two end nodes 3 apart plus their radii
  assert.ok(Math.abs(e.coef[0] - PI * r * r) < 1e-12, `A_front ${e.coef[0]}`);
  assert.equal(e.coef[1], FALLBACK_C_AXIAL);
  assert.ok(Math.abs(e.coef[3] - 2 * r * len) < 1e-12, `A_plan ${e.coef[3]}`);
  assert.equal(e.coef[2], 0);
  assert.equal(e.coef[4], 0);
  assert.deepEqual(e.frame, [0, 1]);
  assert.equal(e.nodes.length, 3);
});

/** The station formula of `core/src/aero.rs`, in plain floating point, for a test. */
function stationForce(c: readonly number[], axis: number[], u: number[], rho: number, baseOn: boolean): number[] {
  const s2 = u[0]! * u[0]! + u[1]! * u[1]! + u[2]! * u[2]!;
  if (!(s2 > 0)) return [0, 0, 0];
  const ua = u[0]! * axis[0]! + u[1]! * axis[1]! + u[2]! * axis[2]!;
  const perp = [u[0]! - axis[0]! * ua, u[1]! - axis[1]! * ua, u[2]! - axis[2]! * ua];
  const q = 0.5 * rho * s2;
  const qa = 0.5 * rho * ua * ua;
  const base = baseOn ? c[2]! * c[4]! : 0;
  const ax = Math.sign(ua) * qa * (c[0]! * c[1]! + base);
  const f = axis.map((a) => a * ax);
  const pl = Math.hypot(perp[0]!, perp[1]!, perp[2]!);
  if (pl > 0) {
    const alpha = Math.atan2(pl, -ua);
    const sn = Math.sin(alpha);
    const cn = c[2]! * Math.sin(2 * alpha) * Math.cos(0.5 * alpha) + 0.7 * 1.2 * c[3]! * sn * sn;
    for (let k = 0; k < 3; k++) f[k]! += (perp[k]! * q * cn) / pl;
  }
  return f;
}

test("the hopper dropped from a height reaches the terminal speed of its summed stations within 2%", async () => {
  const flight = prepareFlight(placeCraft(HOPPER, { x: 0, y: 6000, z: 0, yaw: 0 }));
  const craft = flight.loaded.craft;
  const rho = 1.225;
  // A uniform density, so the fall settles on one terminal speed whatever the height.
  flight.setup.setAir(rho, 1e12, [0, 0, 0], 340);
  const els = aeroElementsFor(craft);
  const mass = partMass(craft);
  const lift = (v: number): number => {
    let total = 0;
    for (const e of els) {
      const p = (i: number) => craft.nodes[i]!;
      const d = [p(e.frame[1]!).x - p(e.frame[0]!).x, p(e.frame[1]!).y - p(e.frame[0]!).y, p(e.frame[1]!).z - p(e.frame[0]!).z];
      if (e.frame.length >= 4) {
        d[0]! += p(e.frame[3]!).x - p(e.frame[2]!).x;
        d[1]! += p(e.frame[3]!).y - p(e.frame[2]!).y;
        d[2]! += p(e.frame[3]!).z - p(e.frame[2]!).z;
      }
      const len = Math.hypot(d[0]!, d[1]!, d[2]!);
      const axis = d.map((x) => x / len);
      total += stationForce(e.coef, axis, [0, v, 0], rho, true)[1]!;
    }
    return total;
  };
  let lo = 1;
  let hi = 1000;
  for (let k = 0; k < 80; k++) {
    const mid = 0.5 * (lo + hi);
    if (lift(mid) < mass * 9.81) lo = mid;
    else hi = mid;
  }
  const terminal = 0.5 * (lo + hi);
  const world = new World(await Core.load(new Uint8Array(readFileSync(WASM_PATH))));
  assert.equal(world.apply(flight.setup).rejected, 0);
  const steps = 3600;
  let before = world.positions();
  let speed = 0;
  let drift = 0;
  for (let s = 0; s < steps; s++) {
    world.step();
    const pos = world.positions();
    if (s >= steps - 30) {
      let sum = 0;
      for (let i = 1; i < pos.length; i += 3) sum += (before[i]! - pos[i]!) * 60;
      speed = sum / (pos.length / 3);
      drift += 1;
    }
    before = pos;
  }
  assert.ok(drift > 0);
  assert.ok(Math.abs(speed - terminal) <= 0.02 * terminal, `fell at ${speed.toFixed(2)} m/s, terminal ${terminal.toFixed(2)} m/s`);
});
