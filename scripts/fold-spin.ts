// Purpose: shows the hopper on compact legs spinning itself up in free fall after its legs fold, with
// sleeping off, nothing touching it and no air (ER 040, 40.3). Prints energy, angular momentum and spin.
// Value: the repeatable case for fixing it. A free craft's angular momentum must stay near zero.
// Usage (needs the release WebAssembly build):
//   node --experimental-strip-types scripts/fold-spin.ts fold|nofold|noplanet|lockafter
import { readFileSync } from 'node:fs';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { PAD, prepareDrop } from '../src/landing.ts';
import { compactHopperText, HOPPER_LOCK_BREAK, legMech } from '../src/mech-scenes.ts';
import { World } from '../src/world.ts';
const v = process.argv[2]!;
const core = await Core.load(new Uint8Array(readFileSync('target/wasm32-unknown-unknown/release/beam_core.wasm')));
const f = prepareDrop(compactHopperText(readFileSync('test/fixtures/hopper.craft.json','utf8')), PAD, 1000, undefined, { aero: false, sleeping: false });
if (v !== 'noplanet') f.setup.setPlanet({ centre: [0, -600_000, 0], radius: 600_000, g0: 9.81 });
const m = legMech(f.loaded.craft, HOPPER_LOCK_BREAK); const w = new World(core); w.apply(f.setup);
const mass = f.loaded.craft.nodes.map(n => n.mass), M = mass.reduce((a, b) => a + b, 0);
let prev = w.positions().slice(); const out: string[] = [];
for (let s = 0; s < 1500; s++) {
  const b = new CommandBatch(); m.script(b, s);
  if (s === 200 && v !== 'nofold') m.mech.press(b, 'retract', s);
  if (s === 400 && v === 'lockafter') f.loaded.craft.joints.forEach((j, i) => { if (j.kind !== 'slider') b.setJointLock(i, true, 3e5); });
  w.apply(b); w.step(); const p = w.positions();
  if (s % 150 === 149) {
    const c = [0,0,0], u = [0,0,0]; const vel = (i: number, k: number) => (p[3*i+k]! - prev[3*i+k]!) * 60;
    mass.forEach((q, i) => { for (let k = 0; k < 3; k++) { c[k]! += q * p[3*i+k]! / M; u[k]! += q * vel(i, k) / M; } });
    const L = [0,0,0]; let e = 0, I = 0;
    mass.forEach((q, i) => { const r = [0,1,2].map(k => p[3*i+k]! - c[k]!), d = [0,1,2].map(k => vel(i,k) - u[k]!);
      L[0]! += q*(r[1]!*d[2]!-r[2]!*d[1]!); L[1]! += q*(r[2]!*d[0]!-r[0]!*d[2]!); L[2]! += q*(r[0]!*d[1]!-r[1]!*d[0]!);
      e += 0.5*q*(d[0]!**2+d[1]!**2+d[2]!**2); I += q*(r[0]!**2+r[1]!**2+r[2]!**2); });
    out.push(`${s+1}: E ${e.toExponential(1)} J  L [${L.map(x => x.toExponential(1)).join(', ')}]  spin ~${(Math.hypot(...L)/(I/1.5)).toExponential(1)} rad/s  sideways ${Math.hypot(u[0]!,u[2]!).toExponential(1)} m/s`);
  }
  prev = p.slice();
}
console.log(`== ${v}\n${out.join('\n')}`);
