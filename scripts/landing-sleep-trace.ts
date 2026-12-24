// Purpose: why a landing breaks more beams with sleeping on than off (ER 040, tall rocket at 20 m/s).
// Value: prints every sleep and wake, the bodies held rigid, and the first step the runs differ from sleeping off.
// Usage (release WebAssembly build): node --experimental-strip-types scripts/landing-sleep-trace.ts [craft] [m/s] [air|vacuum]
import { readFileSync } from 'node:fs';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_SLEEP, EVENT_WAKE, EVENT_YIELD } from '../src/core.ts';
import { clearance, PAD, prepareDrop } from '../src/landing.ts';
import { World } from '../src/world.ts';

const [craft = 'tall-rocket', speed = '20', air = 'air'] = process.argv.slice(2);
const read = (p: string): Buffer => readFileSync(new URL(p, import.meta.url));
const core = await Core.load(new Uint8Array(read('../target/wasm32-unknown-unknown/release/beam_core.wasm')));
const text = read(`../test/fixtures/${craft}.craft.json`).toString('utf8');

// `late`: sleeping is off until the step of touchdown, then mode 2; `cut`: mode 2 until just before it, then off.
type Mode = 'off' | 'mode1' | 'mode2' | 'late' | 'cut';
let touchOff = Infinity;
const base: Float64Array[] = [];
for (const mode of ['off', 'mode1', 'mode2', 'late', 'cut'] as Mode[]) {
  const f = prepareDrop(text, PAD, Number(speed), undefined, air === 'air' ? {} : { aero: false });
  const set = (b: CommandBatch, m: Mode): void => void b.setSleeping(m === 'off' ? false : m === 'mode1' ? true : 'park');
  set(f.setup, mode === 'late' ? 'off' : mode === 'cut' ? 'mode2' : mode);
  const w = new World(core);
  if (w.apply(f.setup).rejected > 0) throw new Error('setup refused');
  if (mode === 'off') console.log(`${craft} ${speed} m/s ${air}: parts ${f.loaded.craft.tree.map((t, i) => `${i}=${t.id}`).join(' ')}`);
  const [broken, yielded, log] = [new Set<number>(), new Set<number>(), [] as string[]];
  let [touch, differ, firstYield, firstBreak, worst] = [-1, -1, -1, -1, 0];
  for (let s = 0; s < (touch < 0 ? 3000 : touch + 241); s++) {
    if ((mode === 'late' && s === touchOff + 1) || (mode === 'cut' && s === touchOff - 2)) {
      const b = new CommandBatch();
      set(b, mode === 'late' ? 'mode2' : 'off');
      w.apply(b);
    }
    w.step();
    const p = w.positions().slice();
    if (mode === 'off') base.push(p);
    const ref = base[s];
    if (ref && s <= touchOff + 5) {
      const d = p.reduce((m, v, i) => Math.max(m, Math.abs(v - ref[i]!)), 0);
      if (d > 1e-6 && differ < 0) differ = s;
      worst = Math.max(worst, d);
    }
    const at = new Map<string, number[]>();
    for (const e of w.events()) {
      if (e.kind === EVENT_BREAK) broken.add(e.index), (firstBreak = firstBreak < 0 ? s : firstBreak);
      if (e.kind === EVENT_YIELD) yielded.add(e.index), (firstYield = firstYield < 0 ? s : firstYield);
      if (e.kind === EVENT_WAKE || e.kind === EVENT_SLEEP) {
        const k = e.kind === EVENT_WAKE ? `wake/${e.value}` : 'sleep';
        at.set(k, [...(at.get(k) ?? []), e.index]);
      }
    }
    for (const [k, list] of at) log.push(`${s} ${k} [${list.join(' ')}]`);
    if (touch < 0 && clearance(f.loaded.craft, p, f.field) <= 0.002) {
      touch = s;
      if (mode === 'off') touchOff = s;
      log.push(`${s} TOUCH, asleep [${[...w.sleep().asleep].flatMap((a, i) => (a ? [i] : [])).join(' ')}] flying [${[...w.sleep().flying].join('')}]`);
    }
  }
  console.log(`${mode}: broken ${broken.size}, yielded ${yielded.size}; touch ${touch}, first yield ${firstYield}, first break ${firstBreak}; differs from off (over 1 um) at ${differ}, by ${worst.toExponential(1)} m up to 5 steps after touch\n    ${log.slice(0, 14).join('; ')}${log.length > 14 ? ` ... ${log.length - 14} more` : ''}`);
  w.free();
}
