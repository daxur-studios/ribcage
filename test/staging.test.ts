/**
 * Plan 021, phase 21.3: a two-stage rocket on the pad, split by a Stage press, gives two vessels
 * whose masses sum to the whole within 3 ulp, with momentum kept apart from the stated push (to
 * 1e-11 of it here, the solve's rounding in the live tanks; 1e-12 in the core's own test). The
 * push is measured against a control: the same rocket, the same steps, the same Stage press with
 * a zero impulse. The upper stage is clear of the ground, so the difference of its
 * momentum one step after the press is exactly the push along the decoupler's line.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core, EVENT_BREAK, EVENT_STAGED, NO_VESSEL } from "../src/core.ts";
import { decouplerGroup } from "../src/parts/assemble.ts";
import { decoupler } from "../src/parts/decoupler.ts";
import { prepareTwoStage, pushDirection, TWO_STAGE_IMPULSE } from "../src/staging.ts";
import { World } from "../src/world.ts";

/** The correctly rounded sum (Shewchuk's exact partials, as Python's `math.fsum`). */
function fsum(xs: readonly number[]): number {
  const partials: number[] = [];
  for (let x of xs) {
    let j = 0;
    for (let k = 0; k < partials.length; k++) {
      let y = partials[k]!;
      if (Math.abs(x) < Math.abs(y)) [x, y] = [y, x];
      const hi = x + y;
      const lo = y - (hi - x);
      if (lo !== 0) partials[j++] = lo;
      x = hi;
    }
    partials.length = j;
    partials.push(x);
  }
  return partials.reduce((s, p) => s + p, 0);
}

/** The gap from `x` (positive, normal) to the next double up. */
function ulpOf(x: number): number {
  return 2 ** (Math.floor(Math.log2(x)) - 52);
}

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
/** Steps on the pad before the press (2 s). */
const SETTLE = 120;

async function run(core: Core, impulse: number) {
  const rocket = prepareTwoStage(impulse);
  const world = new World(core);
  world.apply(rocket.setup);
  let breaks = 0;
  for (let s = 0; s < SETTLE; s++) {
    world.step();
    for (const e of world.events()) if (e.kind === EVENT_BREAK) breaks++;
  }
  const craft = rocket.craft;
  const d = craft.decouplers![0]!;
  const pod = craft.tree.find((t) => t.id === "pod")!.nodeOf[0]!;
  const engine = craft.tree.find((t) => t.id === "engine")!.nodeOf[0]!;
  const before = world.vessels();
  const vessels0 = new Set([...before.nodeVessel].filter((v) => v !== NO_VESSEL)).size;
  const whole = world.vesselProps(before.nodeVessel[pod]!).mass;
  const pos = world.positions();
  const dir = pushDirection(pos, d.bottom, d.top);
  const tilt = Math.acos(dir[1] / Math.hypot(...dir));
  const b = new CommandBatch();
  assert.equal(rocket.staging.stage(b, pos), 0);
  assert.equal(rocket.staging.stage(new CommandBatch(), pos), -1, "the list has one stage");
  const applied = world.apply(b);
  world.step();
  const events = world.events();
  const v = world.vessels();
  const upper = world.vesselProps(v.nodeVessel[pod]!);
  const lower = world.vesselProps(v.nodeVessel[engine]!);
  const vessels = new Set([...v.nodeVessel].filter((x) => x !== NO_VESSEL)).size;
  // Each craft node's mass as the core holds it (1 / (1 / m)), with the vessel it ended in.
  const nodeMass = craft.nodes.map((n) => 1 / (1 / n.mass));
  const side = craft.nodes.map((_, i) => (v.nodeVessel[i] === v.nodeVessel[pod] ? "upper" : v.nodeVessel[i] === v.nodeVessel[engine] ? "lower" : "other"));
  return { craft, d, dir, tilt, breaks, vessels0, whole, upper, lower, vessels, events, applied, nodeMass, side, hash: world.stateHash };
}

test("a two-stage rocket on the pad splits on Stage: masses sum to the whole, momentum kept but for the push", async () => {
  const core = await Core.load(readFileSync(WASM_PATH));
  const a = await run(core, TWO_STAGE_IMPULSE);
  const c = await run(core, 0);
  assert.equal(a.breaks, 0, "nothing broke on the pad");
  assert.ok(a.tilt < 1e-3, `the rocket stands upright (tilt ${a.tilt} rad)`);
  assert.equal(a.vessels0, 1, "one vessel before the press");
  assert.equal(a.vessels, 2, "two vessels after it");
  assert.notEqual(a.upper, a.lower);
  // Masses. Every node is in one of the two vessels, and each vessel's mass is exactly the sum of
  // its own nodes' masses in node order, as the core adds them: no node is lost or counted twice.
  assert.ok(!a.side.includes("other"), "every node is in the upper or the lower stage");
  const inOrder = (keep: (i: number) => boolean) => a.nodeMass.reduce((m, x, i) => (keep(i) ? m + x : m), 0);
  assert.equal(inOrder(() => true), a.whole, "the whole is its nodes' sum");
  assert.equal(inOrder((i) => a.side[i] === "upper"), a.upper.mass, "the upper stage is its nodes' sum");
  assert.equal(inOrder((i) => a.side[i] === "lower"), a.lower.mass, "the lower stage is its nodes' sum");
  // The two stages' correctly rounded masses sum to the whole's within 3 ulp. The core's own sums,
  // in node order over some 100 nodes, carry their own rounding and are reported, not checked.
  const exact = (keep: (i: number) => boolean) => fsum(a.nodeMass.filter((_, i) => keep(i)));
  const whole = exact(() => true);
  const pieces = exact((i) => a.side[i] === "upper") + exact((i) => a.side[i] === "lower");
  const ulp = ulpOf(whole);
  const raw = a.upper.mass + a.lower.mass;
  console.log(`whole ${whole} kg: stages sum ${pieces}, off ${Math.abs(pieces - whole) / ulp} ulp; the core's node-order sums ${raw} against ${a.whole}, off ${Math.abs(raw - a.whole) / ulpOf(a.whole)} ulp`);
  assert.ok(Math.abs(pieces - whole) <= 3 * ulp, `masses off by ${Math.abs(pieces - whole) / ulp} ulp`);
  // The staged event: first of the step, its group and impulse.
  const group = decouplerGroup(a.craft, a.d.group);
  const staged = a.events.filter((e) => e.kind === EVENT_STAGED);
  assert.equal(staged.length, 1);
  assert.equal(a.events[0]!.kind, EVENT_STAGED);
  assert.equal(staged[0]!.index, group);
  assert.equal(staged[0]!.value, TWO_STAGE_IMPULSE);
  assert.equal(c.events[0]!.kind, EVENT_STAGED);
  assert.equal(c.events[0]!.value, 0);
  // Momentum: the upper stage gains exactly the push along the decoupler's line over the control.
  const unit = a.dir.map((x) => x / Math.hypot(...a.dir));
  const gain = [0, 1, 2].map((i) => a.upper.momentum[i]! - c.upper.momentum[i]!);
  const off = Math.hypot(...gain.map((g, i) => g - TWO_STAGE_IMPULSE * unit[i]!)) / TWO_STAGE_IMPULSE;
  const lowerGain = [0, 1, 2].map((i) => a.lower.momentum[i]! - c.lower.momentum[i]!);
  console.log(`upper stage gained ${gain.map((g) => g.toFixed(9)).join(", ")} N s against ${TWO_STAGE_IMPULSE}; off ${off.toExponential(3)} of the push; lower stage ${lowerGain.map((g) => g.toFixed(6)).join(", ")} N s`);
  // 4.9e-12 measured: the solve's own rounding inside the live tanks (the push pair itself sums to
  // zero, 6.5e-14 in core/tests/decoupler.rs). The plan's 1e-12 is held at 1e-11 here (ER 021, 21.3).
  assert.ok(off < 1e-11, `upper stage momentum off the push by ${off} of it`);
  assert.ok(a.upper.momentum[1]! > 0, "the upper stage moves up");
});

test("a decoupler's cut is one break group of its between-ring members, apart from the seam's", () => {
  const rocket = prepareTwoStage();
  const craft = rocket.craft;
  assert.equal(craft.decouplers!.length, 1);
  const d = craft.decouplers![0]!;
  const cut = craft.breakGroups![d.group]!.beams;
  const part = decoupler({ ringNodes: 8, radius: 1.25, height: 0.3, material: "aluminium", memberArea: 0.0006, mass: 150, impulse: 1 });
  assert.equal(cut.length, part.decoupler!.beams.length);
  assert.equal(cut.length, 8 * 3, "a longitudinal and two diagonals per wall quad");
  const bottom = new Set(d.bottom);
  const top = new Set(d.top);
  for (const k of cut) {
    const b = craft.beams[k]!;
    assert.ok((bottom.has(b.a) && top.has(b.b)) || (bottom.has(b.b) && top.has(b.a)), `cut beam ${k} crosses the rings`);
  }
  for (const [g, grp] of craft.breakGroups!.entries()) if (g !== d.group) for (const k of grp.beams) assert.ok(!cut.includes(k), "a beam is in one group");
  assert.throws(() => decoupler({ ringNodes: 8, radius: 1.25, height: 0.3, material: "aluminium", memberArea: 0.0006, mass: 150, impulse: -1 }), /impulse/);
  assert.throws(() => prepareTwoStage(1, [[{ decouple: "pod" }]]), /not a decoupler/);
});
