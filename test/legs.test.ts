/**
 * Plan 014, phase 14.5: landing legs and aircraft gear built from a bracket, a hinged strut and a
 * slid foot (or wheeled carriage). The hopper with four compact legs deploys them, locks them and
 * takes its 3 m/s landing inside the shock's stroke.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { prepareFlight } from "../src/flight.ts";
import { flatTerrain } from "../src/terrain.ts";
import { Core, EVENT_BREAK, EVENT_JOINT_BROKEN, EVENT_YIELD } from "../src/core.ts";
import { PAD, ROUGH_SPOTS, prepareDrop, tiltDegrees, type Spot } from "../src/landing.ts";
import { lockJoint, sendAction } from "../src/parts/actions.ts";
import { loadCraft, saveCraft } from "../src/parts/craft-file.ts";
import { withCompactLegs, withGear, type LegSpec } from "../src/parts/legs.ts";
import { World } from "../src/world.ts";

const PLANE = readFileSync(new URL("./fixtures/plane.craft.json", import.meta.url), "utf8");
const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const HOPPER = readFileSync(new URL("./fixtures/hopper.craft.json", import.meta.url), "utf8");

export const HOPPER_LEG: Omit<LegSpec, "id" | "parent" | "parentPort"> = {
  mountWidth: 0.7653668647301797,
  mountHeight: 0.625,
  offset: 0.3,
  strutLength: 2.3,
  shock: 0.6,
  strutWidth: 0.3,
  lean: 0.45,
  reach: 0.5,
  stroke: 0.35,
  stiffness: 3e5,
  damping: 2e4,
  memberArea: 2e-4,
  bracketArea: 1e-3,
  masses: [100, 60, 30],
  swingRate: 1.5,
  swingCap: 2e4,
};

async function loadCore(): Promise<Core> {
  return Core.load(new Uint8Array(readFileSync(WASM_PATH)));
}

function compactHopper(over: Partial<typeof HOPPER_LEG> = {}): string {
  const base = loadCraft(HOPPER).file;
  const { file } = withCompactLegs(base, () => ({ ...HOPPER_LEG, ...over }));
  return saveCraft(file);
}

/** What a drop of the compact hopper did: events, the shocks' deepest stroke, the hinges' largest swing, the rest. */
function land(core: Core, text: string, spot: Spot, speed: number, breakLoad: number, steps = 900) {
  const flight = prepareDrop(text, spot, speed);
  const craft = flight.loaded.craft;
  const world = new World(core);
  world.apply(flight.setup);
  const struts = craft.joints.map((j, k) => ({ k, id: craft.tree[j.child]!.id, slider: j.kind === "slider" }));
  const hinges = struts.filter((s) => !s.slider && s.id.endsWith("Strut"));
  const slides = struts.filter((s) => s.slider);
  const b = new CommandBatch();
  for (const h of hinges) lockJoint(b, craft, h.id, true, breakLoad);
  world.apply(b);
  let stroke = 0;
  let swing = 0;
  let broke = 0;
  let yields = 0;
  let broken = 0;
  let rest = 0;
  const kinds = new Map<string, number>();
  let prev = world.positions().slice();
  for (let s = 0; s < steps; s++) {
    world.step();
    for (const e of world.events()) {
      if (e.kind === EVENT_JOINT_BROKEN) broke++;
      else if (e.kind === EVENT_YIELD) yields++;
      else if (e.kind === EVENT_BREAK) {
        broken++;
        const bm = craft.beams[e.index]!;
        const who = (n: number) => craft.tree.filter((t) => t.nodeOf.includes(n)).map((t) => t.id).join('+');
        const key = `${who(bm.a)}|${who(bm.b)}`;
        kinds.set(key, (kinds.get(key) ?? 0) + 1);
      }
    }
    const a = world.joints().angle;
    for (const h of hinges) swing = Math.max(swing, Math.abs(a[h.k]!));
    for (const h of slides) stroke = Math.max(stroke, -a[h.k]!);
    const p = world.positions();
    if (s >= steps - 120) {
      let v = 0;
      for (let i = 0; i < craft.nodes.length; i++) v = Math.max(v, Math.hypot(p[3 * i]! - prev[3 * i]!, p[3 * i + 1]! - prev[3 * i + 1]!, p[3 * i + 2]! - prev[3 * i + 2]!) * 60);
      rest = Math.max(rest, v);
    }
    prev = p.slice();
  }
  const tilt = tiltDegrees(craft, world.positions());
  world.free();
  return { stroke, swing, broke, yields, broken, rest, tilt, kinds: [...kinds] };
}

const PAD_AND_ROUGH: Spot[] = [PAD, ...ROUGH_SPOTS];

/** The hinge angles and slider strokes of every leg, by the child part's id. */
function legAngles(world: World, craft: ReturnType<typeof loadCraft>["craft"]): Map<string, number> {
  const a = world.joints().angle;
  return new Map(craft.joints.map((j, k) => [craft.tree[j.child]!.id, a[k]!]));
}

/** Send an action by name and run `steps` steps; returns the angle of every joint after. */
function swing(world: World, craft: ReturnType<typeof loadCraft>["craft"], name: string, steps: number) {
  const b = new CommandBatch();
  sendAction(b, craft, name, 1);
  world.apply(b);
  for (let s = 0; s < steps; s++) world.step();
  return legAngles(world, craft);
}

test("J6: the hopper's four compact legs take 3 m/s on the pad and on rough ground", async () => {
  const core = await loadCore();
  const text = compactHopper();
  for (const spot of PAD_AND_ROUGH) {
    const r = land(core, text, spot, 3, 3e5, 1200);
    assert.equal(r.broke, 0, `${spot.name}: a lock broke`);
    assert.equal(r.broken, 0, `${spot.name}: a member broke`);
    assert.equal(r.yields, 0, `${spot.name}: a member yielded`);
    assert.ok(r.stroke > 0.05 && r.stroke <= HOPPER_LEG.stroke, `${spot.name}: stroke ${r.stroke} outside the shock's travel`);
    assert.ok(r.swing < 0.05, `${spot.name}: a locked strut swung ${r.swing}`);
    assert.ok(r.tilt < 5, `${spot.name}: tilted ${r.tilt} degrees`);
    assert.ok(r.rest < 0.3, `${spot.name}: still moving at ${r.rest} m/s`);
  }
});

test("J6: a hopper's legs retract up along the hull and deploy back to the built pose", async () => {
  const core = await loadCore();
  for (const over of [{}, { strutLength: 2.9 }]) {
    // High above the ground, so the 14 s of free fall never reaches it.
    const high = saveCraft({ ...loadCraft(compactHopper(over)).file, place: { x: 0, y: 2000, z: 0, yaw: 0, pitch: 0 } });
    const flight = prepareFlight(high, flatTerrain(9, 9, -100, -100, 25), { rigid: true, segments: true });
    const craft = flight.loaded.craft;
    const world = new World(core);
    world.apply(flight.setup);
    const q = new CommandBatch();
    q.setSleeping(false);
    world.apply(q);
    const built = legAngles(world, craft);
    const struts = [...built.keys()].filter((id) => id.endsWith("Strut"));
    assert.equal(struts.length, 4);
    const stowed = swing(world, craft, "retract", 240);
    for (const id of struts) assert.ok(stowed.get(id)! > 2.5, `${id} stowed at ${stowed.get(id)}`);
    const out = swing(world, craft, "deploy", 600);
    for (const id of struts) assert.ok(Math.abs(out.get(id)!) < 0.1, `${id} deployed at ${out.get(id)}`);
  }
});

test("J6: a folded long strut deploys, locks and takes the landing", async () => {
  const core = await loadCore();
  const text = compactHopper({ strutLength: 2.9 });
  for (const spot of PAD_AND_ROUGH) {
    const r = land(core, text, spot, 3, 3e5, 1200);
    assert.equal(r.broke + r.broken + r.yields, 0, `${spot.name}: ${JSON.stringify(r)}`);
    assert.ok(r.stroke <= HOPPER_LEG.stroke && r.tilt < 5 && r.rest < 0.3, `${spot.name}: ${JSON.stringify(r)}`);
  }
});

test("J6: a crush bay gives way before the lock and the shock at 7 m/s", async () => {
  const core = await loadCore();
  const text = compactHopper({ masses: [100, 200, 30], crush: { force: 7.5e4, stroke: 0.15 } });
  const r = land(core, text, PAD, 7, 3e5, 1200);
  assert.equal(r.broke, 0, "a lock broke");
  assert.ok(r.broken > 0 && r.yields > 0, "the crush bay did not crush");
  assert.ok(r.kinds.every(([k]) => k.split("|").every((id) => /^leg\dStrut$/.test(id))), `something else broke: ${JSON.stringify(r.kinds)}`);
  assert.ok(r.stroke <= HOPPER_LEG.stroke && r.tilt < 5 && r.rest < 0.3, JSON.stringify(r));
});

const PLANE_GEAR = (id: string, parent: string, port: string, mountHeight: number): LegSpec => ({
  id, parent, parentPort: port, mountWidth: 0.5, mountHeight, offset: 0.45, lean: 0.97, strutLength: 0.8, shock: 0.5,
  strutWidth: 0.2, reach: 0.2, stroke: 0.3, stiffness: 2.5e5, damping: 2e4, memberArea: 4e-4, bracketArea: 1e-3,
  masses: [100, 80, 60], swingRate: 1, swingCap: 2e4,
  wheels: { track: 1.2, stub: 0.15, rimNodes: 24, radius: 0.4, mass: 30, memberArea: 2e-4 },
});

function planeWithGear(y: number): string {
  const base = loadCraft(PLANE).file;
  const { file } = withGear(base, [PLANE_GEAR("gA", "fuselage", "side-0-2", 1.5), PLANE_GEAR("gB", "tail", "side-2-2", 0.8)]);
  return saveCraft({ ...file, place: { x: 0, y, z: 0, yaw: 0, pitch: -1 } });
}

test("J6: the plane retracts and extends its gear", async () => {
  const core = await loadCore();
  const flight = prepareFlight(planeWithGear(400), flatTerrain(9, 9, -100, -100, 25), { rigid: true, segments: true, wheelContact: true });
  const craft = flight.loaded.craft;
  const world = new World(core);
  world.apply(flight.setup);
  const q = new CommandBatch();
  q.setSleeping(false);
  world.apply(q);
  const nodes = (id: string) => [...new Set(craft.tree.find((t) => t.id === id)!.nodeOf)];
  // Read along the hull's own up axis: the air pitches the falling plane by about 20 degrees, which moves a
  // wheel ahead of the middle along world vertical with the gear exactly where it was.
  const mid = (p: Float64Array, ids: number[]) => [0, 1, 2].map((k) => ids.reduce((a, i) => a + p[3 * i + k]!, 0) / ids.length);
  const hull = nodes("fuselage");
  const start = world.positions().slice();
  const centre = mid(start, hull);
  const top = hull.filter((i) => start[3 * i + 1]! > centre[1]!);
  const bottom = hull.filter((i) => start[3 * i + 1]! < centre[1]!);
  const below = (id: string) => {
    const p = world.positions();
    const [t, u] = [mid(p, top), mid(p, bottom)];
    const up = t.map((v, k) => v - u[k]!);
    const [c, w] = [mid(p, hull), mid(p, nodes(id))];
    return w.reduce((a, v, k) => a + (v - c[k]!) * up[k]!, 0) / Math.hypot(...up);
  };
  const down = below("gAWheelL");
  const built = legAngles(world, craft);
  const stowed = swing(world, craft, "retract", 200);
  assert.ok(stowed.get("gAStrut")! > 1.5, `gA stowed at ${stowed.get("gAStrut")}`);
  assert.ok(stowed.get("gBStrut")! > 1.5, `gB stowed at ${stowed.get("gBStrut")}`);
  assert.ok(below("gAWheelL") > down + 1, `the wheel only rose from ${down} to ${below("gAWheelL")}`);
  const out = swing(world, craft, "deploy", 200);
  assert.ok(Math.abs(out.get("gAStrut")! - built.get("gAStrut")!) < 0.1, `gA back at ${out.get("gAStrut")}`);
  assert.ok(Math.abs(below("gAWheelL") - down) < 0.2, `the wheel came back to ${below("gAWheelL")}, not ${down}`);
  world.free();
});

test("J6: the plane lands on its gear at 60 m/s, a 0.3 m drop onto the runway", async () => {
  const core = await loadCore();
  const field = flatTerrain(257, 257, -100, -100, 2.5);
  const probe = loadCraft(planeWithGear(0)).craft;
  let low = Infinity;
  for (const n of probe.nodes) low = Math.min(low, n.y - n.radius);
  const flight = prepareFlight(planeWithGear(0.3 - low), field, { rigid: true, segments: true, aero: true, wheelContact: true });
  const craft = flight.loaded.craft;
  const SPEED = 60;
  const DT = 1 / 60;
  const R = 0.4;
  // Forward speed for every node, and the wheels already spun to it so they do not touch down locked.
  const spin = new Map<number, [number, number]>();
  for (const t of craft.tree.filter((t) => /Wheel[LR]$/.test(t.id))) {
    const ids = [...new Set(t.nodeOf)];
    const cy = ids.reduce((a, i) => a + craft.nodes[i]!.y, 0) / ids.length;
    const cz = ids.reduce((a, i) => a + craft.nodes[i]!.z, 0) / ids.length;
    for (const i of ids) spin.set(i, [-(SPEED / R) * (craft.nodes[i]!.z - cz), (SPEED / R) * (craft.nodes[i]!.y - cy)]);
  }
  for (const [i, n] of craft.nodes.entries()) {
    const [vy, vz] = spin.get(i) ?? [0, 0];
    flight.setup.addForce(i, 0, n.mass * (9.81 + vy / DT), (n.mass * (SPEED + vz)) / DT);
  }
  const world = new World(core);
  world.apply(flight.setup);
  const b = new CommandBatch();
  for (const j of craft.joints) {
    const id = craft.tree[j.child]!.id;
    if (j.kind !== "slider" && id.endsWith("Strut")) lockJoint(b, craft, id, true, 5e5);
  }
  world.apply(b);
  const slides = craft.joints.map((j, k) => ({ k, slider: j.kind === "slider" })).filter((s) => s.slider);
  let stroke = 0;
  let bad = 0;
  for (let s = 0; s < 600; s++) {
    world.step();
    for (const e of world.events()) if (e.kind === EVENT_BREAK || e.kind === EVENT_YIELD || e.kind === EVENT_JOINT_BROKEN) bad++;
    const a = world.joints().angle;
    for (const h of slides) stroke = Math.max(stroke, -a[h.k]!);
  }
  const p = world.positions();
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < craft.nodes.length; i++) {
    cy += p[3 * i + 1]!;
    cz += p[3 * i + 2]!;
  }
  cy /= craft.nodes.length;
  cz /= craft.nodes.length;
  world.free();
  assert.equal(bad, 0, "something yielded or broke");
  assert.ok(stroke > 0.05 && stroke <= 0.3, `the shock stroked ${stroke}`);
  assert.ok(cy > 0.5 && cy < 4, `the plane is not on its wheels: centre height ${cy}`);
  assert.ok(cz > 100, `the plane only rolled to ${cz}`);
});
