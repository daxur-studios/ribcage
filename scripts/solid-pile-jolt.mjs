// Plan 031, phase 31.0: the outside reference for the solid-box target. The same pile as
// `core/examples/solid_baseline.rs` (200 boxes of 1 m and 200 kg, a 5 by 5 grid 1.6 m apart
// across and 1.5 m apart up, odd layers shifted 0.3 m, friction 0.5, 60 Hz, 600 steps), built
// from Jolt Physics' single-threaded WebAssembly build as one box shape per crate, and timed in
// the same three windows: fall (steps 1 to 60), landing (61 to 240) and rest (481 to 600).
//
// Usage: node scripts/solid-pile-jolt.mjs --jolt <path to the jolt-physics npm package>
//        [--boxes N] [--runs R]
// Jolt is not a dependency of this repository: pass the folder of a local copy of the package.
// Runs each sleep setting `--runs` times and keeps the fastest; prints one progress line per run.

import { pathToFileURL } from "node:url";
import { join } from "node:path";

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : fallback;
};
const joltDir = arg("--jolt");
if (!joltDir) throw new Error("pass --jolt <folder of the jolt-physics package>");
const boxes = Number(arg("--boxes", "200"));
const runs = Number(arg("--runs", "3"));
const STEPS = 600;
const WINDOWS = [[1, 60, "fall"], [61, 240, "landing"], [481, 600, "rest"]];

const initJolt = (await import(pathToFileURL(join(joltDir, "dist", "jolt-physics.wasm.js")).href)).default;
const Jolt = await initJolt();

function run(sleep) {
  const settings = new Jolt.JoltSettings();
  settings.mMaxBodies = boxes + 16;
  settings.mMaxBodyPairs = 8192;
  settings.mMaxContactConstraints = 8192;
  const pairs = new Jolt.ObjectLayerPairFilterTable(2);
  pairs.EnableCollision(0, 1);
  pairs.EnableCollision(1, 1);
  const bp = new Jolt.BroadPhaseLayerInterfaceTable(2, 2);
  bp.MapObjectToBroadPhaseLayer(0, new Jolt.BroadPhaseLayer(0));
  bp.MapObjectToBroadPhaseLayer(1, new Jolt.BroadPhaseLayer(1));
  settings.mObjectLayerPairFilter = pairs;
  settings.mBroadPhaseLayerInterface = bp;
  settings.mObjectVsBroadPhaseLayerFilter = new Jolt.ObjectVsBroadPhaseLayerFilterTable(bp, 2, pairs, 2);
  const jolt = new Jolt.JoltInterface(settings);
  Jolt.destroy(settings);
  const system = jolt.GetPhysicsSystem();
  system.SetGravity(new Jolt.Vec3(0, -9.81, 0));
  const bodies = system.GetBodyInterface();

  const ground = new Jolt.BodyCreationSettings(
    new Jolt.BoxShape(new Jolt.Vec3(200, 0.5, 200), 0.05, null),
    new Jolt.RVec3(0, -0.5, 0), new Jolt.Quat(0, 0, 0, 1), Jolt.EMotionType_Static, 0);
  ground.mFriction = 0.5;
  bodies.AddBody(bodies.CreateBody(ground).GetID(), Jolt.EActivation_DontActivate);

  const shape = new Jolt.BoxShape(new Jolt.Vec3(0.5, 0.5, 0.5), 0.05, null);
  const ids = [];
  for (let k = 0; k < boxes; k++) {
    const layer = Math.floor(k / 25), cell = k % 25;
    const shift = layer % 2 === 1 ? 0.3 : 0;
    // The lattice box's lowest node centre sits 0.15 m up with a 0.1 m radius: its bottom is at 0.05 m.
    const x = (cell % 5) * 1.6 - 3.2 + shift + 0.5;
    const y = 0.05 + layer * 1.5 + 0.5;
    const z = Math.floor(cell / 5) * 1.6 - 3.2 + shift + 0.5;
    const c = new Jolt.BodyCreationSettings(shape, new Jolt.RVec3(x, y, z), new Jolt.Quat(0, 0, 0, 1),
      Jolt.EMotionType_Dynamic, 1);
    c.mOverrideMassProperties = Jolt.EOverrideMassProperties_CalculateInertia;
    c.mMassPropertiesOverride.mMass = 200;
    c.mFriction = 0.5;
    c.mAllowSleeping = sleep;
    const body = bodies.CreateBody(c);
    Jolt.destroy(c);
    bodies.AddBody(body.GetID(), Jolt.EActivation_Activate);
    ids.push(body.GetID());
  }

  const ms = new Float64Array(STEPS + 1);
  for (let s = 1; s <= STEPS; s++) {
    const t = performance.now();
    jolt.Step(1 / 60, 1);
    ms[s] = performance.now() - t;
  }
  let awake = 0, lowest = Infinity, highest = -Infinity;
  for (const id of ids) {
    if (bodies.IsActive(id)) awake++;
    const y = bodies.GetPosition(id).GetY();
    lowest = Math.min(lowest, y);
    highest = Math.max(highest, y);
  }
  const windowMs = WINDOWS.map(([a, b]) => {
    let sum = 0;
    for (let s = a; s <= b; s++) sum += ms[s];
    return sum / (b - a + 1);
  });
  Jolt.destroy(jolt);
  return { windowMs, awake, lowest, highest };
}

console.log(`jolt-physics single-threaded wasm, node ${process.version}; boxes ${boxes}, ${STEPS} steps at 60 Hz`);
const total = 2 * runs;
let done = 0;
for (const sleep of [false, true]) {
  let best = null;
  for (let r = 0; r < runs; r++) {
    console.log(JSON.stringify({ type: "progress", done, total, unit: "steps", message: `steps: sleeping ${sleep}` }));
    const out = run(sleep);
    done++;
    const sum = (o) => o.windowMs.reduce((a, b) => a + b, 0);
    if (!best || sum(out) < sum(best)) best = out;
  }
  const [fall, landing, rest] = best.windowMs.map((v) => v.toFixed(3));
  console.log(`sleeping ${sleep}: fall ${fall} ms, landing ${landing} ms, rest ${rest} ms per step; ` +
    `awake at end ${best.awake}/${boxes}; centre heights ${best.lowest.toFixed(2)} to ${best.highest.toFixed(2)} m`);
}
