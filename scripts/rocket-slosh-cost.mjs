// Plan 043. Run with an exclusive timing slot and the release core.
// Each sample is one fresh, complete manoeuvre without frame readback.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { Core, World } from '../src/index.ts';
import { advance, layouts, stage, ticks } from '../web/rocket-slosh-trial.ts';
import { Checkpoints } from '../test/progress.ts';

const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const cases = ['fixed', ...Object.keys(layouts), 'bulk', 'bulkFine', 'bulkWall']
  .map(name => ({ name, means: [], steps: [], setup: [] }));
const progress = new Checkpoints(7, 'passes');
const cpu = () => cpus().reduce(([idle,total], {times}) =>
  [idle+times.idle, total+Object.values(times).reduce((s,v) => s+v, 0)], [0,0]);

function run(c, warm) {
  const costs = new Float64Array(ticks);
  const begin = performance.now();
  const w = new World(core);
  try {
    const fixed = c.name === 'fixed';
    const tank = stage(w, fixed, fixed ? 'hex' : c.name);
    const start = performance.now();
    for (let i = 0; i < ticks; i++) {
      const t = performance.now();
      advance(w, i, 'both', tank);
      costs[i] = performance.now()-t;
    }
    const mean = (performance.now()-start)/ticks;
    if (warm) c.hash = w.stateHash;
    else {
      assert.equal(w.stateHash, c.hash, c.name);
      c.setup.push(start-begin);
      c.means.push(mean);
      c.steps.push(...costs);
    }
  } finally { w.free(); }
}

for (const c of cases) run(c, true);
progress.next('warm-up');
const [idle,total] = cpu();
// Three paired passes. Reverse each pair and change the starting layout to
// spread changes in clock rate and host load across the models.
for (const start of [0,4,8]) {
  const order = [...cases.slice(start), ...cases.slice(0,start)];
  for (let i = 0; i < 2; i++) {
    for (const c of order) run(c, false);
    progress.next(order[0].name + ' first');
    order.reverse();
  }
}
const [endIdle,endTotal] = cpu();
const median = values => {
  const a = [...values].sort((a,b) => a-b);
  return (a[Math.floor((a.length-1)/2)] + a[Math.floor(a.length/2)])/2;
};
console.log(process.version, cpus().length, 'logical CPUs, machine busy %',
  (100*(1-(endIdle-idle)/(endTotal-total))).toFixed(1));
for (const c of cases) {
  const p95 = c.steps.sort((a,b) => a-b)[Math.ceil(.95*c.steps.length)-1];
  console.log(c.name, 'setup ms', median(c.setup).toFixed(3), 'median mean ms', median(c.means).toFixed(4),
    'step p95 ms', p95.toFixed(4), 'pass means', c.means.map(n => n.toFixed(4)).join(' '));
}
