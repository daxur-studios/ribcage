// Plan 016, acceptance L3. Every catalogue craft (the committed craft files and the compact-leg
// hopper) stands 10 s on flat rock, sleeping on as in flight, with craft contact on, once with
// self-collision off and once with every part forced active (`CMD_SET_SELF_COLLIDE` 2). Read per
// craft: the largest per-step self impulse (against ε, 1% of the craft's weight over one step), the
// energy drift over the last 9 s, the yields and breaks that happen only when forced, the RMS node
// speed over the last 2 s (jitter at rest), and, in the off run, the deepest excess of a cross-part
// pair over its spawn overlap (the oracle): a real touch the forced run must push on. The table
// goes to the console and to `artifacts/self-collision/l3.md` (gitignored).
// L3 is read strictly ("pass"). A miss where the off run shows parts pressing more than the margin
// into each other is marked "miss (touch)": a real touch, not a seam. From 16.2 (rest-overlap
// margin) the test asserts: no craft jitters, and every craft passes or misses only as a touch,
// with no new yield or break.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, SELF_FORCED } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_YIELD } from '../src/core.ts';
import { compileCraft, type Craft } from '../src/parts/assemble.ts';
import { compactHopperText } from '../src/mech-scenes.ts';
import { prepareDrop } from '../src/landing.ts';
import { compileTerrain, flatTerrain } from '../src/terrain.ts';
import { World } from '../src/world.ts';
import { SelfPenetration } from './self-collision-oracle.ts';

const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.craft.json`, import.meta.url), 'utf8');

const STEPS = 600; // 10 s at 60 Hz
const SETTLE = 60; // energy drift is read from 1 s on
const TAIL = 120; // jitter is read over the last 2 s
const DT = 1 / 60;
const G = 9.81;
/** ε as a share of the craft's weight impulse over one step. */
const EPS_SHARE = 0.01;
/** Jitter: forced tail RMS speed above twice the off run's and above it by 1 mm/s. */
const JITTER_ABS = 1e-3;
/** The core's rest margin slack (`REST_EPS`, metres): an off-run excess above it is a real touch. */
const REST_EPS = 0.01;

/** The catalogue: every committed craft file and the compact-leg hopper of the craft page. */
const CATALOGUE: [string, () => string][] = [
  ['hopper', () => fixture('hopper')],
  ['hopper-compact', () => compactHopperText(fixture('hopper'))],
  ['plane', () => fixture('plane')],
  ['plane-thin', () => fixture('plane-thin')],
  ['raft', () => fixture('raft')],
  ['rover', () => fixture('rover')],
  ['tall-rocket', () => fixture('tall-rocket')],
];

interface Stand {
  maxImpulse: number;
  impulseSteps: number;
  maxPairs: number;
  maxFiltered: number;
  drift: number;
  tailRms: number;
  yields: Set<number>;
  breaks: Set<number>;
  ms: number;
  hash: string;
  /** Off run only: the deepest excess over the spawn overlap of any cross-part pair (oracle), metres. */
  excess: number;
}

function energy(craft: Craft, p: Float64Array, q: Float64Array): number {
  let e = 0;
  for (const [i, n] of craft.nodes.entries()) {
    const [dx, dy, dz] = [p[3 * i]! - q[3 * i]!, p[3 * i + 1]! - q[3 * i + 1]!, p[3 * i + 2]! - q[3 * i + 2]!];
    e += 0.5 * n.mass * (dx * dx + dy * dy + dz * dz) / (DT * DT) + n.mass * G * p[3 * i + 1]!;
  }
  return e;
}

function stand(core: Core, craft: Craft, setup: CommandBatch, forced: boolean): Stand {
  const world = new World(core);
  try {
    assert.equal(world.apply(setup).rejected, 0, 'setup refused');
    if (forced) {
      const b = new CommandBatch();
      b.setSelfCollide(SELF_FORCED);
      assert.equal(world.apply(b).rejected, 0, 'forced switch refused');
    }
    const out: Stand = { maxImpulse: 0, impulseSteps: 0, maxPairs: 0, maxFiltered: 0, drift: 0, tailRms: 0, yields: new Set(), breaks: new Set(), ms: 0, hash: '', excess: 0 };
    const oracle = forced ? null : new SelfPenetration(craft);
    oracle?.baseline(world.positions(), world.vessels().nodeVessel);
    let prev = world.positions();
    let e0 = 0;
    let rmsMax = 0;
    const t0 = performance.now();
    for (let s = 0; s < STEPS; s++) {
      world.step();
      const p = world.positions();
      for (const e of world.events()) {
        if (e.kind === EVENT_YIELD) out.yields.add(e.index);
        if (e.kind === EVENT_BREAK) out.breaks.add(e.index);
      }
      const st = world.selfStats();
      if (st.impulse > out.maxImpulse) out.maxImpulse = st.impulse;
      if (st.impulse > 0) out.impulseSteps++;
      out.maxPairs = Math.max(out.maxPairs, st.pairs);
      out.maxFiltered = Math.max(out.maxFiltered, st.filtered);
      if (s === SETTLE) e0 = energy(craft, p, prev);
      if (s === STEPS - 1) out.drift = energy(craft, p, prev) - e0;
      if (s >= STEPS - TAIL) {
        let v2 = 0;
        for (let i = 0; i < craft.nodes.length; i++) {
          const [dx, dy, dz] = [p[3 * i]! - prev[3 * i]!, p[3 * i + 1]! - prev[3 * i + 1]!, p[3 * i + 2]! - prev[3 * i + 2]!];
          v2 += (dx * dx + dy * dy + dz * dz) / (DT * DT);
        }
        rmsMax = Math.max(rmsMax, Math.sqrt(v2 / craft.nodes.length));
      }
      prev = p;
      if (oracle) out.excess = Math.max(out.excess, oracle.read(p, world.vessels().nodeVessel).deepestExcess);
    }
    out.ms = (performance.now() - t0) / STEPS;
    out.tailRms = rmsMax;
    out.hash = world.stateHash.toString(16);
    return out;
  } finally {
    world.free();
  }
}

test('L3: every catalogue craft forced active stands 10 s on rock', async () => {
  const core = await Core.load(new Uint8Array(readFileSync(WASM_PATH)));
  const field = flatTerrain(2, 2, -100, -100, 200, 0.8);
  const rows: string[] = [];
  let jitter = 0;
  const bad: string[] = [];
  for (const [name, text] of CATALOGUE) {
    const flight = prepareDrop(text(), { name: 'rock', x: 0, z: 0, yaw: 0 }, 0, field);
    const craft = flight.loaded.craft;
    const setup = new CommandBatch();
    compileTerrain(setup, field);
    compileCraft(setup, craft, { segments: true, rigid: true, aero: true, hull: false, wheelContact: false, collide: true, partTags: true });
    setup.setSleeping(true);
    const off = stand(core, craft, setup, false);
    const on = stand(core, craft, setup, true);
    const mass = craft.nodes.reduce((m, n) => m + n.mass, 0);
    const eps = EPS_SHARE * mass * G * DT;
    const newYields = [...on.yields].filter((k) => !off.yields.has(k)).length;
    const newBreaks = [...on.breaks].filter((k) => !off.breaks.has(k)).length;
    const jitters = on.tailRms > 2 * off.tailRms && on.tailRms > off.tailRms + JITTER_ABS;
    if (jitters) jitter++;
    const l3 = on.maxImpulse <= eps && Math.abs(on.drift) <= Math.abs(off.drift) + 1e-6 * mass * G && newYields === 0 && newBreaks === 0;
    const touch = !l3 && newYields === 0 && newBreaks === 0 && off.excess > REST_EPS;
    if (jitters || !(l3 || touch)) bad.push(name);
    rows.push(
      `| ${name} | ${craft.nodes.length} | ${on.maxPairs} | ${on.maxFiltered} | ${on.maxImpulse.toExponential(2)} | ${eps.toExponential(2)} | ${on.impulseSteps} | ${off.drift.toExponential(4)} | ${on.drift.toExponential(4)} | ${newYields} | ${newBreaks} | ${(1e3 * off.tailRms).toFixed(3)} | ${(1e3 * on.tailRms).toFixed(3)} | ${jitters ? 'yes' : 'no'} | ${(1e3 * off.excess).toFixed(1)} | ${l3 ? 'pass' : touch ? 'miss (touch)' : 'miss'} | ${on.ms.toFixed(2)} |`,
    );
  }
  const share = jitter / CATALOGUE.length;
  const table = [
    `L3 with the rest-overlap margin (${STEPS} steps on flat rock, sleeping on, craft contact on; ε = ${EPS_SHARE} m g dt per step).`,
    '',
    '| craft | nodes | self pairs (max) | filtered (max) | self impulse max, N s | ε, N s | steps with impulse | drift off, J | drift forced, J | new yields | new breaks | tail RMS off, mm/s | tail RMS forced, mm/s | jitter | excess off, mm | L3 | ms/step forced |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
    `Jitter at rest: ${jitter} of ${CATALOGUE.length} craft (${(100 * share).toFixed(0)}%; the gate is 5%).`,
  ].join('\n');
  console.log(table);
  mkdirSync(new URL('../artifacts/self-collision/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../artifacts/self-collision/l3.md', import.meta.url), table + '\n');
  assert.equal(jitter, 0, 'a craft jitters at rest');
  assert.deepEqual(bad, [], 'L3 missed other than on a real touch');
});
