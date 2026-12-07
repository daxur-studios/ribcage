/**
 * Plan 013, phase 13.5b: how often a part that breaks is left hanging on a strand (one or two nodes),
 * counted at the end of each run with `findHangs`. Measurement only: the counts are printed and
 * written to `artifacts/stability/strands.tsv` (local); nothing is asserted beyond the runs finishing.
 *
 * Scenes: the plane's hard pull at 180 m/s (ER 006, 6.11) at α 0 and the default; the hopper's 7 m/s
 * drop on the five rough spots and 30 unchosen ones at α 0 and the default; the hopper dropped on
 * the rover and the plane into the tall rocket (8.10) at the default.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { HOPPER_FILE, hopperOnRover, planeIntoRocket, runScene, type Scene } from '../src/collision-scenes.ts';
import { lostLegs, prepareDrop, ROUGH_SPOTS, scatterSpots, type Spot } from '../src/landing.ts';
import { EVENT_BREAK } from '../src/core.ts';
import { loadCraft } from '../src/parts/craft-file.ts';
import { STRUCT_DAMP_DEFAULT } from '../src/parts/part.ts';
import { preparePlaneFlight } from '../src/plane-flight.ts';
import { LoadPilot, pullSchedule, trimAt } from '../src/plane-load.ts';
import { World } from '../src/world.ts';
import { Checkpoints, heartbeat } from './progress.ts';
import { loadCore } from './stability-support.ts';
import { findHangs, type Hang } from './strand-support.ts';

const core = await loadCore();
const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const PLANE = fixture('plane.craft.json');
const HOPPER = fixture(HOPPER_FILE);

interface Row {
  scene: string;
  rate: number;
  broken: number;
  hangs: Hang[];
  note: string;
}

function hangsOf(world: World, mass: ArrayLike<number>): Hang[] {
  const snap = world.snapshot();
  return findHangs(world.nodeCount, snap.beams, world.bodies().nodeBody, mass);
}

function brokenCount(world: World): number {
  const f = world.snapshot().beams.flags;
  let k = 0;
  for (let i = 0; i < f.length; i++) if ((f[i]! & 2) !== 0) k++;
  return k;
}

function pull(rate: number): Row {
  const flight = preparePlaneFlight(PLANE, { speed: 180, trim: trimAt(loadCraft(PLANE).craft, 180) });
  const craft = flight.loaded.craft;
  if (rate !== STRUCT_DAMP_DEFAULT) flight.setup.setStructDamp(0, craft.nodes.length, rate);
  const world = new World(core);
  try {
    world.apply(flight.setup);
    const pilot = new LoadPilot(flight, pullSchedule(120, 6, 10));
    for (let s = 1; s <= 600; s++) {
      const b = new CommandBatch();
      pilot.commands(b, world, s);
      world.apply(b);
      world.step();
      if (s % 60 === 0) heartbeat(s / 60);
    }
    return { scene: 'plane hard pull 180 m/s', rate, broken: brokenCount(world), hangs: hangsOf(world, craft.nodes.map((n) => n.mass)), note: `${world.vessels().ids} vessels` };
  } finally {
    world.free();
  }
}

function hopperDrop(spot: Spot, rate: number): Row {
  const flight = prepareDrop(HOPPER, spot, 7);
  const craft = flight.loaded.craft;
  if (rate !== STRUCT_DAMP_DEFAULT) flight.setup.setStructDamp(0, craft.nodes.length, rate);
  const world = new World(core);
  const broken = new Set<number>();
  try {
    world.apply(flight.setup);
    for (let s = 0; s < 1200; s++) {
      world.step();
      if (s % 60 === 0) heartbeat(s / 60);
      for (const e of world.events()) if (e.kind === EVENT_BREAK) broken.add(e.index);
    }
    const lost = lostLegs(craft, broken).map((l) => (l ? 1 : 0)).join('');
    return { scene: `hopper 7 m/s ${spot.name}`, rate, broken: broken.size, hangs: hangsOf(world, craft.nodes.map((n) => n.mass)), note: `lost ${lost}` };
  } finally {
    world.free();
  }
}

function collision(scene: Scene): Row {
  let row: Row | null = null;
  runScene(core, scene, (world, s) => {
    if (s % 60 === 0) heartbeat(s / 60);
    if (s === scene.steps - 1) row = { scene: scene.name, rate: STRUCT_DAMP_DEFAULT, broken: brokenCount(world), hangs: hangsOf(world, scene.mass), note: `${world.vessels().ids} vessels` };
  });
  if (row === null) throw new Error(`${scene.name}: no last step seen`);
  return row;
}

const rows: Row[] = [];
const cp = new Checkpoints(7, 'stages');
const fmt = (r: Row): string => {
  const one = r.hangs.filter((h) => h.cut.length === 1).length;
  const two = r.hangs.length - one;
  const mass = r.hangs.reduce((s, h) => s + h.mass, 0);
  const hold = r.hangs.reduce((s, h) => Math.max(s, h.holdRatio), 0);
  const list = r.hangs.map((h) => `${h.nodes.length}n/${h.mass.toFixed(0)}kg on ${h.cut.length} (${h.holdRatio.toFixed(3)})`).join('; ');
  return [r.scene, r.rate, r.broken, r.hangs.length, one, two, mass.toFixed(1), hold.toFixed(3), r.note, list].join('\t');
};

test('strand holds: the plane hard pull at α 0 and the default', () => {
  for (const rate of [0, STRUCT_DAMP_DEFAULT]) {
    rows.push(pull(rate));
    cp.next(`plane pull, rate ${rate}`);
  }
});

// Plan 027 phase 23.3: this is measurement only (nothing is asserted beyond the runs finishing), so
// by default it runs the five rough spots and 6 of the 30 unchosen ones; RIBCAGE_STRANDS_ALL=1 runs all 30.
const SCATTER = process.env.RIBCAGE_STRANDS_ALL === '1' ? 30 : 6;

test(`strand holds: the hopper 7 m/s drops, five rough spots and ${SCATTER} unchosen, at α 0 and the default`, () => {
  for (const rate of [0, STRUCT_DAMP_DEFAULT]) {
    for (const spot of [...ROUGH_SPOTS, ...scatterSpots(SCATTER)]) rows.push(hopperDrop(spot, rate));
    cp.next(`hopper drops, rate ${rate}`);
  }
});

test('strand holds: the hopper on the rover and the plane into the rocket', () => {
  rows.push(collision(hopperOnRover(HOPPER)));
  cp.next('hopper on the rover');
  rows.push(collision(planeIntoRocket(PLANE, fixture('tall-rocket.craft.json'))));
  cp.next('plane into the rocket');
});

test('strand holds: the table', () => {
  const head = 'scene\trate\tbroken\thangs\ton_1\ton_2\thung_kg\tmax_hold_ratio\tnote\tgroups';
  const text = [head, ...rows.map(fmt)].join('\n') + '\n';
  mkdirSync(new URL('../artifacts/stability/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../artifacts/stability/strands.tsv', import.meta.url), text);
  console.log(text);
  // A summary per scene family and rate.
  const fam = new Map<string, { runs: number; withHang: number; hangs: number; broke: number }>();
  for (const r of rows) {
    const key = `${r.scene.replace(/ (rough-.|scatter-\d+)$/, '')} @${r.rate}`;
    const f = fam.get(key) ?? { runs: 0, withHang: 0, hangs: 0, broke: 0 };
    f.runs++;
    if (r.broken > 0) f.broke++;
    if (r.hangs.length > 0) f.withHang++;
    f.hangs += r.hangs.length;
    fam.set(key, f);
  }
  for (const [k, f] of fam) console.log(`${k}: ${f.runs} runs, ${f.broke} broke something, ${f.withHang} left a strand hold, ${f.hangs} holds in all`);
  cp.next('table');
});
