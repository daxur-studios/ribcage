// Purpose: Plan 040, phase 40.2: why a resting flight ends differently or wakes often. Flies one flight
// in one mode and writes a row per step and every sleep and wake to artifacts/rest-in-air/.
// Usage (release WebAssembly build): node --experimental-strip-types scripts/air-rest-probe.ts <chute|reentry|climb|gusty> <off|park|coast|air> [nudge] [label]
import { mkdirSync, writeFileSync } from 'node:fs';
import { CommandBatch } from '../src/commands.ts';
import { BEAM_BROKEN, EVENT_BREAK, EVENT_SLEEP, EVENT_WAKE } from '../src/core.ts';
import { World } from '../src/world.ts';
import { chute, climb, core, reentry } from './air-rest-flights.ts';

const [name = 'chute', mode = 'park', nudgeArg = '0', label = ''] = process.argv.slice(2);
const nudge = Number(nudgeArg);
const flight = name === 'chute' ? chute(nudge) : name === 'reentry' ? reentry(nudge) : climb(name === 'gusty');
const world = new World(core);
const setup = CommandBatch.fromBytes(flight.setup.bytes.slice());
setup.setSleeping(mode === 'off' ? false : (mode as 'park' | 'coast' | 'air'));
if (world.apply(setup).rejected > 0) throw new Error('setup rejected');
const craftNodes = flight.craft?.nodes.length ?? world.nodeCount;
const mean = (p: Float64Array, from: number, to: number): number[] => {
  const c = [0, 0, 0];
  for (let i = from; i < to; i++) for (let k = 0; k < 3; k++) c[k]! += p[3 * i + k]! / Math.max(1, to - from);
  return c;
};
const rows: string[] = ['step,clear,nodeSpeed,massSpeed,craftVy,canopyVy,ring,substeps,asleep,segs,maxRatio,ratios'];
const events: string[] = [];
const tail: { node: number; mass: number; craft: number; canopy: number }[] = [];
let p0 = world.positions().slice();
let [wakes, sleeps, steps] = [0, 0, 0];
for (let s = 0; s < flight.steps; s++) {
  const list = flight.list(s);
  if (list) world.apply(list);
  const substeps = world.step();
  steps++;
  const p = world.positions().slice();
  const n = world.nodeCount;
  const speed = (a: number, b: number): number[] => {
    const [x, y] = [mean(p0, a, b), mean(p, a, b)];
    return y.map((v, k) => (v - x[k]!) * 60);
  };
  const all = p0.length === p.length ? speed(0, n) : [NaN, NaN, NaN];
  const craft = speed(0, craftNodes);
  const canopy = n > craftNodes && p0.length === p.length ? speed(craftNodes, n) : [NaN, NaN, NaN];
  const vp = world.vesselProps(0);
  const massSpeed = Math.hypot(...vp.momentum) / vp.mass;
  // Mean distance of the canopy's ring nodes from their centre: how open it is.
  let ring = 0;
  if (n > craftNodes) {
    const c = mean(p, craftNodes, craftNodes + 8);
    for (let i = craftNodes; i < craftNodes + 8; i++) ring += Math.hypot(p[3 * i]! - c[0]!, p[3 * i + 1]! - c[1]!, p[3 * i + 2]! - c[2]!) / 8;
  }
  const sl = world.sleep();
  const clear = flight.clear?.(world) ?? NaN;
  let ratio = 0;
  for (const r of sl.ratio) if (r > ratio) ratio = r;
  const asleep = sl.asleep.reduce((a, v) => a + (v ? 1 : 0), 0);
  rows.push([s, clear.toFixed(3), Math.hypot(...all).toFixed(4), massSpeed.toFixed(4), craft[1]!.toFixed(4), canopy[1]!.toFixed(4), ring.toFixed(4), substeps, asleep, sl.asleep.length, ratio.toFixed(5), [...sl.ratio].map((r) => r.toFixed(4)).join(' ')].join(','));
  tail.push({ node: Math.hypot(...all), mass: massSpeed, craft: craft[1]!, canopy: canopy[1]! });
  for (const e of world.events()) {
    if (e.kind === EVENT_WAKE) wakes++;
    if (e.kind === EVENT_SLEEP) sleeps++;
    if (e.kind === EVENT_WAKE || e.kind === EVENT_SLEEP || e.kind === EVENT_BREAK) {
      events.push([s, e.kind === EVENT_WAKE ? 'wake' : e.kind === EVENT_SLEEP ? 'sleep' : 'break', e.index, e.value.toFixed(4), clear.toFixed(1), massSpeed.toFixed(2)].join(','));
    }
  }
  p0 = p;
  if (flight.done?.(world)) break;
}
const out = new URL('../artifacts/rest-in-air/', import.meta.url);
mkdirSync(out, { recursive: true });
const base = `${name}-${mode}${nudge ? `-${nudge}` : ''}${label && `-${label}`}`;
writeFileSync(new URL(`${base}.csv`, out), rows.join('\n'));
writeFileSync(new URL(`${base}.events.csv`, out), ['step,what,index,value,clear,speed', ...events].join('\n'));
const last = tail[tail.length - 1]!;
const avg = (k: 'node' | 'mass' | 'craft' | 'canopy', w: number): string => (tail.slice(-w).reduce((a, t) => a + t[k], 0) / Math.min(w, tail.length)).toFixed(3);
const broken = [...world.snapshot().beams.flags].filter((f) => (f & BEAM_BROKEN) !== 0).length;
console.log(`${base}: ${steps} steps, broken ${broken}, sleeps ${sleeps}, wakes ${wakes}; last step: all nodes ${last.node.toFixed(3)}, by mass ${last.mass.toFixed(3)}, craft vy ${last.craft.toFixed(3)}, canopy vy ${last.canopy.toFixed(3)}; mean of last 5 s: nodes ${avg('node', 300)}, mass ${avg('mass', 300)}, craft ${avg('craft', 300)}`);
world.free();
