// Purpose: Plan 017 phase 17.4 cost. Replays the full flight and the two crash recordings in
// WebAssembly under Node and reports ms per step by phase of flight (mean over the phase's steps;
// median and fastest of 3 runs). The phase boundaries come from the pilot's marks, found by flying
// each scene once and checking it still ends on the committed recording's hash.
// Usage: node --experimental-strip-types --no-warnings scripts/flight-cost.ts   (needs the release WebAssembly build)
import { readFileSync } from 'node:fs';
import { CMD_SET_SELF_COLLIDE, COMMAND_BYTES } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { decodeRecording, Player } from '../src/recording.ts';
import { BELLY_LANDING, crashField, FLIGHT, HARD_LANDING, recordFlight, type FlightPhase, type FlightPlan } from '../src/runway-flight.ts';
import { World } from '../src/world.ts';
import { heartbeat } from '../test/progress.ts';

const RUNS = 3;
const REFERENCE_MS = 2.2;
const here = (p: string) => new URL(p, import.meta.url);
const fixture = (n: string) => readFileSync(here(`../test/fixtures/${n}`));
const core = await Core.load(new Uint8Array(readFileSync(here('../target/wasm32-unknown-unknown/release/beam_core.wasm'))));
const plane = fixture('plane.craft.json').toString('utf8');

const scenes: { name: string; file: string; plan: FlightPlan; field: boolean }[] = [
  { name: 'flight', file: 'flight.rcrd', plan: FLIGHT, field: false },
  { name: 'belly landing', file: 'plane-belly-landing.rcrd', plan: BELLY_LANDING, field: true },
  { name: 'hard landing', file: 'plane-hard-landing.rcrd', plan: HARD_LANDING, field: true },
];
const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1]!;

let miss = 0;
for (const sc of scenes) {
  const rec = decodeRecording(new Uint8Array(fixture(sc.file)));
  // Self-collision: count the set-self-collide commands in the recording's lists.
  let selfCmds = 0;
  let selfOn = 0;
  for (const l of rec.lists) {
    const dv = new DataView(l.buffer, l.byteOffset, l.byteLength);
    for (let o = 0; o < l.byteLength; o += COMMAND_BYTES) if (dv.getUint32(o, true) === CMD_SET_SELF_COLLIDE) { selfCmds++; selfOn = dv.getUint32(o + 4, true); }
  }
  // Marks: fly it once (the hash must equal the committed recording's).
  const f = recordFlight(core, plane, sc.plan, 20000, (s) => heartbeat(s / 60), sc.field ? crashField() : undefined);
  if (f.recording.finalHash !== rec.finalHash) throw new Error(`${sc.name}: this build does not fly the committed recording`);
  const m = f.pilot.marks;
  const marks = Object.entries(f.pilot.phaseSteps).map(([p, s]) => [p as FlightPhase, s as number] as const).sort((a, b) => a[1] - b[1]);
  const phases = marks.map(([p, s], i) => ({ name: p, from: s, to: i + 1 < marks.length ? marks[i + 1]![1] : rec.steps }));
  console.log(`\n${sc.name}: ${rec.steps} steps; lift-off ${m.liftoffStep}, gear fold ${m.retractStep}, gear deploy ${m.deployStep}, touchdown ${m.touchdownStep}, stop ${m.stopStep}; set-self-collide commands: ${selfCmds}${selfCmds ? ` (last value ${selfOn})` : ''}`);
  const perRun: number[][] = [];
  for (let r = 0; r < RUNS; r++) {
    const world = new World(core);
    const p = new Player(world, rec);
    p.start();
    const times = new Float64Array(rec.steps);
    while (!p.done) {
      const k = p.step;
      const t = performance.now();
      p.advance();
      times[k] = performance.now() - t;
      heartbeat(k / 60);
    }
    if (p.mismatch || world.stateHash !== rec.finalHash) throw new Error(`${sc.name}: replay hash differs`);
    world.free();
    perRun.push(phases.map((ph) => { let s = 0; for (let k = ph.from; k < ph.to; k++) s += times[k]!; return s / Math.max(1, ph.to - ph.from); }));
    perRun.push([times.reduce((a, b) => a + b, 0) / rec.steps]);
  }
  const rows = [...phases.map((p, i) => ({ label: `${p.name} (${p.from}-${p.to}, ${p.to - p.from} steps)`, v: perRun.filter((_, j) => j % 2 === 0).map((r) => r[i]!) })), { label: 'whole recording', v: perRun.filter((_, j) => j % 2 === 1).map((r) => r[0]!) }];
  console.log('| phase | median ms/step | fastest ms/step | vs 2.2 |');
  console.log('| --- | --- | --- | --- |');
  for (const r of rows) {
    const med = median(r.v);
    const min = Math.min(...r.v);
    const over = med > REFERENCE_MS;
    if (over) miss++;
    console.log(`| ${r.label} | ${med.toFixed(2)} | ${min.toFixed(2)} | ${over ? 'MISS' : 'ok'} |`);
  }
}
console.log(`\nphases over ${REFERENCE_MS} ms (median): ${miss}`);
