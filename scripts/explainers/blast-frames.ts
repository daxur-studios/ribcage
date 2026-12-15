/**
 * Purpose: dump the real motion of Plan 022's travelling shock front (phase 22.2b) for
 * web/explainers/blast.html: "Blast near a tower" as `src/blast-scenes.ts` builds it (400 kg between two
 * clad towers), the same towers at about 1 km and 2.2 km from a 1 kt nuclear blast (taken as 500 t of
 * TNT, the ER's assumption), and a small timing study (front lifetimes by yield, and when single free
 * nodes are first pushed and for how long). Every drawn number comes from this file's output or from
 * the engineering record's 22.2b section (copied into `er`, labelled). Phase 22.2c adds "Blast near a bare tower"
 * (`buildBareBlastTowers`: the same 400 kg blast and towers with no walls, every member 0.3 m wide to the blast),
 * and the same bare towers with no width for comparison.
 * Value: the explainer is the simulation, replayed; no hand-made animation, and nothing is tuned: the
 * towers' fates are reported as the engine gives them.
 * Usage: node --experimental-strip-types scripts/explainers/blast-frames.ts   (writes dist/web/explainers/blast-frames.json)
 * Needs: target/wasm32-unknown-unknown/release/beam_core.wasm (pnpm build:wasm).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { CommandBatch } from '../../src/commands.ts';
import { BEAM_BROKEN, BEAM_YIELDED, Core, EVENT_BREAK } from '../../src/core.ts';
import { BLAST_HEIGHT, BLAST_RADIUS, BLAST_YIELD_KG, FAR_TOWER_X, MEMBER_BLAST_WIDTH, NEAR_TOWER_X, buildBareBlastTowers, buildBlastTowers, type BlastSceneOptions, type BlastTower } from '../../src/blast-scenes.ts';
import { ACTION_START_STEP, MEMBER, STANDARD_TOWER, towerStruct } from '../../src/scenes3d.ts';
import { World } from '../../src/world.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const cm = (v: number) => Math.round(v * 100);
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const progress = (done: number, total: number, message: string) => console.log(JSON.stringify({ type: 'progress', done, total, unit: 'steps', message: `scenes: ${message}` }));

/** A node counts as touched once it differs this much (metres) from the same node in a control world with no blast, step for step (the towers are still settling when the blast is sent). */
const TOUCH = 1e-3;

interface TowerRun {
  x: number;
  touchStep: number | null;
  touchTime: number | null;
  /** First step offset at which the front's radius had reached the tower's nearest face. */
  frontStep: number | null;
  frameBroken: number;
  tiesBroken: number;
  faceTiesBroken: number;
  wallsOff: number;
  faceWallsOff: number;
  /** Step offsets (0 = the step the blast is sent) at which a wall lost its fourth tie. */
  wallOffAt: number[];
  maxSway: number;
  finalRoofX: number;
  finalRoofY: number;
}

/** One tower scene: two towers (clad, or bare with `bare`) and one blast at the origin, frames chosen by `record(offset)`. */
function runTowers(label: string, yieldKg: number, radius: number, nearX: number, farX: number, steps: number, record: (offset: number) => boolean, bare?: Partial<BlastSceneOptions>) {
  const build = (b: CommandBatch) => (bare ? buildBareBlastTowers(b, { nearX, farX, ...bare }) : buildBlastTowers(b, { nearX, farX }));
  const w = new World(core);
  const ctl = new World(core);
  try {
    const b = new CommandBatch();
    const lay = build(b);
    if (w.apply(b).rejected !== 0) throw new Error('the scene builds with rejected commands');
    const b2 = new CommandBatch();
    build(b2);
    ctl.apply(b2);
    const storeys = STANDARD_TOWER.storeys;
    const towers: BlastTower[] = [lay.near, lay.far];
    const runs: TowerRun[] = towers.map((t) => ({ x: t.x, touchStep: null, touchTime: null, frontStep: null, frameBroken: 0, tiesBroken: 0, faceTiesBroken: 0, wallsOff: 0, faceWallsOff: 0, wallOffAt: [], maxSway: 0, finalRoofX: 0, finalRoofY: 0 }));
    const tiesLeft = towers.map(() => new Array<number>(4 * storeys).fill(4));
    const roof = (t: BlastTower, p: Float64Array) => {
      let sx = 0, sy = 0;
      for (let c = 0; c < 4; c++) { sx += p[3 * t.node(storeys, c)]!; sy += p[3 * t.node(storeys, c) + 1]!; }
      return { x: sx / 4 - t.x, y: sy / 4 };
    };
    let ref: Float64Array | null = null;
    let roofY0 = [0, 0];
    const rows: { front: number; time: number; nodes: number; clipped: number; impulseSize: number }[] = [];
    const out = { step: [] as number[], front: [] as number[], time: [] as number[], pos: [] as number[][][], flag: [] as string[][] };
    let ends: number[][] | null = null;
    const total = ACTION_START_STEP + steps;
    for (let s = 0; s < total; s++) {
      const c = new CommandBatch();
      if (s === ACTION_START_STEP) {
        ref = Float64Array.from(w.positions());
        roofY0 = towers.map((t) => roof(t, ref!).y);
        c.blast(0, BLAST_HEIGHT, 0, yieldKg, radius);
      }
      w.apply(c);
      w.step();
      ctl.step();
      const off = s - ACTION_START_STEP;
      const row = w.core.blasts(w.host)[0];
      if (row) rows.push({ front: row.front, time: row.time, nodes: row.nodes, clipped: row.clipped, impulseSize: row.impulseSize });
      const p = w.positions();
      const q = ctl.positions();
      for (const e of w.events()) {
        if (e.kind !== EVENT_BREAK) continue;
        towers.forEach((t, k) => {
          if (e.index < t.beam0 || e.index >= t.beam0 + t.beamCount) return;
          const r = runs[k]!;
          if (e.index < t.tie0) { r.frameBroken++; return; }
          const panel = (e.index - t.tie0) >> 2;
          r.tiesBroken++;
          if ((panel & 3) === t.blastFace) r.faceTiesBroken++;
          if (--tiesLeft[k]![panel]! === 0) {
            r.wallsOff++;
            if ((panel & 3) === t.blastFace) r.faceWallsOff++;
            r.wallOffAt.push(off);
          }
        });
      }
      if (ref) {
        towers.forEach((t, k) => {
          const r = runs[k]!;
          const rf = roof(t, p);
          r.maxSway = Math.max(r.maxSway, Math.abs(rf.x));
          r.finalRoofX = rf.x;
          r.finalRoofY = rf.y - roofY0[k]!;
          if (r.frontStep === null && row && row.front >= Math.abs(t.x) - STANDARD_TOWER.width / 2) r.frontStep = off;
          if (r.touchStep !== null) return;
          for (let i = t.node0; i < t.node0 + t.nodeCount; i++) {
            const d = Math.hypot(p[3 * i]! - q[3 * i]!, p[3 * i + 1]! - q[3 * i + 1]!, p[3 * i + 2]! - q[3 * i + 2]!);
            if (d > TOUCH) { r.touchStep = off; r.touchTime = row ? r3(row.time) : null; break; }
          }
        });
      }
      if (record(off)) {
        const snap = w.snapshot();
        if (!ends) ends = towers.map((t) => Array.from({ length: t.beamCount * 2 }, (_, i) => snap.beams.ends[2 * t.beam0 + i]! - t.node0));
        out.step.push(off);
        out.front.push(row ? r3(row.front) : 0);
        out.time.push(row ? r3(row.time) : 0);
        out.pos.push(towers.map((t) => {
          const f: number[] = [];
          for (let i = 0; i < t.nodeCount; i++) f.push(cm(p[3 * (t.node0 + i)]! - t.x), cm(p[3 * (t.node0 + i) + 1]!));
          return f;
        }));
        out.flag.push(towers.map((t) => {
          let f = '';
          for (let i = 0; i < t.beamCount; i++) {
            const v = snap.beams.flags[t.beam0 + i]!;
            f += (v & BEAM_BROKEN) !== 0 ? '2' : (v & BEAM_YIELDED) !== 0 ? '1' : '0';
          }
          return f;
        }));
      }
    }
    const last = rows[rows.length - 1];
    // The drawing magnification of a close-up: 10 when the tower sways under a metre (labelled on the page), else 1.
    const mag = runs.map((r) => (r.maxSway < 1 && r.frameBroken === 0 && r.wallsOff === 0 ? 10 : 1));
    return {
      label, yieldKg, radius, blastHeight: BLAST_HEIGHT, steps, bare: !!bare, blastWidth: bare ? (bare.beamWidth ?? MEMBER_BLAST_WIDTH) : 0, storey: STANDARD_TOWER.storey, width: STANDARD_TOWER.width,
      towers: towers.map((t, k) => ({
        x: t.x, nodes: t.nodeCount, panelNode0: bare ? -1 : t.panel(0, 0) - t.node0, tie0: t.tie0 - t.beam0, blastFace: t.blastFace, storeys, mag: mag[k]!,
        ends: ends![k]!,
      })),
      frames: out,
      result: runs.map((r) => ({ ...r, maxSway: r3(r.maxSway), finalRoofX: r3(r.finalRoofX), finalRoofY: r3(r.finalRoofY) })),
      frontRows: rows.length,
      frontReach: last ? r3(last.front) : 0,
      frontLife: last ? r3(last.time) : 0,
      nodesReached: last?.nodes ?? 0,
      clipped: last?.clipped ?? 0,
      hash: w.stateHash.toString(),
    };
  } finally {
    w.free();
    ctl.free();
  }
}

/** How many steps a front lives and how far it reaches, in a world with nothing in it. */
function lifetime(yieldKg: number) {
  const w = new World(core);
  try {
    let n = 0;
    let last = { front: 0, time: 0 };
    for (let s = 0; s < 800; s++) {
      const c = new CommandBatch();
      if (s === 0) c.blast(0, 1, 0, yieldKg, 4000);
      w.apply(c);
      w.step();
      const row = w.core.blasts(w.host)[0];
      if (!row) { if (s > 0) break; continue; }
      n++;
      last = { front: row.front, time: row.time };
    }
    return { kg: yieldKg, steps: n, reach: r3(last.front), seconds: r3(last.time) };
  } finally {
    w.free();
  }
}

/** Free 50 kg nodes at the given distances on the +x axis: the step each is first pushed along x, and the steps it keeps being pushed. */
function probe(yieldKg: number, distances: number[], steps: number) {
  const w = new World(core);
  try {
    const b = new CommandBatch();
    for (const d of distances) b.addNode(d, 1, 0, 1 / 50, 0.05);
    w.apply(b);
    const x0 = Array.from(w.positions());
    let prev = distances.map((_, i) => x0[3 * i]!);
    let vPrev = distances.map(() => 0);
    const first = distances.map(() => -1);
    const lastPush = distances.map(() => -1);
    for (let s = 0; s < steps; s++) {
      const c = new CommandBatch();
      if (s === 0) c.blast(0, 1, 0, yieldKg, 4000);
      w.apply(c);
      w.step();
      const p = w.positions();
      distances.forEach((_, i) => {
        const v = p[3 * i]! - prev[i]!;
        if (v - vPrev[i]! > 1e-9) { if (first[i]! < 0) first[i] = s; lastPush[i] = s; }
        prev[i] = p[3 * i]!;
        vPrev[i] = v;
      });
    }
    return { kg: yieldKg, nodes: distances.map((r, i) => ({ r, firstStep: first[i]!, pushSteps: first[i]! < 0 ? 0 : lastPush[i]! - first[i]! + 1, speed: r3(vPrev[i]! * 60) })) };
  } finally {
    w.free();
  }
}

/**
 * What the bare standard tower catches, seen from a blast far off along `x` (square on to one face): its nodes' own
 * footprints (all a bare frame caught before 22.2c), its members at the given width weighted by facing (no member
 * shields another), and the outline of the tower as one solid wall.
 */
function catchArea(width: number) {
  const { struct } = towerStruct(STANDARD_TOWER);
  let members = 0;
  for (const b of struct.beams) {
    const p = struct.nodes[b.a]!, q = struct.nodes[b.b]!;
    const d = [q.x - p.x, q.y - p.y, q.z - p.z];
    const len = Math.hypot(d[0]!, d[1]!, d[2]!);
    members += width * len * Math.sqrt(Math.max(0, 1 - (d[0]! / len) ** 2));
  }
  const r = Math.max(MEMBER.radius, 0.05);
  return {
    nodes: struct.nodes.length, nodeArea: r3(struct.nodes.length * Math.PI * r * r), footprint: r3(Math.PI * r * r),
    members: struct.beams.length, width, memberArea: r3(members),
    outline: r3(STANDARD_TOWER.width * (STANDARD_TOWER.storeys * STANDARD_TOWER.storey + 2 * MEMBER.radius)),
    // The four feet are pinned; every other node is one member node.
    freeMass: (struct.nodes.length - 4) * MEMBER.nodeMass,
  };
}

const NUKE_KG = 500_000;
const NUKE_NEAR_X = 1000;
const NUKE_FAR_X = -2200;
const TOTAL = 7;

progress(0, TOTAL, 'blast near a tower (400 kg)');
// One drawn frame per step through the first push (0.7 s), every second step after that, every sixth for the long sway.
const tower = runTowers('Blast near a tower', BLAST_YIELD_KG, BLAST_RADIUS, NEAR_TOWER_X, FAR_TOWER_X, 540, (o) => (o >= -1 && o < 40) || (o >= 40 && o < 240 && o % 2 === 0) || (o >= 240 && o % 6 === 0));

progress(1, TOTAL, '1 kt nuclear (500 t of TNT) at 1 km and 2.2 km');
const nuclear = runTowers('1 kt nuclear', NUKE_KG, 4000, NUKE_NEAR_X, NUKE_FAR_X, 1200, (o) => (o >= -1 && o < 300 && o % 2 === 0) || (o >= 300 && o < 600 && o % 4 === 0) || (o >= 600 && o % 10 === 0));

progress(2, TOTAL, 'blast near a bare tower (400 kg, members 0.3 m wide)');
// The bare near tower is torn off its feet and thrown: one frame per step through the first push, then every second, every fourth.
const bareTower = runTowers('Blast near a bare tower', BLAST_YIELD_KG, BLAST_RADIUS, NEAR_TOWER_X, FAR_TOWER_X, 600, (o) => (o >= -1 && o < 40) || (o >= 40 && o < 240 && o % 2 === 0) || (o >= 240 && o % 4 === 0), {});

progress(3, TOTAL, 'the same bare towers with no blast width');
const bareNoWidth = runTowers('Bare tower, no blast width', BLAST_YIELD_KG, BLAST_RADIUS, NEAR_TOWER_X, FAR_TOWER_X, 600, (o) => o === -1 || o === 599, { beamWidth: 0 });

progress(4, TOTAL, 'the bare towers at 100 kg');
const bare100 = runTowers('Bare tower, 100 kg', 100, BLAST_RADIUS, NEAR_TOWER_X, FAR_TOWER_X, 600, (o) => o === -1 || o === 599, {});

progress(5, TOTAL, 'front lifetimes');
const lifetimes = [1, 10, 100, 400, NUKE_KG].map(lifetime);

progress(6, TOTAL, 'single node probes');
const probes = [probe(100, [6, 60], 80), probe(NUKE_KG, [1000, 2200], 700)];
progress(7, TOTAL, 'done');

const out = {
  stepHz: 60,
  tower,
  nuclear,
  bareTower,
  bareNoWidth: { result: bareNoWidth.result, hash: bareNoWidth.hash },
  bare100: { yieldKg: 100, result: bare100.result, hash: bare100.hash },
  bareArea: catchArea(MEMBER_BLAST_WIDTH),
  lifetimes,
  probes,
  // Copied from docs/engineering-records/022_explosions.md, 2026-12-14: 22.2b (the source's own curves, Swisdak 1994 / Kingery-Bulmash).
  er: {
    source: 'engineering record 22.2b',
    hundredKg: { near: { r: 6, arrival: 0.0035, push: 0.010 }, far: { r: 60, arrival: 0.138, push: 0.024 }, stepsApart: 8 },
    nuclear: { kg: NUKE_KG, r: 1000, arrival: 2.29, push: 0.41, pushSteps: 25, reach: 3200, life: 8.55, lifeSteps: 514, impulseWithin: '2%' },
    assumption: 'a 1 kt nuclear burst is taken as 500 t of TNT: about half the yield goes into blast (Glasstone and Dolan 1977, 1.24)',
    lifeSteps: { '1': 7, '100': 31, '400': 48, '500000': 514 },
  },
};
mkdirSync(new URL('../../dist/web/explainers/', import.meta.url), { recursive: true });
writeFileSync(new URL('../../dist/web/explainers/blast-frames.json', import.meta.url), JSON.stringify(out));
for (const s of [tower, nuclear, bareTower, bareNoWidth, bare100]) {
  console.log(s.label, 'frames', s.frames.step.length, 'hash', s.hash, 'front rows', s.frontRows, 'reach', s.frontReach, 'life', s.frontLife, 'nodes', s.nodesReached, 'clipped', s.clipped);
  s.result.forEach((r, k) => console.log(`  tower ${k} x=${r.x}`, JSON.stringify(r)));
}
console.log('lifetimes', JSON.stringify(lifetimes));
console.log('probes', JSON.stringify(probes));
