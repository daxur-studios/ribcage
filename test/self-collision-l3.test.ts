// Plan 016, acceptance L3. Every catalogue craft (the committed craft files and the compact-leg
// hopper) stands 10 s on flat rock, sleeping on as in flight, with craft contact on, three times:
// self-collision off, on as the assembler sends it (activation, 16.3: an intact craft has no
// active part), and with every part forced active (`SELF_FORCED`, information only). Read per
// craft and mode: the largest per-step self impulse (against ε, 1% of the craft's weight over one
// step), the energy drift over the last 9 s, the yields and breaks that happen only with it on,
// the RMS node speed over the last 2 s (jitter at rest), and, in the off run, the deepest excess of
// a cross-part pair over its spawn overlap (the oracle, information). The table goes to the console
// and to `artifacts/self-collision/l3.md` (gitignored).
// L3 is read strictly, as plan 016 states it, in the on mode: every craft passes and none
// jitters, and every craft ends within MAX_STAND_TILT of its spawn pose (off and on). The forced
// columns are not asserted (16.2 left the planes' real landing flex as a
// forced miss; activation is what clears it).
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch, SELF_FORCED, SELF_ON } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_YIELD } from '../src/core.ts';
import { compileCraft, type Craft } from '../src/parts/assemble.ts';
import { compactHopperText, HOPPER_LOCK_BREAK, legMech } from '../src/mech-scenes.ts';
import { prepareDrop } from '../src/landing.ts';
import { compileTerrain, flatTerrain } from '../src/terrain.ts';
import { World } from '../src/world.ts';
import { SelfPenetration } from './self-collision-oracle.ts';
import { turnOf } from '../src/pose.ts';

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
/** A craft that stands ends within this tilt of its spawn pose, degrees (Plan 017 pose guard: 17.0's plane toppled from its nose). */
const MAX_STAND_TILT = 5;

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
  /** The most nodes in active parts at once. */
  maxActive: number;
  /** Tilt of the best-fit rotation from the first to the last pose, degrees (`turnOf`). */
  tilt: number;
}

function energy(craft: Craft, p: Float64Array, q: Float64Array): number {
  let e = 0;
  for (const [i, n] of craft.nodes.entries()) {
    const [dx, dy, dz] = [p[3 * i]! - q[3 * i]!, p[3 * i + 1]! - q[3 * i + 1]!, p[3 * i + 2]! - q[3 * i + 2]!];
    e += 0.5 * n.mass * (dx * dx + dy * dy + dz * dz) / (DT * DT) + n.mass * G * p[3 * i + 1]!;
  }
  return e;
}

function stand(core: Core, craft: Craft, setup: CommandBatch, mode: number | null): Stand {
  const world = new World(core);
  try {
    assert.equal(world.apply(setup).rejected, 0, 'setup refused');
    if (mode !== null) {
      const b = new CommandBatch();
      b.setSelfCollide(mode);
      assert.equal(world.apply(b).rejected, 0, 'mode switch refused');
    }
    const out: Stand = { maxImpulse: 0, impulseSteps: 0, maxPairs: 0, maxFiltered: 0, drift: 0, tailRms: 0, yields: new Set(), breaks: new Set(), ms: 0, hash: '', excess: 0, maxActive: 0, tilt: 0 };
    const oracle = mode !== null ? null : new SelfPenetration(craft);
    oracle?.baseline(world.positions(), world.vessels().nodeVessel);
    const first = world.positions();
    let prev = first;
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
      out.maxActive = Math.max(out.maxActive, st.active);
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
    out.tilt = turnOf(craft, first, prev).tiltDegrees;
    out.hash = world.stateHash.toString(16);
    return out;
  } finally {
    world.free();
  }
}

test('L3: every catalogue craft stands 10 s on rock with self-collision on', async () => {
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
    compileCraft(setup, craft, { segments: true, rigid: true, aero: true, hull: false, wheelContact: false, collide: true, partTags: true, selfCollide: false });
    setup.setSleeping(true);
    // Folding legs stand only with their struts locked, as every scene locks them at step 0
    // (`legMech`); unlocked, the compact hopper sagged 9 degrees over (Plan 017 pose guard).
    legMech(craft, HOPPER_LOCK_BREAK).script(setup, 0);
    const off = stand(core, craft, setup, null);
    const mass = craft.nodes.reduce((m, n) => m + n.mass, 0);
    const eps = EPS_SHARE * mass * G * DT;
    const read = (r: Stand) => {
      const newYields = [...r.yields].filter((k) => !off.yields.has(k)).length;
      const newBreaks = [...r.breaks].filter((k) => !off.breaks.has(k)).length;
      const jitters = r.tailRms > 2 * off.tailRms && r.tailRms > off.tailRms + JITTER_ABS;
      const l3 = r.maxImpulse <= eps && Math.abs(r.drift) <= Math.abs(off.drift) + 1e-6 * mass * G && newYields === 0 && newBreaks === 0;
      return { newYields, newBreaks, jitters, l3 };
    };
    const on = stand(core, craft, setup, SELF_ON);
    const forced = stand(core, craft, setup, SELF_FORCED);
    const a = read(on);
    const f = read(forced);
    if (a.jitters) jitter++;
    if (a.jitters || !a.l3) bad.push(name);
    for (const [mode, r] of [['off', off], ['on', on]] as const) if (!(r.tilt <= MAX_STAND_TILT)) bad.push(`${name} ${mode} tilted ${r.tilt.toFixed(1)} deg`);
    rows.push(
      `| ${name} | ${craft.nodes.length} | ${on.maxActive} | ${on.maxPairs} | ${on.maxImpulse.toExponential(2)} | ${eps.toExponential(2)} | ${off.drift.toExponential(4)} | ${on.drift.toExponential(4)} | ${a.newYields} | ${a.newBreaks} | ${(1e3 * off.tailRms).toFixed(3)} | ${(1e3 * on.tailRms).toFixed(3)} | ${a.l3 ? 'pass' : 'miss'} | ${on.ms.toFixed(2)} | ${forced.maxPairs} | ${forced.maxImpulse.toExponential(2)} | ${f.newYields}/${f.newBreaks} | ${f.l3 ? 'pass' : 'miss'} | ${(1e3 * off.excess).toFixed(1)} | ${off.ms.toFixed(2)} | ${off.tilt.toFixed(2)} | ${on.tilt.toFixed(2)} |`,
    );
  }
  const share = jitter / CATALOGUE.length;
  const table = [
    `L3 (${STEPS} steps on flat rock, sleeping on, craft contact on; ε = ${EPS_SHARE} m g dt per step). On = activation (asserted); forced = every part active (information).`,
    '',
    '| craft | nodes | active nodes (max) | self pairs on (max) | self impulse on, N s | ε, N s | drift off, J | drift on, J | new yields on | new breaks on | tail RMS off, mm/s | tail RMS on, mm/s | L3 on | ms/step on | self pairs forced | self impulse forced, N s | new yields/breaks forced | L3 forced | excess off, mm | ms/step off | tilt off, deg | tilt on, deg |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows,
    '',
    `Jitter at rest (on): ${jitter} of ${CATALOGUE.length} craft (${(100 * share).toFixed(0)}%; the gate is 5%).`,
  ].join('\n');
  console.log(table);
  mkdirSync(new URL('../artifacts/self-collision/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../artifacts/self-collision/l3.md', import.meta.url), table + '\n');
  assert.equal(jitter, 0, 'a craft jitters at rest');
  assert.deepEqual(bad, [], 'L3 missed');
});
