/**
 * Plan 014, phase 14.7: the example scenes of the craft page (`src/mech-scenes.ts`) run headless,
 * with their buttons, and their recordings are what this build makes. J7 (one hash on 1, 2 and 8
 * threads in any task order) is `core/tests/mech_scenes.rs`, which replays the same fixtures natively.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { catchScene, STOCK } from "../src/catch-scenes.ts";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { scenarioFor, type Scenario } from "../src/craft-page.ts";
import { prepareFlight } from "../src/flight.ts";
import { compactHopperText, HOPPER_LOCK_BREAK, legMech, MECH_RECORDINGS, recordMech } from "../src/mech-scenes.ts";
import { loadCraft, saveCraft } from "../src/parts/craft-file.ts";
import { decodeRecording, encodeRecording, replayRecording } from "../src/recording.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const loadCore = async (): Promise<Core> => Core.load(new Uint8Array(readFileSync(WASM_PATH)));
const fixtureText = (n: string): string => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const fixtureBytes = (n: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));
const OPTS = { hopperText: fixtureText("hopper.craft.json"), planeText: fixtureText("plane.craft.json") };
const KINDS = { "mech-unit.rcrd": "unit", "mech-arm.rcrd": "arm", "mech-legs.rcrd": "legs", "mech-gear.rcrd": "gear", "mech-catch.rcrd": "catch" } as const;

/** A scene on a fresh world, stepped with its script and presses. */
function play(core: Core, s: Scenario) {
  const world = new World(core);
  assert.equal(world.apply(s.flight.setup).rejected, 0);
  let step = 0;
  const go = (n: number, press: string[] = []): void => {
    for (let k = 0; k < n; k++, step++) {
      const b = new CommandBatch();
      s.script?.(b, step);
      if (k === 0) for (const id of press) s.mech!.press(b, id, step);
      assert.equal(world.apply(b).rejected, 0);
      world.step();
    }
  };
  const node = (id: string, k: number): [number, number, number] => {
    const i = s.flight.loaded.craft.tree.find((t) => t.id === id)!.nodeOf[k]!;
    const p = world.positions();
    return [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!];
  };
  /** The strut hinges' angles (the wheels' hubs spin freely and say nothing about the fold). */
  const struts = (): number[] => {
    const a = world.joints().angle;
    return s.flight.loaded.craft.joints.flatMap((j, k) => (s.flight.loaded.craft.tree[j.child]!.id.endsWith("Strut") ? [a[k]!] : []));
  };
  return { world, go, node, struts, step: () => step };
}

test("the fixtures are what this build records, and replay in WebAssembly", async () => {
  const core = await loadCore();
  for (const f of MECH_RECORDINGS) {
    const fixture = fixtureBytes(f.file);
    const rec = recordMech(core, scenarioFor(KINDS[f.file as keyof typeof KINDS], OPTS.hopperText, OPTS), f.steps, f.presses);
    assert.deepEqual(encodeRecording(rec), fixture, `${f.file} is what this build records (run scripts/mech-recordings.mjs after a change)`);
    assert.ok(fixture.length < 150_000, `${f.file}: ${fixture.length} bytes`);
    const replay = replayRecording(() => new World(core), decodeRecording(fixture));
    assert.ok(replay.ok, `${f.file} replays`);
    assert.equal(replay.hash, rec.finalHash);
  }
});

test("the unit rover's buttons drive it straight, round a circle, and stop it", async () => {
  const core = await loadCore();
  const r = play(core, scenarioFor("unit", OPTS.hopperText, OPTS));
  const c = (): [number, number, number] => r.node("chassis", 0);
  r.go(240);
  const a = c();
  r.go(300, ["drive"]);
  const b = c();
  const v = Math.hypot(b[0] - a[0], b[2] - a[2]) / 5;
  r.go(300, ["left"]);
  const d = c();
  r.go(180, ["brake"]);
  const e = c();
  r.go(60);
  const f = c();
  const creep = Math.hypot(f[0] - e[0], f[2] - e[2]);
  console.log(`unit scene: ${v.toFixed(3)} m/s straight, circle moved ${Math.hypot(d[0] - b[0], d[2] - b[2]).toFixed(2)} m from the straight's end, creeps ${creep.toFixed(3)} m in 1 s after the brake`);
  assert.ok(Math.abs(v - 0.8) < 0.3, `speed ${v}`);
  assert.ok(Math.hypot(d[0] - b[0], d[2] - b[2]) > 0.5, "the circle button moves the rover");
  assert.ok(creep < 0.1, `still rolling ${creep} m`);
  r.world.free();
});

test("the arm's buttons lift the block, lock it, and lower it", async () => {
  const core = await loadCore();
  const r = play(core, scenarioFor("arm", OPTS.hopperText, OPTS));
  r.go(200);
  const rest = r.node("armBlock", 3)[1];
  r.go(400, ["reach"]);
  const up = r.node("armBlock", 3)[1];
  r.go(1, ["lock"]);
  r.go(600);
  const held = r.node("armBlock", 3)[1];
  r.go(1, ["lower"]);
  r.go(500);
  const down = r.node("armBlock", 3)[1];
  console.log(`arm scene: block up ${(up - rest).toFixed(3)} m, sank ${((up - held) * 1000).toFixed(2)} mm locked, back down to ${(down - rest).toFixed(3)} m from rest`);
  assert.ok(up - rest > 1, `rose ${up - rest}`);
  assert.ok(Math.abs(held - up) < 0.01, `sank ${up - held}`);
  assert.ok(Math.abs(down - rest) < 0.05, `lowered to ${down - rest} from rest`);
  r.world.free();
});

test("the hopper's compact legs take the 3 m/s drop and kneel on Retract; Deploy swings them out in the air", async () => {
  const core = await loadCore();
  const ground = play(core, scenarioFor("legs", OPTS.hopperText, OPTS));
  ground.go(400);
  const standing = ground.node("tank", 0)[1];
  const settled = ground.struts();
  ground.go(1, ["retract"]);
  ground.go(250);
  const knelt = ground.struts();
  const kneeling = ground.node("tank", 0)[1];
  ground.go(1, ["deploy"]);
  ground.go(400);
  const pushed = ground.struts();
  const swing = (x: number[], y: number[]): number => Math.max(...x.map((v, i) => Math.abs(v - y[i]!)));
  ground.world.free();
  // High up, with nothing to lift, the same two buttons fold the struts and swing them back out.
  const flown = scenarioFor("legs", OPTS.hopperText, OPTS);
  const high = prepareFlight(saveCraft({ ...loadCraft(compactHopperText(OPTS.hopperText)).file, place: { x: 0, y: 2000, z: 0, yaw: 0, pitch: 0 } }));
  const { mech, script } = legMech(high.loaded.craft, HOPPER_LOCK_BREAK);
  const air = play(core, { ...flown, flight: high, mech, script });
  air.go(30);
  const out = air.struts();
  air.go(1, ["retract"]);
  air.go(200);
  const folded = air.struts();
  air.go(1, ["deploy"]);
  air.go(300);
  const back = air.struts();
  console.log(`legs scene: tank ${standing.toFixed(3)} m standing, ${kneeling.toFixed(3)} m kneeling; on the ground Deploy stalls ${swing(settled, pushed).toFixed(3)} rad short; in the air fold ${swing(out, folded).toFixed(3)} rad, back within ${swing(out, back).toFixed(3)} rad`);
  assert.ok(swing(settled, knelt) > 0.3, "retract folds the legs");
  assert.ok(swing(out, folded) > 2, "retract folds the struts in the air");
  assert.ok(swing(out, back) < 0.05, "deploy swings them back out in the air");
  air.world.free();
});

test("the catch tower holds the dropped booster upright after Drop, with the arms locked", async () => {
  const core = await loadCore();
  const r = play(core, scenarioFor("catch", OPTS.hopperText, OPTS));
  const span = catchScene(STOCK).scene.spans[1]!;
  const booster = (): { y: number; w: number; h: number; moved: number } => {
    const p = r.world.positions();
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < span.nodes; i++) {
      xs.push(p[3 * (span.node0 + i)]!);
      ys.push(p[3 * (span.node0 + i) + 1]!);
    }
    return { y: ys.reduce((a, b) => a + b, 0) / ys.length, w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), moved: 0 };
  };
  r.go(120);
  const hanging = booster();
  r.go(1, ["drop"]);
  r.go(540);
  const before = booster();
  r.go(60);
  const held = booster();
  const angles = Array.from(r.world.joints().angle).slice(0, 2);
  const hold = [...angles];
  r.go(600);
  const later = Array.from(r.world.joints().angle).slice(0, 2);
  console.log(`catch scene: hangs at y ${hanging.y.toFixed(2)} m pinned; after Drop y ${held.y.toFixed(2)} m, ${held.w.toFixed(2)} m wide, ${held.h.toFixed(2)} m tall, moved ${Math.abs(held.y - before.y).toFixed(4)} m in the last second; arms ${angles.map((a) => a.toFixed(3)).join(", ")} rad`);
  assert.ok(hanging.y - held.y > 1.5 && hanging.h > 11.5, `the booster hangs ${hanging.y - held.y} m above where Drop leaves it`);
  assert.ok(held.y > 30 && held.y < 36, `the booster is held on the arms (mean y ${held.y})`);
  assert.ok(held.h > 11.5 && held.w < 5, `the booster is upright (${held.w} wide, ${held.h} tall)`);
  assert.ok(Math.abs(held.y - before.y) < 0.05, `the booster is at rest (${held.y - before.y} m in a second)`);
  assert.ok(Math.abs(booster().y - held.y) < 0.05, "still held 10 s later");
  for (const [i, a] of later.entries()) assert.ok(Math.abs(a - hold[i]!) < 0.02, `arm ${i} holds its angle`);
  r.world.free();
});

test("the plane's gear retracts and extends in flight", async () => {
  const core = await loadCore();
  const r = play(core, scenarioFor("gear", OPTS.hopperText, OPTS));
  const j = r.struts;
  r.go(30);
  const out = j();
  r.go(120, ["retract"]);
  const folded = j();
  r.go(200, ["deploy"]);
  const back = j();
  const swing = (x: number[], y: number[]): number => Math.max(...x.map((v, i) => Math.abs(v - y[i]!)));
  console.log(`gear scene: retract moves a joint ${swing(out, folded).toFixed(3)} rad, deploy returns within ${swing(out, back).toFixed(3)} rad`);
  assert.ok(swing(out, folded) > 0.5, "retract folds the gear");
  assert.ok(swing(out, back) < 0.15, "deploy extends it again");
  r.world.free();
});
