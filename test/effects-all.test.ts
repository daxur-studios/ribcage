/**
 * Purpose: plan 009, phase 9.9. The whole visual layer (the page's FxRig: tear, gap sparks, debris, triggers,
 * ball-water, dust) runs in four reference scenes in the headless harness: the plane's hard pull, the hopper's
 * hop and landing on sand, the pod entering the sea, the rover on sand. Per scene it measures the layer's mean
 * cost over every frame against the 2 ms budget, the core step time with the layer on and off, and checks the
 * hash is the same on and off. The CPU share at each start is printed so a noisy number can be read for what it is.
 * Value: the budget, the wall and the "zero change to the core" claim are proved on one set of numbers.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import os from "node:os";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { craftPanels } from "../src/craft-panels.ts";
import { FxRig, type PageReads, type RigCraft, type RigWorld } from "../src/fx-rig.ts";
import { GROUNDS, placeGround, placeSurface, roverField, ROVER_CAP, ROVER_PARAMS, ROVER_ROTOR, ROVER_SETTLE_STEPS } from "../src/ground-scenes.ts";
import { HOP_STEPS, hopCommands, partNodes, prepareHop } from "../src/landing.ts";
import { compileCraft } from "../src/parts/assemble.ts";
import { loadCraft } from "../src/parts/craft-file.ts";
import { compileRover, driveRover, rover } from "../src/parts/rover.ts";
import { preparePlaneFlight } from "../src/plane-flight.ts";
import { LoadPilot, pullSchedule, trimAt } from "../src/plane-load.ts";
import { addSea, atSurface, podCraft, SEA, seaWater, SPLASH_HEIGHT } from "../src/water-scenes.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const PLANE = readFileSync(new URL("./fixtures/plane.craft.json", import.meta.url), "utf8");
const HOPPER = readFileSync(new URL("./fixtures/hopper.craft.json", import.meta.url), "utf8");
let corePromise: Promise<Core> | null = null;
const loadCore = () => (corePromise ??= Core.load(new Uint8Array(readFileSync(WASM_PATH))));
const BUDGET_MS = 2;
const ROUNDS = 3;

interface Built {
  world: World;
  craft: RigCraft | null;
  rigWorld: RigWorld;
  groups?: RigCraft["groups"];
  drive(batch: CommandBatch, s: number): void;
}

interface Scene {
  name: string;
  steps: number;
  build(core: Core): Built;
}

const sand = GROUNDS.find((g) => g.name === "sand")!;

const SCENES: Scene[] = [
  {
    name: "plane hard pull",
    steps: 340,
    build(core) {
      const loaded = loadCraft(PLANE);
      const flight = preparePlaneFlight(PLANE, { speed: 180, trim: trimAt(loaded.craft, 180) });
      const world = new World(core);
      world.apply(flight.setup);
      const pilot = new LoadPilot(flight, pullSchedule(120, 6, 10));
      const craft: RigCraft = { panels: craftPanels(loaded.craft), beamEnds: Uint32Array.from(world.snapshot().beams.ends), segments: world.segments(), engines: loaded.craft.thrusters.map((t) => ({ nodes: [t.tail, t.head] })), groups: [] };
      return { world, craft, rigWorld: {}, drive: (b, s) => pilot.commands(b, world, s + 1) };
    },
  },
  {
    name: "hopper hop and hard landing on sand",
    steps: HOP_STEPS,
    build(core) {
      const hop = prepareHop(HOPPER);
      placeSurface(hop.flight.setup, hop.flight.field, sand);
      const craft0 = hop.flight.loaded.craft;
      const world = new World(core);
      world.apply(hop.flight.setup);
      const feet = [0, 1, 2, 3].flatMap((l) => partNodes(craft0, `leg${l}`));
      const craft: RigCraft = { panels: craftPanels(craft0), beamEnds: Uint32Array.from(world.snapshot().beams.ends), segments: world.segments(), engines: craft0.thrusters.map((t) => ({ nodes: [t.tail, t.head] })), groups: [{ nodes: feet }] };
      return { world, craft, rigWorld: { groundRow: 1 }, drive: (b, s) => hopCommands(b, hop, s) };
    },
  },
  {
    name: "pod entering the sea",
    steps: 900,
    build(core) {
      const loaded = loadCraft(atSurface(core, podCraft(HOPPER, SPLASH_HEIGHT), SEA));
      const setup = new CommandBatch();
      compileCraft(setup, loaded.craft, { segments: true, rigid: true, aero: true, hull: true });
      setup.setSleeping(true);
      addSea(setup, SEA);
      const world = new World(core);
      world.apply(setup);
      const hull = loaded.craft.nodes.map((_, i) => i);
      const craft: RigCraft = { panels: craftPanels(loaded.craft), beamEnds: Uint32Array.from(world.snapshot().beams.ends), segments: world.segments(), engines: [], groups: [{ nodes: hull }] };
      return { world, craft, rigWorld: { water: seaWater(SEA) }, drive: () => {} };
    },
  },
  {
    name: "rover on sand",
    steps: ROVER_SETTLE_STEPS + 600,
    build(core) {
      const r = rover(ROVER_PARAMS);
      const setup = new CommandBatch();
      placeGround(setup, roverField(), sand);
      compileRover(setup, r);
      const world = new World(core);
      world.apply(setup);
      return {
        world,
        craft: null,
        rigWorld: { groundRow: 1 },
        groups: r.wheels.map((w) => ({ nodes: w.nodes })),
        drive: (b, s) => {
          if (s === ROVER_SETTLE_STEPS) driveRover(b, r, ROVER_ROTOR, ROVER_CAP);
        },
      };
    },
  },
];

/** Share of all cores busy over 300 ms, from the OS counters. */
async function cpuShare(): Promise<number> {
  const sum = () => os.cpus().reduce((a, c) => ({ idle: a.idle + c.times.idle, all: a.all + c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq }), { idle: 0, all: 0 });
  const a = sum();
  await new Promise((r) => setTimeout(r, 300));
  const b = sum();
  return 1 - (b.idle - a.idle) / Math.max(1, b.all - a.all);
}

interface Run {
  hash: string;
  layerMs: number;
  stepMs: number;
  frames: number;
  seams: number;
  balls: number;
  dust: number;
  debris: number;
}

/** The rover is not a craft file, so it has no panel set: the same effects run over an empty one (every effect still runs, the tear mesh has nothing to cut). */
function rigFor(b: Built): FxRig {
  const { world } = b;
  const base = Float64Array.from(world.positions());
  const panels = {
    rest: base,
    positions: base.slice(),
    normals: new Float64Array(base.length),
    colours: new Float32Array(base.length),
    indices: new Uint32Array(0),
    binding: { nodes: new Uint32Array(0), weights: new Float32Array(0), restNormal: new Float32Array(0) },
    cellOf: new Uint32Array(0),
    panelStart: [0, 0],
  } as never;
  const craft: RigCraft = b.craft ?? { panels, beamEnds: Uint32Array.from(world.snapshot().beams.ends), segments: world.segments(), engines: [], groups: b.groups ?? [] };
  return new FxRig(craft, b.rigWorld);
}

async function run(core: Core, scene: Scene, on: boolean): Promise<Run> {
  const built = scene.build(core);
  const { world } = built;
  try {
    const rig = on ? rigFor(built) : null;
    let stepMs = 0;
    for (let s = 0; s < scene.steps; s++) {
      const batch = new CommandBatch();
      built.drive(batch, s);
      world.apply(batch);
      const t = performance.now();
      world.step();
      stepMs += performance.now() - t;
      if (!rig) continue;
      const vessels = world.vessels();
      const reads: PageReads = { step: s + 1, positions: world.positions(), events: world.events(), vessels, pairs: world.craftPairs(), props: Array.from({ length: vessels.ids }, (_, v) => world.vesselProps(v)), grid: world.deformGrid() };
      rig.feed(reads);
    }
    return { hash: String(world.stateHash), layerMs: rig ? rig.ms / rig.frames : 0, stepMs: stepMs / scene.steps, frames: rig?.frames ?? 0, seams: rig?.tracker.dump().length ?? 0, balls: rig?.balls.spawned ?? 0, dust: rig?.dust.spawned ?? 0, debris: rig?.debris.spawned ?? 0 };
  } finally {
    world.free();
  }
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

test("the whole layer, all effects on, in the four reference scenes: mean cost under 2 ms, core step time unchanged, hash equal on and off", { timeout: 1_200_000 }, async () => {
  const core = await loadCore();
  for (const scene of SCENES) {
    const share = await cpuShare();
    const offs: Run[] = [];
    const ons: Run[] = [];
    for (let i = 0; i < ROUNDS; i++) {
      offs.push(await run(core, scene, false));
      ons.push(await run(core, scene, true));
    }
    for (const r of [...ons, ...offs]) assert.equal(r.hash, offs[0]!.hash, `${scene.name}: the layer changed the core's state`);
    const layers = ons.map((r) => r.layerMs);
    const stepOn = median(ons.map((r) => r.stepMs));
    const stepOff = median(offs.map((r) => r.stepMs));
    console.log(`# ${scene.name}: layer mean ${median(layers).toFixed(4)} ms/frame (median of ${ROUNDS} runs, worst ${Math.max(...layers).toFixed(4)}, ${ons[0]!.frames} frames); core step on ${stepOn.toFixed(4)} off ${stepOff.toFixed(4)} ms; CPU share at start ${(share * 100).toFixed(0)}%; open seams ${ons[0]!.seams}, debris ${ons[0]!.debris}, balls ${ons[0]!.balls}, dust ${ons[0]!.dust}`);
    assert.ok(Math.max(...layers) < BUDGET_MS, `${scene.name}: the layer is over ${BUDGET_MS} ms`);
    assert.ok(stepOn < stepOff * 1.15 + 0.02, `${scene.name}: core step time changed with the layer on (${stepOn} vs ${stepOff})`);
  }
});
