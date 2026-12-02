// Purpose: plan 015, phase 15.2: the far-from-origin sweep. Builds or loads the K3 scenes, runs each
// at the origin, at 1, 10, 100, 1,000 and 10,000 km along +x, the (x, z) diagonal and -x, and eight
// one-ulp controls at the origin, all in lockstep in WebAssembly (`src/far-scenes.ts`); the plane in
// flight raised 1, 10 and 100 km (K3 altitude); the water and the f32 render paths (K4, K5); and the
// wide scene (K6). One JSON file per part goes to <out>; the shifted recordings of the farthest runs
// go to <out>/rcrd for the native thread checks (`m12_scale --threads N`).
// Value: the numbers of ER 015's 15.2 tables; nothing here changes the core.
// Phase 15.5 adds `p155`: the raft scenes in an x-sea at 100 to 10,000 km (the water phase fix), the
// deform grid (rover ruts on mud, a hopper's crater on sand) at 100 and 1,000 km, and the plane in
// flight at 25 and 50 km altitude.
// Phase 15.6 adds `k5o`: K5 again with the render origin (ABI 31) at 1, 10, 100 and 1,000 km, and every
// fixture recording replayed with an origin-taking render read each step, ending on its hash.
// Usage: node --experimental-strip-types scripts/far-runs.mjs <out> <k3|alt|k5|k5o|k6|p155|all> [scene,...]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(join(root, ...p.split('/'))).href);
const { Core } = await imp('src/core.ts');
const { World } = await imp('src/world.ts');
const { CommandBatch, NO_SEGMENT, JOINT_SERVO, JOINT_ROTOR } = await imp('src/commands.ts');
const { decodeRecording, encodeRecording, replayRecording } = await imp('src/recording.ts');
const far = await imp('src/far-scenes.ts');
const { recordMech, unitRoverScenario, armScenario } = await imp('src/mech-scenes.ts');
const { catchScenario } = await imp('src/catch-scenes.ts');
const { seaWater } = await imp('src/water-scenes.ts');
const { packSea, surfaceF32 } = await imp('src/water-f32.ts');
const { renderOriginFor } = await imp('src/render-origin.ts');
const { readdirSync } = await import('node:fs');
const { debrisAt, debrisAtF32 } = await imp('src/effects/debris.ts');
const { dustAt, dustAtF32 } = await imp('src/effects/dust.ts');
const skin = await imp('src/skin.ts');
const { counts, append, joinBytes, contactBytes, flagsAll } = await imp('src/collision-scenes.ts');
const { compileRover, driveRover, rover } = await imp('src/parts/rover.ts');
const { ROVER_CAP, ROVER_PARAMS, ROVER_SETTLE_STEPS, ROVER_DRIVE_STEPS, ROVER_REST_STEPS, ROVER_ROTOR, roverField, placeGround, GROUNDS } = await imp('src/ground-scenes.ts');
const { prepareHop, hopCommands, HOP_STEPS } = await imp('src/landing.ts');
const { placeSurface } = await imp('src/ground-scenes.ts');

const out = process.argv[2];
const part = process.argv[3] ?? 'all';
const only = process.argv[4] ? process.argv[4].split(',') : null;
mkdirSync(join(out, 'rcrd'), { recursive: true });
const core = await Core.load(new Uint8Array(readFileSync(join(root, 'target', 'wasm32-unknown-unknown', 'release', 'beam_core.wasm'))));
const fixture = (name) => new Uint8Array(readFileSync(join(root, 'test', 'fixtures', name)));
const recLists = (name) => {
  const r = decodeRecording(fixture(name));
  return { lists: r.lists, steps: r.steps };
};
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---- K3 scenes ---------------------------------------------------------------------------------

/** The slider of core/tests/slider.rs's J3 energy run: pinned rail along x, a body carriage on a 1000 N/m spring, rest 0.1 m. */
function sliderScene() {
  const b = new CommandBatch();
  for (const [x, y, z] of [[-2, 0, 0], [2, 0, 0], [0, 0.5, 0]]) b.addNode(x, y, z, 0, 0.05);
  b.addSegment(NO_SEGMENT, 0, 0.01, 1e-5);
  const cart = [[-0.5, 0, 0, 0.1], [0.5, 0, 0, 0.1], [0, 0, 0.5, 0.1]];
  for (let k = 0; k < 8; k++) cart.push([k & 1 ? 0.25 : -0.25, 0.3 + (k & 2 ? 0.25 : -0.25), k & 4 ? 0.25 : -0.25, 1]);
  cart.forEach(([x, y, z, m], i) => {
    b.addNode(x, y, z, 1 / m, 0.05);
    b.setNodeSegment(3 + i, 0);
  });
  b.makeRigid(0);
  b.addSlider(0, 1, 2, 3, 4, 5);
  b.setSliderSpring(0, 1000, 0, 0.1);
  return { lists: [b.bytes.slice()], steps: 36000 };
}

/** The locked hinge of core/tests/joint_lock.rs: swung to 0.5 rad, locked (break 2 MN·m), 1.125 MN·m each way for 2 s, then gravity alone to one minute. */
function hingeScene() {
  const b = new CommandBatch();
  const axis = [[0, 0, -0.5], [0, 0, 0.5], [0, -0.6, 0]];
  for (const [x, y, z] of axis) b.addNode(x, y, z, 0, 0.05);
  b.addSegment(NO_SEGMENT, 0, 0.01, 1e-5);
  const nodes = axis.map((p) => [...p, 1]);
  for (let k = 0; k < 8; k++) nodes.push([k & 1 ? 0.15 : -0.15, -0.6 + (k & 2 ? 0.5 : -0.5), k & 4 ? 0.5 : -0.5, 50]);
  nodes.forEach(([x, y, z, m], i) => {
    b.addNode(x, y, z, 1 / m, 0.05);
    b.setNodeSegment(3 + i, 0);
  });
  b.makeRigid(0);
  b.addJoint(0, 1, 2, 3, 4, 5);
  const far = 3 + 3 + 5; // corner k = 5: +x, low, +z
  const near = 3 + 3 + 7; // corner k = 7: +x, high, +z
  const steps = 3600;
  const lists = [b.bytes.slice()];
  for (let s = 0; s < steps; s++) {
    const c = new CommandBatch();
    if (s === 0) c.setJointTarget(0, JOINT_SERVO, 0.5, 0.5, 1e5);
    if (s === 600) c.setJointLock(0, true, 2e6);
    const tau = s >= 600 && s < 720 ? 1.125e6 : s >= 720 && s < 840 ? -1.125e6 : 0;
    if (tau !== 0) {
      c.addForce(far, tau, 0, 0);
      c.addForce(near, -tau, 0, 0);
    }
    lists.push(c.bytes.slice());
  }
  return { lists, steps };
}

const fromRec = (r) => ({ lists: r.lists, steps: r.steps });

/** The ten K3 scenes (and the K4 flooding run): how to make each and how to run it. */
const SCENES = {
  'unit-circle': { make: () => fromRec(recordMech(core, unitRoverScenario('sand'), 1800, [{ step: 240, id: 'drive' }, { step: 480, id: 'left' }])) },
  'hopper-legs': { make: () => recLists('mech-legs.rcrd') },
  'plane-gear': { make: () => recLists('mech-gear.rcrd') },
  'catch-hold': { make: () => fromRec(recordMech(core, catchScenario(), 3660, [{ step: 60, id: 'drop' }])) },
  'arm-lock': { make: () => fromRec(recordMech(core, armScenario(), 3600, [{ step: 120, id: 'reach' }, { step: 480, id: 'lock' }])) },
  'slider-10min': { make: sliderScene, pairs: false },
  'hinge-lock': { make: hingeScene, pairs: false },
  'raft-waves': { make: () => ({ lists: [fixture('raft.cmds')], steps: 3600 }), xSea: true, snap: 2100 },
  'stack-10min': { make: () => ({ lists: [fixture('stack-awake.cmds')], steps: 36000 }) },
  'head-on': { make: () => recLists('collide-head-on.rcrd') },
  'raft-breach': { make: () => recLists('raft-breach.rcrd'), xSea: true, snap: 2100 },
  'hard-landing': { make: () => recLists('hard-landing.rcrd') },
};

function writeShifted(name, lists, steps, d, opts, hash) {
  const shifted = lists.map((l) => far.shiftList(l, d, opts));
  const rec = { steps, interval: steps + 1, lists: shifted.slice(0, steps + 1), checkpoints: [], finalHash: BigInt('0x' + hash) };
  while (rec.lists.length < steps + 1) rec.lists.push(new Uint8Array(0));
  writeFileSync(join(out, 'rcrd', `${name}.rcrd`), encodeRecording(rec));
}

function runK3() {
  for (const [name, sc] of Object.entries(SCENES)) {
    if (only && !only.includes(name)) continue;
    const t0 = performance.now();
    const { lists, steps } = sc.make();
    const opts = { xSea: !!sc.xSea };
    const cands = [];
    for (const dist of far.FAR_DISTANCES) for (const dir of far.FAR_DIRECTIONS) cands.push(far.shifted(`${dir}@${dist / 1000}km`, far.farShift(dist, dir, sc.snap ?? 1), opts));
    for (let seed = 1; seed <= 8; seed++) cands.push(far.control(seed, opts));
    // The x-sea reference itself: the origin run with the waves turned (a shift of zero).
    const refLists = sc.xSea ? lists.map((l) => far.shiftList(l, [0, 0, 0], opts)) : lists;
    const rows = far.runLockstep(core, refLists, cands, { steps, pairs: sc.pairs ?? true });
    writeFileSync(join(out, `k3-${name}.json`), JSON.stringify({ scene: name, steps, xSea: !!sc.xSea, rows }, null, 1));
    for (const r of rows) if (r.name === '+x@1000km' || r.name === '+x@10000km' || r.name === 'origin') writeShifted(`${name}.${r.name.replace(/[@+]/g, '_')}`, refLists, steps, r.d, {}, r.hash);
    log(`k3 ${name}: ${steps} steps, ${rows.length} worlds, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  }
}

function runAltitude() {
  const { lists, steps } = recLists('plane-circuit.rcrd');
  const cands = [1e3, 1e4, 1e5].map((h) => far.shifted(`alt@${h / 1000}km`, [0, h, 0]));
  for (let seed = 1; seed <= 8; seed++) cands.push(far.control(seed));
  const rows = far.runLockstep(core, lists, cands, { steps });
  writeFileSync(join(out, 'alt-plane-circuit.json'), JSON.stringify({ scene: 'plane-circuit', steps, rows }, null, 1));
  for (const r of rows) if (r.name === 'alt@100km') writeShifted('plane-circuit.alt_100km', lists, steps, r.d, {}, r.hash);
  log(`alt plane-circuit: ${steps} steps`);
}

// ---- K4 and K5: water, effects and skin --------------------------------------------------------

const K5_DIST = [0, 1e3, 1e4, 1e5, 1e6, 2e6, 3e6, 4e6, 5e6, 1e7];

function seaWorld(xSea) {
  const w = new World(core);
  const b = new CommandBatch();
  b.setWater(0, 1025);
  const sea = seaWater();
  for (const wave of sea.waves) {
    const wl = (2 * Math.PI) / wave.k;
    b.addWave(xSea ? 1 : wave.dx, xSea ? 0 : wave.dz, wl, wave.amp, wave.q);
  }
  const r = w.apply(b);
  if (r.rejected) throw new Error('sea refused');
  return { w, sea };
}

function runK5() {
  const rows = [];
  const { w: sw, sea } = seaWorld(false);
  const { w: xw } = seaWorld(true);
  const step = 0;
  const packed = packSea(sea, step);
  const pts = [];
  for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) pts.push([i * 5.13 + 0.37, j * 4.71 + 0.19]);
  for (const dist of K5_DIST) for (const dir of ['+x', 'diag', '-x']) {
    if (dist === 0 && dir !== '+x') continue;
    const d = dist === 0 ? [0, 0, 0] : far.farShift(dist, dir);
    const dSnap = dist === 0 ? [0, 0, 0] : far.farShift(dist, dir, 2100);
    let shader = 0;
    let nan = 0;
    let xsea = 0;
    let xnan = 0;
    for (const [x, z] of pts) {
      const c = sw.waterSample(x + d[0], z + d[2]);
      if (!Number.isFinite(c.height)) nan++;
      else shader = Math.max(shader, Math.abs(surfaceF32(packed, x + d[0], z + d[2]).height - c.height));
      const a = xw.waterSample(x + dSnap[0], z + dSnap[2]);
      const a0 = xw.waterSample(x, z);
      if (!Number.isFinite(a.height)) xnan++;
      else xsea = Math.max(xsea, Math.abs(a.height - a0.height));
    }
    // Effects at this distance: a debris chunk and a dust puff placed at d + local, over their lives.
    let debris = 0;
    let dust = 0;
    const o64 = new Float64Array(4);
    const o32 = new Float64Array(4);
    for (let k = 0; k < 50; k++) {
      const p0 = [d[0] + 3.1 + k * 0.7, d[1] + 2.3, d[2] - 1.7 + k * 0.3];
      const v0 = [1.3 - k * 0.05, 4.2, -0.8 + k * 0.03];
      for (let age = 0; age < 3; age += 0.05) {
        debrisAt(p0, v0, age, 2.5, o64);
        debrisAtF32(p0, v0, age, 2.5, o32);
        for (let q = 0; q < 3; q++) debris = Math.max(debris, Math.abs(o32[q] - o64[q]));
        const puff = { p0, v0, end: 1.4 };
        if (dustAt(puff, age, o64) && dustAtF32(puff, age, o32)) for (let q = 0; q < 3; q++) dust = Math.max(dust, Math.abs(o32[q] - o64[q]));
      }
    }
    rows.push({ dist, dir, d, shaderHeight: shader, coreNaN: nan, xSeaPeriodic: xsea, xSeaNaN: xnan, dSnap, debris, dust, skin: skinAt(d) });
  }
  sw.free();
  xw.free();
  writeFileSync(join(out, 'k5.json'), JSON.stringify({ rows }, null, 1));
  log('k5 done');
}

/** A 1 m cube cell bent a little, with vertices on three faces, skinned at offset d: the f32 shader against the f64 reference. */
function skinAt(d) {
  const rest = [];
  for (let k = 0; k < 8; k++) rest.push(k & 1 ? 1 : 0, k & 2 ? 1 : 0, k & 4 ? 1 : 0);
  const cells = [{ tets: [[0, 1, 2, 4], [7, 6, 5, 3], [1, 0, 3, 5], [2, 3, 0, 6], [4, 5, 6, 0], [3, 2, 1, 7], [5, 4, 7, 1], [6, 7, 4, 2]] }];
  const pos = [];
  const nrm = [];
  for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) {
    const u = 0.05 + i * 0.18;
    const v = 0.05 + j * 0.18;
    pos.push(u, v, 1, u, 1, v, 1, u, v);
    nrm.push(0, 0, 1, 0, 1, 0, 1, 0, 0);
  }
  const count = pos.length / 3;
  const b = skin.bindMesh(rest, cells, pos, nrm, new Uint32Array(count));
  const moved = rest.map((x, i) => x + 0.02 * Math.sin(i * 1.7) + d[i % 3]);
  const p64 = new Float64Array(count * 3);
  const n64 = new Float64Array(count * 3);
  skin.skinMesh(b, moved, p64, n64);
  const tex = new Float32Array(skin.NODE_TEXTURE_WIDTH * 4);
  skin.packNodeTexture(moved, tex);
  const attrs = skin.skinAttributes(b);
  const o = new Float64Array(6);
  let dp = 0;
  let dn = 0;
  for (let v = 0; v < count; v++) {
    skin.shadeVertexF32(tex, attrs, v, o);
    for (let k = 0; k < 3; k++) {
      dp = Math.max(dp, Math.abs(o[k] - p64[v * 3 + k]));
      dn = Math.max(dn, Math.abs(o[3 + k] - n64[v * 3 + k]));
    }
  }
  return { position: dp, normal: dn };
}

// ---- K5 with the render origin (15.6) ---------------------------------------------------------

const K5O_DIST = [1e3, 1e4, 1e5, 1e6];
/** Distances from the render origin the drawn points sit at, m: the lines are under 2,048 m (0.1 mm) and 25 km (1 mm). */
const K5O_RADII = [0, 0.7, 10, 100, 1000, 2000, 5000, 10000, 25000];
const K5O_DIRS = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [Math.SQRT1_2, 0, Math.SQRT1_2], [0.6, 0.0, -0.8], [0, 1, 0]];

/**
 * K5 as reworded in 15.4, read through the origin-taking render read. Per scene distance and direction:
 * pinned and falling nodes at each radius from the render origin the camera rule gives for the scene
 * centre, read for 60 steps with the origin, against the f64 positions less the origin (the error of
 * what is drawn, and the frame-to-frame jitter of the pinned ones); the water shader's f32 copy packed for
 * the origin against the core at the world point; the debris and dust records relative to the origin;
 * the skinned cube at the scene centre relative to the origin.
 */
function runK5o() {
  const rows = [];
  const { w: sw, sea } = seaWorld(false);
  for (const dist of K5O_DIST) for (const dir of ['+x', 'diag', '-x']) {
    const d = far.farShift(dist, dir);
    // The camera target a few metres off the scene centre, as the follow camera leaves it.
    const o = renderOriginFor([d[0] + 3.7, d[1] + 1.9, d[2] - 2.3]);
    const w = new World(core);
    const b = new CommandBatch();
    const radiusOf = [];
    for (const r of K5O_RADII) for (const u of K5O_DIRS) for (const inv of [0, 1]) {
      const f = 0.1234567 + 0.0101 * radiusOf.length;
      b.addNode(o[0] + u[0] * r + f, o[1] + u[1] * r + 2 * f, o[2] + u[2] * r - f, inv, 0.05);
      radiusOf.push({ r, pinned: inv === 0 });
    }
    if (w.apply(b).rejected) throw new Error('k5o nodes refused');
    const hash0 = w.stateHash;
    const near = { err: 0, jitter: 0 };
    const wide = { err: 0, jitter: 0 };
    let plainNear = 0;
    let prev = null;
    let prevP = null;
    for (let s = 0; s < 60; s++) {
      const p = w.positions();
      const at = core.render(w.host, o).slice();
      const plain = core.render(w.host).slice();
      for (let i = 0; i < p.length; i++) {
        const n = radiusOf[Math.floor(i / 3)];
        const bucket = n.r < 2048 ? near : wide;
        const want = p[i] - o[i % 3];
        bucket.err = Math.max(bucket.err, Math.abs(at[i] - want));
        if (n.r < 2048) plainNear = Math.max(plainNear, Math.abs(plain[i] - p[i]));
        if (prev && n.pinned) bucket.jitter = Math.max(bucket.jitter, Math.abs(at[i] - prev[i] - (p[i] - prevP[i])));
      }
      prev = at;
      prevP = p;
      w.step();
    }
    // The read leaves the state alone: the same nodes stepped without it end on the same hash.
    const w2 = new World(core);
    w2.apply(b);
    for (let s = 0; s < 60; s++) w2.step();
    const hashKept = w.stateHash === w2.stateHash && hash0 !== 0n;
    w.free();
    w2.free();
    // Water: the f32 copy packed for the origin, at points near and far from it.
    const waterNear = { err: 0, nan: 0 };
    const waterWide = { err: 0, nan: 0 };
    for (const step of [0]) {
      const packed = packSea(sea, step, o);
      for (const r of [0, 3.3, 50, 700, 2000, 10000, 25000]) for (const u of K5O_DIRS.slice(0, 6)) {
        const x = o[0] + u[0] * r + 0.37;
        const z = o[2] + u[2] * r + 0.19;
        const c = sw.waterSample(x, z);
        const bucket = r < 2048 ? waterNear : waterWide;
        if (!Number.isFinite(c.height)) bucket.nan++;
        else bucket.err = Math.max(bucket.err, Math.abs(surfaceF32(packed, x - o[0], z - o[2]).height + o[1] - c.height));
      }
    }
    // Effects: records taken off the origin in f64 before the f32 path, as the stage uploads them.
    let debris = 0;
    let dust = 0;
    const o64 = new Float64Array(4);
    const o32 = new Float64Array(4);
    for (let k = 0; k < 50; k++) {
      const p0 = [d[0] + 3.1 + k * 0.7, d[1] + 2.3, d[2] - 1.7 + k * 0.3];
      const rel = [p0[0] - o[0], p0[1] - o[1], p0[2] - o[2]];
      const v0 = [1.3 - k * 0.05, 4.2, -0.8 + k * 0.03];
      for (let age = 0; age < 3; age += 0.05) {
        debrisAt(p0, v0, age, 2.5, o64);
        debrisAtF32(rel, v0, age, 2.5, o32);
        for (let q = 0; q < 3; q++) debris = Math.max(debris, Math.abs(o32[q] - (o64[q] - o[q])));
        if (dustAt({ p0, v0, end: 1.4 }, age, o64) && dustAtF32({ p0: rel, v0, end: 1.4 }, age, o32)) {
          for (let q = 0; q < 3; q++) dust = Math.max(dust, Math.abs(o32[q] - (o64[q] - o[q])));
        }
      }
    }
    const skinRel = skinAt([d[0] - o[0], d[1] - o[1], d[2] - o[2]]);
    rows.push({ dist, dir, d, origin: o, near, wide, plainNear, hashKept, waterNear, waterWide, debris, dust, skin: skinRel });
    log('k5o', dist, dir, `near ${near.err.toExponential(2)} wide ${wide.err.toExponential(2)} plain ${plainNear.toExponential(2)}`);
  }
  sw.free();
  // Every fixture recording, replayed with the origin-taking read after each step, ends on its hash.
  const replays = [];
  const files = readdirSync(join(root, 'test', 'fixtures')).filter((f) => f.endsWith('.rcrd')).sort();
  for (const file of files) {
    const rec = decodeRecording(fixture(file));
    const origin = [1048576, -2048, -3072];
    const res = replayRecording(() => {
      const w = new World(core);
      const step = w.step.bind(w);
      w.step = () => {
        const r = step();
        core.render(w.host, origin);
        return r;
      };
      return w;
    }, rec);
    replays.push({ file, steps: res.steps, ends: res.ok && res.hash === rec.finalHash });
  }
  writeFileSync(join(out, 'k5o.json'), JSON.stringify({ rows, replays }, null, 1));
  log('k5o done', `${replays.filter((r) => r.ends).length} of ${replays.length} recordings end on their hash`);
}

// ---- K6: the wide scene ------------------------------------------------------------------------

/**
 * Five driven rovers on a flat 257 x 257 terrain of 160 m cells (41 km a side). `spread`: at the four
 * corners (27.6 km out) and the centre, all driving the same way, so each corner rover's travel can be
 * held against the centre one's. Close: in a 5 m knot, two pairs driving into each other, so the
 * contact pairs are live.
 */
function wideScene(spread) {
  const t = new CommandBatch();
  t.setTerrain(257, 257, -20480, -20480, 160, 0.8);
  const records = [t.bytes.slice(), contactBytes(0.5, 2)];
  const n = counts();
  const spans = [];
  const at = spread
    ? [[-19500, -19500, 2], [19500, -19500, 2], [-19500, 19500, 2], [19500, 19500, 2], [0, 0, 2]]
    : [[-3, 0, 2], [3, 0, -2], [-3, 2.6, 2], [3, 2.6, -2], [0, -2.6, 2]];
  at.forEach(([x, z, speed], i) => {
    const r = rover({ ...ROVER_PARAMS, x, z });
    const b = new CommandBatch();
    compileRover(b, r);
    driveRover(b, r, speed, ROVER_CAP);
    spans.push(append(records, b.bytes, n, `rover-${i}`));
  });
  for (const s of spans) records.push(flagsAll(n, s));
  return { setup: joinBytes(records), spans };
}

const centroid = (p, s) => {
  const c = [0, 0, 0];
  for (let i = s.node0; i < s.node0 + s.nodes; i++) for (let k = 0; k < 3; k++) c[k] += p[i * 3 + k] / s.nodes;
  return c;
};

function runK6() {
  const rows = [];
  const steps = 600;
  for (const spread of [false, true]) {
    const { setup, spans } = wideScene(spread);
    const lists = [setup];
    const world = new World(core);
    const r = world.apply(CommandBatch.fromBytes(setup));
    const start = spans.map((s) => centroid(world.positions(), s));
    let ms = 0;
    let pairs = 0;
    let nan = 0;
    for (let s = 0; s < steps; s++) {
      const t = performance.now();
      world.step();
      ms += performance.now() - t;
      pairs += world.craftPairs().gap.length;
      lists.push(new Uint8Array(0));
    }
    const p = world.positions();
    for (let i = 0; i < p.length; i++) if (!Number.isFinite(p[i])) nan++;
    // Each rover's travel (end centroid less start); spread: the largest difference from the centre rover's.
    const travel = spans.map((s, i) => centroid(p, s).map((x, k) => x - start[i][k]));
    let travelDiff = 0;
    if (spread) for (let i = 0; i < 4; i++) for (let k = 0; k < 3; k++) travelDiff = Math.max(travelDiff, Math.abs(travel[i][k] - travel[4][k]));
    const hash = world.stateHash.toString(16);
    world.free();
    const name = spread ? 'wide-spread' : 'wide-close';
    writeFileSync(join(out, 'rcrd', `${name}.rcrd`), encodeRecording({ steps, interval: steps + 1, lists, checkpoints: [], finalHash: BigInt('0x' + hash) }));
    rows.push({ name, rejected: r.rejected, nodes: p.length / 3, msPerStep: ms / steps, pairs, nan, hash, travel, travelDiff });
  }
  writeFileSync(join(out, 'k6.json'), JSON.stringify({ rows }, null, 1));
  log('k6 done', JSON.stringify(rows));
}

// ---- Phase 15.5 ------------------------------------------------------------------------------

/** The rover of the 7.3 scenes on mud with its deform grid: settle, drive 25 s, rest 10 s, as lists. */
function roverMudScene() {
  const mud = GROUNDS.find((g) => g.name === 'mud');
  const r = rover(ROVER_PARAMS);
  const setup = new CommandBatch();
  placeGround(setup, roverField(), mud);
  compileRover(setup, r);
  const steps = ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS + ROVER_REST_STEPS;
  const lists = [setup.bytes.slice()];
  for (let s = 0; s < steps; s++) {
    const b = new CommandBatch();
    if (s === ROVER_SETTLE_STEPS) driveRover(b, r, ROVER_ROTOR, ROVER_CAP);
    if (s === ROVER_SETTLE_STEPS + ROVER_DRIVE_STEPS) driveRover(b, r, 0, ROVER_CAP);
    lists.push(b.bytes.slice());
  }
  return { lists, steps };
}

/** The 4.8 hop landing on sand (its crater), as lists. */
function hopSandScene() {
  const sand = GROUNDS.find((g) => g.name === 'sand');
  const hop = prepareHop(readFileSync(join(root, 'test', 'fixtures', 'hopper.craft.json'), 'utf8'));
  placeSurface(hop.flight.setup, hop.flight.field, sand);
  const lists = [hop.flight.setup.bytes.slice()];
  for (let s = 0; s < HOP_STEPS; s++) {
    const b = new CommandBatch();
    hopCommands(b, hop, s);
    lists.push(b.bytes.slice());
  }
  return { lists, steps: HOP_STEPS };
}

/** A control at distance: the scene moved by `d`, then its setup's nodes one ulp off. */
const farControl = (name, d, seed, opts = {}) => ({ name, d, list: (b, k) => (k === 0 ? far.perturbList(far.shiftList(b, d, opts), seed) : far.shiftList(b, d, opts)) });

function run155() {
  const jobs = [
    { name: 'raft-breach', sc: SCENES['raft-breach'], dists: [1e5, 1e6, 3e6, 4e6, 1e7], ctl: [] },
    { name: 'raft-waves', sc: SCENES['raft-waves'], dists: [1e5, 1e6, 3e6, 4e6, 1e7], ctl: [] },
    { name: 'rover-mud', sc: { make: roverMudScene }, dists: [1e5, 1e6], ctl: [0, 1e5, 1e6] },
    { name: 'hop-sand', sc: { make: hopSandScene }, dists: [1e5, 1e6], ctl: [0, 1e5, 1e6] },
  ];
  for (const j of jobs) {
    if (only && !only.includes(j.name)) continue;
    const t0 = performance.now();
    const { lists, steps } = j.sc.make();
    const opts = { xSea: !!j.sc.xSea };
    const cands = [];
    for (const dist of j.dists) for (const dir of far.FAR_DIRECTIONS) cands.push(far.shifted(`${dir}@${dist / 1000}km`, far.farShift(dist, dir, j.sc.snap ?? 1), opts));
    for (const dist of j.ctl) for (let seed = 1; seed <= 4; seed++) cands.push(farControl(`ulp-${seed}@${dist / 1000}km`, dist ? far.farShift(dist, '+x') : [0, 0, 0], seed, opts));
    const refLists = j.sc.xSea ? lists.map((l) => far.shiftList(l, [0, 0, 0], opts)) : lists;
    const rows = far.runLockstep(core, refLists, cands, { steps, pairs: false });
    writeFileSync(join(out, `p155-${j.name}.json`), JSON.stringify({ scene: j.name, steps, xSea: opts.xSea, rows }, null, 1));
    for (const r of rows) if (r.name === '+x@10000km' || r.name === '+x@4000km' || r.name === 'origin') writeShifted(`${j.name}.p155.${r.name.replace(/[@+]/g, '_')}`, refLists, steps, r.d, {}, r.hash);
    log(`p155 ${j.name}: ${steps} steps, ${rows.length} worlds, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  }
  if (!only || only.includes('alt')) {
    const { lists, steps } = recLists('plane-circuit.rcrd');
    const cands = [1e4, 2.5e4, 5e4].map((h) => far.shifted(`alt@${h / 1000}km`, [0, h, 0]));
    for (let seed = 1; seed <= 8; seed++) cands.push(far.control(seed));
    const rows = far.runLockstep(core, lists, cands, { steps });
    writeFileSync(join(out, 'p155-alt-plane-circuit.json'), JSON.stringify({ scene: 'plane-circuit', steps, rows }, null, 1));
    log(`p155 alt plane-circuit: ${steps} steps`);
  }
}

if (part === 'k3' || part === 'all') runK3();
if (part === 'alt' || part === 'all') runAltitude();
if (part === 'k5' || part === 'all') runK5();
if (part === 'k5o' || part === 'all') runK5o();
if (part === 'k6' || part === 'all') runK6();
if (part === 'p155') run155();
