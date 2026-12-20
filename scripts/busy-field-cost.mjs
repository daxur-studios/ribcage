// Purpose: what a field covered in small breakable blocks costs per step once they sleep, and what it
// costs while a rover ploughs through them (Plan 038, phase 38.0). WebAssembly on one thread, as the
// browser runs it. Each block is a one-bay aluminium truss cube, 0.8 m and 150 kg (8 nodes, its own vessel), live beams that
// bend and break. Needs `pnpm build:wasm`.
// Usage: ae queue run --exclusive --label "ribcage busy-field cost" -- node --experimental-strip-types scripts/busy-field-cost.mjs [counts...]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core, EVENT_PARK, EVENT_UNPARK } = await src('core.ts');
const { CommandBatch, COMMAND_BYTES } = await src('commands.ts');
const { World } = await src('world.ts');
const { append, at, compiled, contactBytes, counts, flagsAll, joinBytes } = await src('collision-scenes.ts');
const { onePartCraft } = await src('dock-scenes.ts');
const { ROVER_CAP, ROVER_PARAMS } = await src('ground-scenes.ts');
const { compileRover, driveRover, rover } = await src('parts/rover.ts');

// BUSY_SLEEP=park (default: resting islands frozen whole), sleep (segments go rigid only) or off.
const MODE = process.env.BUSY_SLEEP ?? 'park';
const COUNTS = process.argv.slice(2).map(Number).filter((n) => n > 0);
if (COUNTS.length === 0) COUNTS.push(0, 100, 400, 900);
const SPACING = 1.6;
const SETTLE = 360;
const TIMED = 240;
const DRIVE = 600;
const LAUNCH = 8;
const BLOCK = onePartCraft('truss', { section: 'square', length: 0.8, width: 0.8, bays: 1, material: 'aluminium', memberArea: 0.0001, mass: 150 });

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));

/** The rover at the field's west edge, parked, then the blocks on a square grid east of it. */
function field(count) {
  const side = Math.ceil(Math.sqrt(count));
  const half = (side * SPACING) / 2;
  const extent = Math.max(24, half + 10);
  const cell = 0.5;
  const cells = Math.ceil((2 * extent) / cell) + 1;
  const terrain = new CommandBatch();
  terrain.setTerrain(cells, cells, -extent, -extent, cell, 0.8);
  if (MODE !== 'off') terrain.setSleeping(MODE === 'park' ? 'park' : true);
  const records = [terrain.bytes.slice(), contactBytes(0.5, 2)];
  const n = counts();
  const r = rover({ ...ROVER_PARAMS, x: -half - 4, z: 0 });
  const rb = new CommandBatch();
  compileRover(rb, r);
  const roverSpan = append(records, rb.bytes, n, 'rover');
  records.push(flagsAll(n, roverSpan));
  const segs0 = n.segments;
  let k = 0;
  for (let i = 0; i < side && k < count; i++) {
    for (let j = 0; j < side && k < count; j++, k++) {
      const x = -half + SPACING * (i + 0.5);
      const z = -half + SPACING * (j + 0.5);
      append(records, compiled(at(BLOCK, x, 0.002, z, (i * 7 + j * 13) % 360)), n, `block${k}`);
    }
  }
  return { setup: joinBytes(records), r, roverSpan, blockSegs: [segs0, n.segments], nodes: n.nodes, beams: n.beams };
}

function run(count, index) {
  console.log(JSON.stringify({ type: 'progress', done: index, total: COUNTS.length, unit: 'fields', message: `field of ${count}` }));
  const f = field(count);
  // BUSY_DUMP=1 saves the setup commands for the native profile (core/examples/busy_field_profile.rs).
  if (process.env.BUSY_DUMP) {
    mkdirSync(join(root, 'artifacts', 'busy-field'), { recursive: true });
    writeFileSync(join(root, 'artifacts', 'busy-field', `setup-${MODE}-${count}.bin`), f.setup);
  }
  const w = new World(core);
  const res = w.apply({ bytes: f.setup, count: f.setup.byteLength / COMMAND_BYTES });
  if (res.rejected !== 0) throw new Error(`setup refused ${res.rejected}`);
  let parked = 0;
  const time = (steps) => {
    const ms = [];
    for (let s = 0; s < steps; s++) {
      const t = performance.now();
      w.step();
      ms.push(performance.now() - t);
      for (const e of w.events()) {
        if (e.kind === EVENT_PARK) parked++;
        if (e.kind === EVENT_UNPARK) parked--;
      }
    }
    ms.sort((a, b) => a - b);
    return { mean: ms.reduce((a, b) => a + b, 0) / steps, p95: ms[Math.floor(steps * 0.95)], worst: ms[steps - 1] };
  };
  // Block segments asleep (rigid sleep), from the sleep view; empty with sleeping off.
  const asleep = () => {
    const a = w.sleep().asleep;
    let z = 0;
    for (let s = f.blockSegs[0]; s < f.blockSegs[1] && s < a.length; s++) z += a[s];
    return z;
  };
  time(SETTLE);
  const sleeping = asleep();
  const parkedBefore = parked;
  const still = time(TIMED);
  const x0 = w.positions()[0];
  // Launch the rover east at LAUNCH m/s (one step's force on every node, as the head-on scenes do)
  // with its wheels driven to match, so it ploughs into the field.
  const drive = new CommandBatch();
  for (let o = 0, node = 0; o < f.setup.byteLength; o += COMMAND_BYTES) {
    const v = new DataView(f.setup.buffer, f.setup.byteOffset + o, COMMAND_BYTES);
    if (v.getUint32(0, true) !== 1) continue;
    if (node >= f.roverSpan.node0 && node < f.roverSpan.node0 + f.roverSpan.nodes) {
      const inv = v.getFloat64(16 + 8 * 3, true);
      if (inv > 0) drive.addForce(node, (LAUNCH / inv) * 60, 0, 0);
    }
    node++;
  }
  driveRover(drive, f.r, LAUNCH / 0.4, ROVER_CAP * 4);
  w.apply(drive);
  const moving = time(DRIVE);
  const dx = w.positions()[0] - x0;
  const woke = count - asleep();
  const parkedAfter = parked;
  const brake = new CommandBatch();
  driveRover(brake, f.r, 0, ROVER_CAP * 4);
  w.apply(brake);
  time(SETTLE);
  const after = time(TIMED);
  const parkedSettled = parked;
  w.free();
  const row = { blocks: count, nodes: f.nodes, beams: f.beams, mode: MODE, asleepBeforeDrive: sleeping, parkedIslandsBefore: parkedBefore, parkedIslandsAfterDrive: parkedAfter, parkedIslandsResettled: parkedSettled, still, drive: moving, roverMovedM: Number(dx.toFixed(1)), awakeAfterDrive: woke, after };
  const fmt = (t) => `${t.mean.toFixed(2)} mean / ${t.p95.toFixed(2)} p95 / ${t.worst.toFixed(2)} worst`;
  console.log(`[${MODE}] ${count} blocks (${f.nodes} nodes, ${f.beams} beams): asleep ${sleeping}/${count}, parked islands ${parkedBefore}; all still ${fmt(still)} ms; rover ploughing ${fmt(moving)} ms (moved ${row.roverMovedM} m, ${woke} awake, ${parkedAfter} parked islands at end); braked and resettled ${fmt(after)} ms with ${parkedSettled} parked islands`);
  return row;
}

const rows = COUNTS.map(run);
console.log(JSON.stringify({ type: 'result', rows }));
