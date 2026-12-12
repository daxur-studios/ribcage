/**
 * Purpose: Plan 021, phase 21.7. The craft page's Rockets group runs, in Node, through the page's
 * own loop (the scene's script, then a Stage press, one command list a step, the world bound for
 * the scenes that read it). Three scenes are the milestone runs and end on their 21.6 hashes;
 * "Burn to empty" is new to the page and pins its own.
 * Value: what the page shows is what the tests checked, and the gauges read the world's tanks.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core, EVENT_BREAK, EVENT_FLAMEOUT, NO_VESSEL } from "../src/core.ts";
import { scenarioFor, type Scenario } from "../src/craft-page.ts";
import { BURN_EMPTY_STEPS, BURN_EMPTY_TANKS, gaugeText, nozzleRing, ROCKET_BURN_STEPS, ROCKET_KINDS, STAGE_FLIGHT_STEPS, TWO_STAGE_PRESS, TWO_STAGE_STEPS, type RocketKind } from "../src/rocket-page.ts";
import { World } from "../src/world.ts";
import { Checkpoints, heartbeat } from "./progress.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const ROCKET = readFileSync(new URL("./fixtures/tall-rocket.craft.json", import.meta.url), "utf8");

interface PageRun {
  hash: bigint;
  flameouts: number[];
  breaks: number;
  vessels: number;
  fuel: Float64Array;
  /** The vessel mass of each live vessel at the end. */
  masses: number[];
}

/** Runs a scene `steps` steps as the page does, pressing Stage before step `press` (if given). */
function runPage(core: Core, s: Scenario, steps: number, press = -1): PageRun {
  const w = new World(core);
  try {
    w.apply(s.flight.setup);
    s.bind?.(w);
    const out: PageRun = { hash: 0n, flameouts: [], breaks: 0, vessels: 0, fuel: new Float64Array(0), masses: [] };
    for (let k = 0; k < steps; k++) {
      const b = new CommandBatch();
      s.script?.(b, k);
      if (k === press) s.mech!.press(b, "stage", k);
      w.apply(b);
      w.step();
      for (const e of w.events()) {
        if (e.kind === EVENT_FLAMEOUT) out.flameouts.push(k);
        if (e.kind === EVENT_BREAK) out.breaks++;
      }
      if (k % 600 === 599) heartbeat((k + 1) / 60);
    }
    out.hash = w.stateHash;
    out.fuel = w.tankFuel();
    const ids = new Set([...w.vessels().nodeVessel].filter((x) => x !== NO_VESSEL));
    out.vessels = ids.size;
    out.masses = [...ids].map((v) => w.vesselProps(v).mass);
    return out;
  } finally {
    w.free();
  }
}

const hex = (h: bigint) => h.toString(16).padStart(16, "0");

test("the Rockets group: each scene runs through the page's loop, three on their 21.6 hashes", async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const scene = (k: RocketKind) => scenarioFor(k, "", { rocketText: ROCKET });
  const cp = new Checkpoints(ROCKET_KINDS.length, "scenes");

  // Burn to empty: the tank runs dry at 50 kg/s (600 kg, 12 s), the engine flames out once, the
  // tank part ends at its dry mass, and the clamped rocket holds together.
  {
    const s = scene("burnempty");
    const r = runPage(core, s, BURN_EMPTY_STEPS);
    const g = s.fuel!.tanks[0]!;
    console.log(`21.7 burnempty: flameout ${r.flameouts.join(",")}, fuel ${r.fuel[0]}, ${gaugeText(g, r.fuel[0]!)}, breaks ${r.breaks}, hash ${hex(r.hash)}`);
    assert.equal(r.flameouts.length, 1, "one flameout");
    assert.ok(Math.abs(r.flameouts[0]! - 720) <= 2, `flameout at 12 s (step ${r.flameouts[0]})`);
    assert.equal(r.fuel[0], 0, "the tank is empty");
    assert.equal(s.fuel!.tanks.length, BURN_EMPTY_TANKS.length);
    assert.equal(r.breaks, 0, "the clamped rocket holds");
    assert.equal(r.vessels, 1);
    // The vessel's mass leaves out the pinned nozzle ring.
    const craft = s.flight.loaded.craft;
    const pinned = nozzleRing(craft, "engine").reduce((a, n) => a + craft.nodes[n]!.mass, 0);
    const dry = craft.nodes.reduce((a, n) => a + n.mass, 0) - pinned;
    console.log(`21.7 burnempty: vessel ${r.masses[0]} kg, dry ${dry} kg`);
    assert.ok(Math.abs(r.masses[0]! - dry) / dry < 1e-3, `the rocket is back to its dry mass (${r.masses[0]} of ${dry} kg)`);
    assert.equal(hex(r.hash), "a38b518304970f5c", "burn to empty's hash");
    cp.next("burnempty");
  }
  // Tall rocket burn: runRocketBurn's scene, to the 21.6 tape's end.
  {
    const r = runPage(core, scene("rocketburn"), ROCKET_BURN_STEPS);
    console.log(`21.7 rocketburn: flameout ${r.flameouts.join(",")}, hash ${hex(r.hash)}`);
    assert.equal(hex(r.hash), "0e65a914460cfd4f", "the tall rocket burn's 21.6 hash");
    cp.next("rocketburn");
  }
  // Two-stage rocket: Stage pressed before step 120, as the 21.6 tape did; two vessels after.
  {
    const r = runPage(core, scene("twostage"), TWO_STAGE_STEPS, TWO_STAGE_PRESS);
    console.log(`21.7 twostage: vessels ${r.vessels}, hash ${hex(r.hash)}`);
    assert.equal(r.vessels, 2, "the Stage press splits the rocket");
    assert.equal(hex(r.hash), "c8265827d7673002", "the two-stage pad's 21.6 hash");
    cp.next("twostage");
  }
  // Two-stage flight: stages on its own at 400 m and ends on the 21.5 run's hash.
  {
    const r = runPage(core, scene("stageflight"), STAGE_FLIGHT_STEPS);
    console.log(`21.7 stageflight: flameouts ${r.flameouts.join(",")}, vessels ${r.vessels}, breaks ${r.breaks}, hash ${hex(r.hash)}`);
    assert.equal(hex(r.hash), "d923de23bfeb421f", "the two-stage flight's 21.6 hash");
    cp.next("stageflight");
  }
});
