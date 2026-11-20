// Purpose: the milestone 6 timing table (plan 006, phase 6.13): the reference plane, the hopper's hop
// and the tall rocket with the air on and off: nodes, beams, aero elements, substeps and
// milliseconds per step in Node (WebAssembly). It also writes each air-on run as a recording into
// the output folder, for the native air-pass timing (`cargo run --release -p beam-core --example
// aero_share -- --steps N <file>...`), which times the air pass by itself.
// Value: the one place air's cost is measured. "Air off" is the same recorded commands with the air
// and element commands (kinds 19 to 23) taken out, so only the air differs; for the plane that
// also means no lift (it falls), so its off row is a cost reading and not a flight.
// Usage: node --experimental-strip-types scripts/aero-timing.mjs [repeats] [outDir]
//   (needs the release WebAssembly build; default 5 repeats, artifacts/timing-air)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repeats = Number(process.argv[2] ?? 5);
const outDir = process.argv[3] ?? join(root, 'artifacts', 'timing-air');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { World } = await src('world.ts');
const { CommandBatch, COMMAND_BYTES } = await src('commands.ts');
const { Recorder, encodeRecording, decodeRecording } = await src('recording.ts');
const { scenarioFor } = await src('craft-page.ts');
const { HOP_STEPS } = await src('landing.ts');
const { END_STEP } = await src('tall-rocket.ts');

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const fixture = (n) => readFileSync(join(root, 'test', 'fixtures', n), 'utf8');
mkdirSync(outDir, { recursive: true });

const PLANE_STEPS = 900;

/** Runs a scenario script into a recording (air on). */
function record(scenario, steps) {
  const world = new World(core);
  const rec = new Recorder(world);
  rec.setup(scenario.flight.setup);
  for (let s = 0; s < steps; s++) {
    const b = new CommandBatch();
    scenario.script?.(b, s);
    rec.step(b);
  }
  const r = rec.finish();
  world.free();
  return r;
}

/** The first `steps` steps of the committed circuit recording. */
function planeRecording() {
  const full = decodeRecording(new Uint8Array(readFileSync(join(root, 'test', 'fixtures', 'plane-circuit.rcrd'))));
  const world = new World(core);
  const rec = new Recorder(world);
  rec.setup(CommandBatch.fromBytes(full.lists[0]));
  for (let s = 1; s <= PLANE_STEPS; s++) rec.step(CommandBatch.fromBytes(full.lists[s]));
  const r = rec.finish();
  world.free();
  return r;
}

/** The lists with every air and aero element command (kinds 19 to 23) taken out. */
function withoutAir(rec) {
  const strip = (l) => {
    const v = new DataView(l.buffer, l.byteOffset, l.byteLength);
    const keep = [];
    for (let o = 0; o < l.byteLength; o += COMMAND_BYTES) {
      const kind = v.getUint32(o, true);
      if (kind < 19 || kind > 23) keep.push(l.subarray(o, o + COMMAND_BYTES));
    }
    const out = new Uint8Array(keep.length * COMMAND_BYTES);
    keep.forEach((k, i) => out.set(k, i * COMMAND_BYTES));
    return out;
  };
  return { ...rec, lists: rec.lists.map(strip) };
}

/** Plays the lists on a fresh world so the recording carries its own checkpoints and hash. */
function reRecord(rec) {
  const world = new World(core);
  const r = new Recorder(world);
  r.setup(CommandBatch.fromBytes(rec.lists[0]));
  for (let s = 1; s <= rec.steps; s++) r.step(CommandBatch.fromBytes(rec.lists[s]));
  const out = r.finish();
  world.free();
  return out;
}

/** Plays a recording once; returns the mean ms per step and the substep figures. */
function play(rec) {
  const world = new World(core);
  world.apply(CommandBatch.fromBytes(rec.lists[0]));
  const nodes = world.nodeCount, beams = world.beamCount;
  let ms = 0, sub = 0, maxSub = 0;
  for (let s = 1; s <= rec.steps; s++) {
    const l = rec.lists[s];
    if (l.byteLength > 0) world.apply(CommandBatch.fromBytes(l));
    const t0 = performance.now();
    const n = world.step();
    ms += performance.now() - t0;
    sub += n;
    maxSub = Math.max(maxSub, n);
  }
  const elements = world.aero().force.length / 3;
  const hash = world.stateHash;
  world.free();
  return { nodes, beams, elements, msPerStep: ms / rec.steps, meanSub: sub / rec.steps, maxSub, hash };
}

const runs = [
  ['plane', planeRecording()],
  ['hopper-hop', record(scenarioFor('hop', fixture('hopper.craft.json')), HOP_STEPS)],
  ['tall-rocket', record(scenarioFor('rocket', fixture('hopper.craft.json'), { rocketText: fixture('tall-rocket.craft.json') }), END_STEP)],
];

const rows = [];
for (const [name, on] of runs) {
  writeFileSync(join(outDir, `${name}.rcrd`), encodeRecording(on));
  const off = reRecord(withoutAir(on));
  writeFileSync(join(outDir, `${name}-off.rcrd`), encodeRecording(off));
  const best = (rec) => {
    const rs = Array.from({ length: repeats }, () => play(rec));
    return { ...rs[0], msPerStep: Math.min(...rs.map((r) => r.msPerStep)) };
  };
  const a = best(on), b = best(off);
  const air = ((a.msPerStep - b.msPerStep) / a.msPerStep) * 100;
  rows.push(`| ${name} | ${on.steps} | ${a.nodes} | ${a.beams} | ${a.elements} | ${a.meanSub.toFixed(1)} / ${a.maxSub} | ${b.meanSub.toFixed(1)} / ${b.maxSub} | ${a.msPerStep.toFixed(3)} | ${b.msPerStep.toFixed(3)} | ${air.toFixed(1)}% |`);
  console.error(`${name}: air on hash 0x${a.hash.toString(16)}, air off 0x${b.hash.toString(16)}`);
}
console.log('| run | steps | nodes | beams | aero elements | substeps on (mean / max) | substeps off | ms/step on | ms/step off | on minus off |\n|---|---|---|---|---|---|---|---|---|---|');
console.log(rows.join('\n'));
