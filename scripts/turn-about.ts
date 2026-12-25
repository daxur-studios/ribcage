// Purpose: how a walker turns back on itself. It walks out with a cat behind it, stops, and is told
// to run back the way it came, over 20 stop lengths one step apart (ER 014, 2026-12-24).
// Value: one run says little, because a step's difference in the stop changes which foot is loaded;
// the spread over the 20 shows whether turns are clean or lucky.
// Run: node --experimental-strip-types scripts/turn-about.ts [--wasm file] [--kind human|robot]
//      [--speed m/s] [--starts n] [--trace stop]
//      [--phases] varies the walk out by four steps instead, so each start stops on another gait phase
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Core } from '../src/core.ts';
import { turnAbout, TURN_STOPS } from '../src/turn-about.ts';

const { values: a } = parseArgs({ options: {
  wasm: { type: 'string', default: 'target/wasm32-unknown-unknown/release/beam_core.wasm' },
  kind: { type: 'string', default: 'human' }, speed: { type: 'string', default: '2.2' },
  starts: { type: 'string', default: String(TURN_STOPS) }, trace: { type: 'string' }, phases: { type: 'boolean', default: false },
} });
const core = await Core.load(new Uint8Array(readFileSync(a.wasm)));
const kind = a.kind === 'robot' ? 'robot' : 'human';
const speed = Number(a.speed);
if (a.trace !== undefined) {
  turnAbout(core, Number(a.trace), { kind, speed, watch: (r) => { if (r.step % 6 === 0 || r.fell) console.log(JSON.stringify(r)); } });
} else {
  const rows = Array.from({ length: Number(a.starts) }, (_, k) => turnAbout(core, a.phases ? 0 : k, { kind, speed, out: a.phases ? 300 + 4 * k : 300 }));
  const steps = rows.map((r) => r.steps);
  console.log(`${kind} ${speed} m/s: ${steps.map((s) => s ?? '-').join(' ')} | faced ${rows.map((r) => r.faced ?? '-').join(' ')} | falls ${rows.reduce((s, r) => s + r.falls, 0)}`);
}
