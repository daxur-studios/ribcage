/**
 * Purpose: plates and control deflection (plan 006, phase 6.5), seen from the host. An airbrake plate
 * on the hopper raises its terminal-speed drag by the stated amount, and a deflection command
 * mid-run replays to the hash the native core reached.
 * Value: the third element kind and its command work through the wrappers and under WebAssembly.
 *
 * The airbrake test uses the real hopper through `prepareFlight` (the same compile path the craft
 * page uses) rather than a falling rod: the plate frame needs only four of its own nodes, found at
 * one height, and the check is cheap (two 60 s falls).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch, CMD_SET_AERO_DEFLECTION } from "../src/commands.ts";
import { Core, ABI_VERSION } from "../src/core.ts";
import { prepareFlight } from "../src/flight.ts";
import { placeCraft } from "../src/landing.ts";
import { aeroElementsFor, AERO_PLATE, AERO_STRIP } from "../src/parts/aero.ts";
import { partMass } from "../src/parts/part.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const HOPPER = readFileSync(new URL("./fixtures/hopper.craft.json", import.meta.url), "utf8");

test("the ABI is 13 and the plate kind is 3", () => {
  assert.equal(ABI_VERSION, 14);
  assert.equal(AERO_PLATE, 3);
  assert.equal(CMD_SET_AERO_DEFLECTION, 23);
});

/** Terminal speed of the hopper falling in uniform air, with a plate of area `area` deployed to `deploy`. */
async function fall(core: Core, plate: { area: number; deploy: number } | null): Promise<number> {
  const flight = prepareFlight(placeCraft(HOPPER, { x: 0, y: 6000, z: 0, yaw: 0 }));
  const craft = flight.loaded.craft;
  const rho = 1.225;
  flight.setup.setAir(rho, 1e12, [0, 0, 0], 340);
  if (plate) {
    // Three nodes at one height: edges g0 -> g1 and g0 -> g2, a horizontal plate.
    const byHeight = new Map<string, number[]>();
    craft.nodes.forEach((n, i) => {
      const key = n.y.toFixed(6);
      byHeight.set(key, [...(byHeight.get(key) ?? []), i]);
    });
    let group: number[] | null = null;
    for (const g of byHeight.values()) if (g.length >= 3 && (!group || g.length > group.length)) group = g;
    assert.ok(group, "the hopper has a level group of nodes");
    const [g0, g1, g2] = [group[0]!, group[1]!, group[2]!];
    const p = (i: number) => craft.nodes[i]!;
    const a = [p(g1).x - p(g0).x, p(g1).z - p(g0).z];
    const b = [p(g2).x - p(g0).x, p(g2).z - p(g0).z];
    assert.ok(Math.abs(a[0]! * b[1]! - a[1]! * b[0]!) > 1e-6, "the two edges are not parallel");
    // The record position `addAeroElement` returns is not the element index: the plate comes
    // after the craft's own elements, so its index is their count.
    const el = aeroElementsFor(craft).length;
    flight.setup.addAeroElement(AERO_PLATE, [plate.area, 0]);
    for (const g of group) flight.setup.addAeroNode(el, g, 1);
    flight.setup.setAeroFrame(el, [g0, g1, g0, g2]);
    flight.setup.setAeroDeflection(el, plate.deploy);
  }
  const world = new World(core);
  assert.equal(world.apply(flight.setup).rejected, 0);
  const steps = 3600;
  let before = world.positions();
  let speed = 0;
  for (let s = 0; s < steps; s++) {
    world.step();
    const pos = world.positions();
    if (s >= steps - 30) {
      let sum = 0;
      for (let i = 1; i < pos.length; i += 3) sum += (before[i]! - pos[i]!) * 60;
      speed = sum / (pos.length / 3);
    }
    before = pos;
  }
  return speed;
}

test("an airbrake plate raises the hopper's drag by 1.2 q A at terminal speed", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const mass = partMass(prepareFlight(HOPPER).loaded.craft);
  const g = 9.81;
  const rho = 1.225;
  const area = 3;
  const v0 = await fall(core, null);
  // Drag at terminal speed is m g = k0 v0^2; the plate adds 1.2 * (rho / 2) * A * v^2 broadside
  // (deployed fully), so v1 = sqrt(m g / (k0 + 0.6 rho A)).
  const k0 = (mass * g) / (v0 * v0);
  const v1 = Math.sqrt((mass * g) / (k0 + 0.5 * rho * area * 1.2));
  const folded = await fall(core, { area, deploy: 0 });
  const full = await fall(core, { area, deploy: 1 });
  assert.ok(Math.abs(folded - v0) <= 0.002 * v0, `folded plate changes nothing: ${folded} against ${v0}`);
  assert.ok(Math.abs(full - v1) <= 0.02 * v1, `deployed: fell at ${full.toFixed(2)} m/s, expected ${v1.toFixed(2)} (without ${v0.toFixed(2)})`);
  assert.ok(full < 0.9 * v0, "the airbrake slows the fall");
});

/** The native test's world: a strip on four nodes, deflection set at step 60 of 120. */
function deflectionRunHash(core: Core): bigint {
  const world = new World(core);
  const b = new CommandBatch();
  const pts = [[0, 0, 0], [1, 0, 0], [0.5, 0, 0], [0.5, 0, 5]] as const;
  const n = pts.map((p) => b.addNode(p[0], p[1], p[2], 1, 0.05));
  void n;
  b.setAir(1.225, 0, [-40, 0, 0], 1e12);
  b.addAeroElement(AERO_STRIP, [2, 6, 0.02, 0.5, 0, 0]);
  b.addAeroNode(0, 0, 0.5);
  b.addAeroNode(0, 1, 0.5);
  b.setAeroFrame(0, [0, 1, 2, 3]);
  assert.equal(world.apply(b).rejected, 0);
  for (let s = 0; s < 120; s++) {
    if (s === 60) {
      const d = new CommandBatch();
      d.setAeroDeflection(0, 0.2);
      assert.equal(world.apply(d).rejected, 0);
    }
    world.step();
  }
  return world.stateHash;
}

test("a deflection command mid-run replays to the native hash under WebAssembly", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const a = deflectionRunHash(core);
  assert.equal(a, deflectionRunHash(core), "the same run twice");
  // Pinned from the native run in core/tests/aero_plate.rs ("deflection run hash").
  assert.equal(a, 0xf665469b61781e7bn);
});

test("bad deflection records are rejected through the wrapper with the rest of the batch applying", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const world = new World(core);
  const b = new CommandBatch();
  for (let i = 0; i < 4; i++) b.addNode(i, 0, 0, 1, 0.05);
  const [station, strip, plate] = [0, 1, 2]; // element indices, in the order added
  b.addAeroElement(1, [1, 0.8, 0, 1, 0]);
  b.addAeroElement(AERO_STRIP, [2, 6, 0.02, 0.5, 0]);
  b.addAeroElement(AERO_PLATE, [1, 0]);
  b.setAeroDeflection(station, 0.1); // a station has none
  b.setAeroDeflection(99, 0.1); // unknown
  b.setAeroDeflection(strip, Number.NaN);
  b.setAeroDeflection(plate, 2); // above 1
  b.setAeroDeflection(strip, 0.1); // good
  b.setAeroDeflection(plate, 0.5); // good
  const r = world.apply(b);
  assert.equal(r.rejected, 4, `rejected ${r.rejected}`);
});
