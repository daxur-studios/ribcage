// Purpose: Plan 017, G3 (gear cycle in flight): fly the runway circuit with the gear folding in the climb
// and lowering on the upwind leg, with the pilot's rudder trim on, for one variant of fold height,
// deploy point and trim gain, and say whether it lands clean.
// Value: one bounded check of whether the rudder trim makes the gear-cycle circuit stable (ER 017, 17.2
// deviation); the flown recording is written next to the log so a passing variant needs no second flight.
// Usage: node --experimental-strip-types scripts/gear-cycle-probe.mjs <variant 0-3> <out dir>   (needs the release WebAssembly build)
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { Core } = await src('core.ts');
const { encodeRecording } = await src('recording.ts');
const { FLIGHT, recordFlight } = await src('runway-flight.ts');
const { RUNWAY_LENGTH } = await src('runway.ts');

const VARIANTS = [
  { retractHeight: 25, deployZ: 600, rudderTrim: 0.15 },
  { retractHeight: 25, deployZ: 450, rudderTrim: 0.15 },
  { retractHeight: 40, deployZ: 600, rudderTrim: 0.15 },
  { retractHeight: 25, deployZ: 600, rudderTrim: 0.3 },
];
const k = Number(process.argv[2]);
const out = process.argv[3];
const v = VARIANTS[k];
const plan = { ...FLIGHT, ...v };
const SWING = 360; // steps watched after each press (6 s)

const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const swing = (from) => ({ from, heading: [Infinity, -Infinity], roll: [Infinity, -Infinity], pitch: [Infinity, -Infinity], height: [Infinity, -Infinity] });
const swings = {};
let lastPhase = '';
let turnErr = 0;
let lastHeartbeat = 0;
const widen = (r, x) => { r[0] = Math.min(r[0], x); r[1] = Math.max(r[1], x); };
const f = recordFlight(core, readFileSync(join(root, 'test', 'fixtures', 'plane.craft.json'), 'utf8'), plan, 20000, (s, pilot, st) => {
  const m = pilot.marks;
  for (const [name, at] of [['retract', m.retractStep], ['deploy', m.deployStep]]) {
    if (at >= 0 && !swings[name]) swings[name] = swing(at);
    const w = swings[name];
    if (w && s - w.from <= SWING) { widen(w.heading, pilot.heading); widen(w.roll, st.roll); widen(w.pitch, st.pitch); widen(w.height, st.height); }
  }
  if (pilot.phase === 'downwind') turnErr = Math.max(turnErr, Math.abs(pilot.heading - 180));
  if (pilot.phase !== lastPhase) { lastPhase = pilot.phase; console.error(`  step ${s}: ${pilot.phase} z ${st.centre[2].toFixed(0)} x ${st.centre[0].toFixed(0)} h ${st.height.toFixed(1)} hdg ${pilot.heading.toFixed(1)}`); }
  if (s - lastHeartbeat >= 3000) { lastHeartbeat = s; console.error(`  ... step ${s}`); }
});
const m = f.pilot.marks;
const r = (x) => `${x[0].toFixed(1)}..${x[1].toFixed(1)}`;
const sw = (n) => (swings[n] ? `${n} step ${swings[n].from}: heading ${r(swings[n].heading)}, roll ${r(swings[n].roll)}, pitch ${r(swings[n].pitch)}, height ${r(swings[n].height)}` : `${n}: none`);
const clean = f.pilot.done && m.touchdownZ > -20 && m.touchdownZ < RUNWAY_LENGTH / 2 && m.touchdownSink > 0 && m.touchdownSink <= 1.2 && m.stopZ < RUNWAY_LENGTH && Math.abs(m.stopX) < 20 && f.badEvents === 0 && f.maxSubsteps <= 24 && m.retractStep >= 0 && m.deployStep >= 0;
writeFileSync(join(out, `gear-cycle-${k}.rcrd`), encodeRecording(f.recording));
console.log(`variant ${k} ${JSON.stringify(v)}: ${clean ? 'CLEAN' : 'NOT CLEAN'}; ${sw('retract')}; ${sw('deploy')}; downwind heading off 180 by ${turnErr.toFixed(1)} at most; touchdown ${m.touchdownStep < 0 ? 'none' : `step ${m.touchdownStep} z ${m.touchdownZ.toFixed(1)} x ${m.touchdownX.toFixed(1)} sink ${m.touchdownSink.toFixed(2)}`}; stop ${m.stopStep < 0 ? 'none' : `z ${m.stopZ.toFixed(1)} x ${m.stopX.toFixed(1)}`}; bad ${f.badEvents}; substeps ${f.maxSubsteps}; ${f.steps} steps; hash ${f.recording.finalHash.toString(16)}`);
