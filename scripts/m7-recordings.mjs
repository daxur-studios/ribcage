// Purpose: plan 007, phase 7.11: record the milestone 7 timing scenes to .rcrd files so the native
// example `core/examples/m7_share.rs` can replay them: the rover on rock and on mud, the hopper's
// hard landing on sand, and the free climbing rocket of 7.7. (The raft and the plane already have
// fixtures: test/fixtures/raft-breach.rcrd and plane-circuit.rcrd.)
// Value: timing numbers for the milestone wrap, native, with each pass timed by itself.
// Usage: node --experimental-strip-types scripts/m7-recordings.mjs [outDir]
//   (needs the release WebAssembly build; default outDir is artifacts/timing-m7, gitignored)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] ?? join(root, 'artifacts', 'timing-m7');
mkdirSync(out, { recursive: true });
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { World } = await src('world.ts');
const { CommandBatch } = await src('commands.ts');
const { Recorder, encodeRecording } = await src('recording.ts');
const G = await src('ground-scenes.ts');
const { hopCommands, HOP_STEPS, prepareHop } = await src('landing.ts');
const { prepareFlight } = await src('flight.ts');
const { rover, compileRover, driveRover } = await src('parts/rover.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const hopper = readFileSync(join(root, 'test', 'fixtures', 'hopper.craft.json'), 'utf8');
const rocket = readFileSync(join(root, 'test', 'fixtures', 'tall-rocket.craft.json'), 'utf8');

function save(name, rec) {
  writeFileSync(join(out, `${name}.rcrd`), encodeRecording(rec));
  console.log(`${name}: ${rec.steps} steps, final hash ${rec.finalHash.toString(16)}`);
}

/** The rover scene of `runRover`, recorded. */
function recordRover(ground) {
  const field = G.roverField();
  const r = rover(G.ROVER_PARAMS);
  const world = new World(core);
  const rec = new Recorder(world);
  const setup = new CommandBatch();
  G.placeGround(setup, field, ground);
  compileRover(setup, r);
  if (rec.setup(setup).rejected !== 0) throw new Error('rover setup rejected');
  const total = G.ROVER_SETTLE_STEPS + G.ROVER_DRIVE_STEPS + G.ROVER_REST_STEPS;
  for (let s = 0; s < total; s++) {
    const b = new CommandBatch();
    if (s === G.ROVER_SETTLE_STEPS) driveRover(b, r, G.ROVER_ROTOR, G.ROVER_CAP);
    if (s === G.ROVER_SETTLE_STEPS + G.ROVER_DRIVE_STEPS) driveRover(b, r, 0, G.ROVER_CAP);
    rec.step(b);
  }
  const res = rec.finish();
  world.free();
  return res;
}

/** The hop of `runHop`, recorded. */
function recordHop(ground) {
  const hop = prepareHop(hopper);
  G.placeSurface(hop.flight.setup, hop.flight.field, ground);
  const world = new World(core);
  const rec = new Recorder(world);
  if (rec.setup(hop.flight.setup).rejected !== 0) throw new Error('hop setup rejected');
  for (let s = 0; s < HOP_STEPS; s++) {
    const b = new CommandBatch();
    hopCommands(b, hop, s);
    rec.step(b);
  }
  const res = rec.finish();
  world.free();
  return res;
}

/** The free climbing rocket of scripts/climb-timing.mjs: 10 s standing, then 60 s at full thrust. */
function recordClimb() {
  const setup = prepareFlight(rocket, undefined, { sleeping: true }).setup;
  const world = new World(core);
  const rec = new Recorder(world);
  if (rec.setup(setup).rejected !== 0) throw new Error('rocket setup rejected');
  for (let s = 0; s < 600 + 3600; s++) {
    const b = new CommandBatch();
    if (s === 600) b.setThrottle(0, 1);
    rec.step(b);
  }
  const res = rec.finish();
  world.free();
  return res;
}

save('rover-rock', recordRover(G.ROCK_GROUND));
save('rover-mud', recordRover(G.GROUNDS.find((g) => g.name === 'mud')));
save('hopper-sand', recordHop(G.GROUNDS.find((g) => g.name === 'sand')));
save('hopper-rock', recordHop(G.ROCK_GROUND));
save('climb', recordClimb());
