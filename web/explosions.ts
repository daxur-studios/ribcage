/**
 * Purpose: plan 022, phase 22.6. The Explosions page: the scenes of `src/explosion-scenes.ts` drawn as they
 * run, a yield from 1 kg of TNT to a 1 kt bomb, the effects on or off, slow motion, and what each scene
 * measures: the push each free probe took against the published curve, the towers' walls (drawn as plates,
 * `blast-walls.ts`) and frames, the crater and the box in it, and which fuel tanks of the rocket and plane
 * crashes burst or blast.
 * Value: Node checks the same scenes and ends on the same hash; here a person sees the run, and that the
 * effects change nothing in it.
 */

import { CommandBatch, DEFORM_GRID_CELL, DEFORM_GRID_N } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import { readFrameInput } from '../src/effect-feed.ts';
import { ExplosionEffect, RINGS } from '../src/effects/explosion.ts';
import { EffectLayer } from '../src/effects/layer.ts';
import {
  buildExplosionScene,
  CRATER_CHECK_STEPS,
  CRATER_SAVE_STEP,
  CraterCheck,
  craterRadius,
  CrashWatch,
  DEFAULT_YIELD,
  EXPLOSION_SCENE_IDS,
  isCrashScene,
  KILOTON_KG,
  LawMeter,
  roundYield,
  SAND_X0,
  TowerWatch,
  type ExplosionScene,
  type ExplosionSceneId,
  type TowerReading,
} from '../src/explosion-scenes.ts';
import { CRUISE_SPEED } from '../src/plane-flight.ts';
import { CRASH_SPACING, PLANE_FUEL, PLANE_HEIGHT, TANK_FUEL } from '../src/tank-scenes.ts';
import { World } from '../src/world.ts';
import { Color, DoubleSide, GridHelper, Mesh, MeshStandardMaterial, PlaneGeometry, type Object3D } from 'three/webgpu';
import { WallPlates } from './blast-walls.ts';
import { Stage } from './stage3d.ts';

const DT = 1 / 60;
const LOG_MAX = Math.log10(KILOTON_KG);
const SAND_RGB = [0.62, 0.52, 0.34] as const;
/** The sand patch's half width, metres: the deform grid is 128 cells of 25 cm. */
const PATCH = (DEFORM_GRID_N * DEFORM_GRID_CELL) / 2;

const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const canvas = el<HTMLCanvasElement>('canvas');
const sceneBox = el<HTMLSelectElement>('scene');
const yieldBox = el<HTMLInputElement>('yield');
const yieldText = el('yieldText');
const fxBox = el<HTMLInputElement>('fx');
const windBox = el<HTMLInputElement>('wind');
function windLabel() {
  const speed = windBox.valueAsNumber;
  el('drift').textContent = speed ? `${speed > 0 ? '→' : '←'} ${Math.abs(speed)} m/s` : 'Calm';
  el<HTMLButtonElement>('reverse').disabled = !speed;
}
const slowBox = el<HTMLInputElement>('slow');
/** Slow motion plays a quarter of a step per frame's worth of time; the steps themselves are unchanged. */
const SLOW_RATE = 0.25;
const pauseButton = el<HTMLButtonElement>('pause');
const plain = el('plain');
const status = el('status');

let core: Core;
let stage: Stage;
let world: World | null = null;
let scene: ExplosionScene | null = null;
let meter: LawMeter | null = null;
let watch: TowerWatch | null = null;
let crater: CraterCheck | null = null;
let crash: CrashWatch | null = null;
let planeText = '';
let fx: ExplosionEffect | null = null;
let layer: EffectLayer | null = null;
let walls: WallPlates | null = null;
let yieldKg = DEFAULT_YIELD.law;
let steps = 0;
let endHash = '';
let paused = false;
let groundDirty = false;
let drawn = { nodes: -1, beams: -1 };
const extras: Object3D[] = [];

/** Up to three significant figures, no trailing zeros. */
const num = (x: number): string => String(Number(x.toPrecision(3)));
const len = (m: number): string => (Math.abs(m) < 1 ? `${Math.round(m * 100)} cm` : `${num(m)} m`);
const pct = (x: number): string => `${(100 * x).toFixed(2)}%`;
const secs = (n: number): string => `${num(n * DT)} s`;

function yieldLabel(kg: number): string {
  const t = kg >= 1000 ? `${num(kg / 1000)} t of TNT` : `${num(kg)} kg of TNT`;
  return kg >= KILOTON_KG ? `${t}, about a 1 kt bomb` : t;
}

/** The slider is logarithmic: 0 is 1 kg, 100 is 500 t. */
const sliderKg = (i: number): number => roundYield(Math.pow(10, (i * LOG_MAX) / 100));
const sliderOf = (kg: number): number => Math.round((100 * Math.log10(kg)) / LOG_MAX);

function setYieldBox(): void {
  // The crash scenes' blasts are set by their fuel.
  const fixed = isCrashScene(sceneBox.value as ExplosionSceneId);
  yieldBox.disabled = fixed;
  yieldBox.value = String(sliderOf(yieldKg));
  yieldText.textContent = fixed ? 'set by the fuel' : yieldLabel(yieldKg);
}

function restart(): void {
  meter?.free();
  crater?.free();
  world?.free();
  const id = sceneBox.value as ExplosionSceneId;
  const w = new World(core);
  const b = new CommandBatch();
  const s = buildExplosionScene(b, id, yieldKg, false, planeText);
  w.apply(b);
  for (const more of s.more) w.apply(more);
  world = w;
  scene = s;
  steps = 0;
  endHash = '';
  meter = id === 'law' ? new LawMeter(core, s) : null;
  watch = s.towers ? new TowerWatch(s.towers, w.positions().slice()) : null;
  crater = s.crater ? new CraterCheck(core, s) : null;
  crash = isCrashScene(id) ? new CrashWatch() : null;
  fx = new ExplosionEffect();
  layer = new EffectLayer([fx]);
  layer.enabled = fxBox.checked;
  stage.makeBlast(fx.puffPool, fx.chunkPool, RINGS);
  showFx();
  setGround(s, w);
  // The clad towers' walls as plates; setGround removes the last scene's.
  walls = s.towers ? WallPlates.of(s.towers) : null;
  if (walls) {
    extras.push(walls.mesh);
    stage.scene.add(walls.mesh);
  }
  drawn = { nodes: -1, beams: -1 };
  setView(s);
}

function step(): void {
  if (!world || !scene) return;
  const b = new CommandBatch();
  scene.script(steps, b);
  world.apply(b);
  world.step();
  steps++;
  const events = world.events().map((e) => ({ ...e }));
  if (meter && !meter.done) meter.after(world);
  watch?.after(events, world.positions());
  crater?.after(world);
  crash?.after(events);
  if (scene.crater && world.groundChanged()) groundDirty = true;
  // The effects only read: the same hash with them on or off.
  if (layer?.enabled) {
    // Add a smoke-only crosswind to the local probe. Tower plates still
    // see the same blast and air in every comparison.
    const east = windBox.valueAsNumber, w = world;
    layer.frame(readFrameInput(w, scene.crater ? {} : undefined, (x,y,z) => {
      const [u,v,r] = w.windAt(x,y,z);
      return [u+east,v,r];
    }));
  }
  if (steps === scene.steps) endHash = `0x${world.stateHash.toString(16).padStart(16, '0')}`;
}

function showFx(): void {
  for (const m of [stage.blastPuffMesh, stage.blastChunkMesh, stage.blastRingMesh]) if (m) m.visible = fxBox.checked;
}

/** The ground: none for the probes (a grid of scaled metres behind them), flat for the towers, the sand patch for the crater. */
function setGround(s: ExplosionScene, w: World): void {
  stage.clearGround();
  for (const e of extras) stage.scene.remove(e);
  extras.length = 0;
  const w3 = Math.cbrt(s.yieldKg);
  if (s.terrain) stage.showTerrain(s.terrain);
  else if (stage.terrainMesh) stage.terrainMesh.visible = false;
  if (s.crater) {
    stage.showDeform(SAND_X0, SAND_X0, DEFORM_GRID_N, DEFORM_GRID_CELL, SAND_RGB);
    const g = w.deformGrid();
    if (g) stage.drawDeform(g.heights);
    groundDirty = false;
    // Sand round the patch, in four strips so the bowl stays open.
    const sand = new MeshStandardMaterial({ color: new Color().setRGB(...SAND_RGB), roughness: 1, metalness: 0, side: DoubleSide });
    const far = 300;
    for (const [x0, x1, z0, z1] of [
      [-far, far, PATCH, far],
      [-far, far, -far, -PATCH],
      [-far, -PATCH, -PATCH, PATCH],
      [PATCH, far, -PATCH, PATCH],
    ] as const) {
      const m = new Mesh(new PlaneGeometry(x1 - x0, z1 - z0), sand);
      m.rotation.x = -Math.PI / 2;
      m.position.set((x0 + x1) / 2, -0.005, (z0 + z1) / 2);
      extras.push(m);
    }
    stage.setFar(1000);
  } else if (s.id === 'law') {
    // Squares of one scaled metre (W^(1/3) m), standing behind the probes' line.
    const grid = new GridHelper(40 * w3, 40, 0x3a4558, 0x232a36);
    grid.rotation.x = Math.PI / 2;
    grid.position.set(15 * w3, 0, -2 * w3);
    extras.push(grid);
    stage.setFar(Math.max(400, 200 * w3));
  } else {
    stage.setFar(Math.max(1000, 3 * s.reach));
  }
  for (const e of extras) stage.scene.add(e);
}

function setView(s: ExplosionScene): void {
  const w3 = Math.cbrt(s.yieldKg);
  if (s.id === 'law') stage.setView([15 * w3, 14 * w3, 40 * w3], [14 * w3, -3 * w3, 0]);
  else if (s.crater) {
    const r = Math.min(craterRadius(s.yieldKg), PATCH);
    stage.setView([2 * r + 5, r + 4, 2.4 * r + 8], [0.3 * r, -0.3 * r, 0]);
  } else if (s.id === 'rocket') {
    // From past the 40 m/s end of the row, looking back along it.
    const last = CRASH_SPACING * (s.tanks.length - 1);
    stage.setView([last + 45, 16, 40], [last - 90, 0, 0]);
  } else if (s.id === 'plane') stage.setView([65, 20, 30], [0, 2, 58]); // the dive at the right, the slide to the left
  else if (windBox.valueAsNumber) stage.setView([0, 20, 74], [0, 18, 0]);
  else stage.setView([32, 11, 32], [-4, 7, 0]);
}

let then = 0;
let owed = 0;

function frame(now: number): void {
  requestAnimationFrame(frame);
  if (!world) return;
  const rate = slowBox.checked ? SLOW_RATE : 1;
  if (!paused) owed = Math.min(owed + (then ? (rate * (now - then)) / 1000 : 0), 5 * DT);
  then = now;
  while (owed >= DT) {
    step();
    owed -= DT;
  }
  show();
}

function show(): void {
  if (!world || !scene || !fx) return;
  const n = world.nodeCount;
  const m = world.beamCount;
  if (n !== drawn.nodes || m !== drawn.beams) {
    drawn = { nodes: n, beams: m };
    if (n > 0) {
      // The probes are lone nodes, drawn as balls; the towers and the box as their beams.
      stage.showNodes = scene.id === 'law';
      stage.makeInstances(n, m, scene.id === 'law' ? 0.3 * Math.cbrt(scene.yieldKg) : 0.15);
    } else stage.clearCraft();
  }
  const snap = world.snapshot();
  stage.drawSnapshot(snap, snap.positions);
  walls?.draw(snap.positions, snap.beams.flags);
  if (groundDirty) {
    const g = world.deformGrid();
    if (g) stage.drawDeform(g.heights);
    groundDirty = false;
  }
  if (fxBox.checked) stage.drawBlast(fx, fx.lastStep);
  stage.controls.update();
  stage.render();
  plain.textContent = report();
  status.textContent = details();
}

function towerLine(name: string, r: TowerReading, away: number): string {
  const walls = r.walls ? `${r.wallsOff} of ${r.walls} walls blown off, ` : '';
  const frame = r.frameBroken ? `${r.frameBroken} frame members broken` : 'frame whole';
  return `${name}, ${len(away)} away: ${walls}${frame}, roof moved ${len(r.sway)} sideways and dropped ${len(Math.max(0, r.drop))}.`;
}

/** The first screen: what happened, in words and metres. */
function report(): string {
  if (!scene) return '';
  const head = `${yieldLabel(scene.yieldKg)}.`;
  if (scene.id === 'law' && meter) {
    const hit = meter.readings.filter((r) => r.hitStep >= 0).length;
    const w3 = Math.cbrt(scene.yieldKg);
    if (!meter.done) return `${head} The front has reached ${hit} of ${meter.readings.length} free probes, set from ${len(w3)} to ${len(30 * w3)} away.`;
    const worst = meter.worst();
    const front = worst.frontOk ? 'and the front met each one in the sixtieth of a second the curve gives' : 'but the front met some probes a step early or late';
    return `${head} Each of the ${meter.readings.length} probes took the push the published curve gives, to within ${pct(worst.published)}, ${front}.`;
  }
  if (watch && scene.towers) {
    if (steps <= scene.blastStep) return `${head} The charge goes off 1 m up, ${secs(scene.blastStep)} in.`;
    return `${head}\n${towerLine('Near tower', watch.near, Math.abs(scene.towers.near.x))}\n${towerLine('Far tower', watch.far, Math.abs(scene.towers.far.x))}`;
  }
  if (crash) return crashReport(scene, crash);
  if (crater) {
    const r = crater.reading;
    const clipped = r.lawRadius > PATCH ? `; the ground stops at ${len(PATCH)}` : '';
    const box = Number.isNaN(r.boxBelow) ? 'A box comes down into it.' : `The box rests ${len(r.boxBelow)} below the old ground.`;
    const saved =
      r.loadedSame === null
        ? `Saved and loaded at ${secs(CRATER_SAVE_STEP)}.`
        : `Saved at ${secs(CRATER_SAVE_STEP)} and loaded: ${r.loadedSame ? 'the same' : 'different'}.${r.ranSame === null ? '' : ` Run on beside it for ${secs(CRATER_CHECK_STEPS)}: ${r.ranSame ? 'the same' : 'different'}.`}`;
    return `${head} Crater ${len(r.depth)} deep and ${len(r.radius)} in radius (the law gives ${len(r.lawDepth)} and ${len(r.lawRadius)}${clipped}). ${box} ${saved}`;
  }
  return head;
}

const COUNT_WORDS: Record<number, string> = { 2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven', 8: 'Eight' };

function crashReport(s: ExplosionScene, c: CrashWatch): string {
  const ended = steps >= s.steps;
  if (s.id === 'plane') {
    const head = `A plane flying at ${num(CRUISE_SPEED)} m/s is pushed down at ${num(s.tanks[0]!.speed)} m/s, ${len(PLANE_HEIGHT)} up, with ${num(PLANE_FUEL)} kg of jet fuel at its engine.`;
    const r = c.of(0);
    if (!r) return `${head} ${ended ? 'The tank held.' : ''}`.trim();
    const what = r.yieldKg > 0 ? `blasted with ${num(r.yieldKg)} kg of TNT` : 'burst with no blast';
    return `${head} Its tank ruptured ${secs(r.step)} in and ${what}.`;
  }
  const speeds = s.tanks.map((t) => num(t.speed));
  const head = `${COUNT_WORDS[s.tanks.length] ?? s.tanks.length} full tanks of kerosene and oxygen, ${num(TANK_FUEL / 1000)} t of fuel each, ${len(CRASH_SPACING)} apart, thrown at the ground at ${speeds.slice(0, -1).join(', ')} and ${speeds[speeds.length - 1]} m/s.`;
  const lines = s.tanks.map((t, k) => {
    const r = c.of(k);
    if (!r) return `${num(t.speed)} m/s: ${ended ? 'held' : 'whole so far'}.`;
    if (r.yieldKg <= 0) return `${num(t.speed)} m/s: burst, its fuel spilled with no blast.`;
    const share = r.yieldKg / t.fullYield;
    const fuel = share > 0.999 ? 'all its fuel' : `${Math.round(100 * share)}% of its fuel mixed`;
    return `${num(t.speed)} m/s: blast, ${num(r.yieldKg)} kg of TNT, ${fuel}.`;
  });
  return [head, ...lines].join('\n');
}

/** Behind "details": the hash, each probe's numbers, the limits. */
function details(): string {
  if (!scene || !world) return '';
  const lines = [
    endHash
      ? `Step ${scene.steps}, hash ${endHash}. Node ends on the same hash, with the effects on or off.`
      : `Step ${steps} of ${scene.steps}.`,
  ];
  if (meter) {
    const w3 = Math.cbrt(scene.yieldKg);
    lines.push(`Probes: 1 kg, 5 cm radius. Grid squares are one scaled metre, ${len(w3)}.`);
    for (const r of meter.readings) {
      if (r.hitStep < 0) {
        lines.push(`Z ${r.z}: not reached`);
        continue;
      }
      lines.push(
        `Z ${r.z}: ${len(r.r)}, front in step ${r.hitStep} (${r.frontOk ? 'right' : 'wrong'}), took ${num(r.took)} N·s, law ${num(r.law)} (${pct(r.took / r.law - 1)}), published ${num(r.published)} (${pct(r.took / r.published - 1)})${r.done ? '' : ', still pushing'}`,
      );
    }
  }
  if (crater) lines.push(`Save ${crater.reading.saveBytes} bytes.`);
  if (crash) for (const r of crash.ruptures) lines.push(`Tank ${r.tank}: ruptured in step ${r.step}, ${num(r.yieldKg)} kg of TNT.`);
  lines.push(
    'Limits: nothing shields: a wall does not shade what is behind it. A nuclear yield counts as half its energy in TNT, with no heat or radiation. Craters dig only inside the 32 m sand patch.',
  );
  return lines.join('\n');
}

async function start(): Promise<void> {
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw new Error(`could not load beam_core.wasm (${res.status})`);
  core = await Core.load(new Uint8Array(await res.arrayBuffer()));
  const plane = await fetch('./plane.craft.json');
  if (!plane.ok) throw new Error(`could not load plane.craft.json (${plane.status})`);
  planeText = await plane.text();
  const query = new URLSearchParams(location.search);
  stage = new Stage(canvas, query.get('webgl') === '1');
  await stage.init();
  stage.resize();
  addEventListener('resize', () => stage.resize());
  const wanted = query.get('scene');
  if (wanted && (EXPLOSION_SCENE_IDS as readonly string[]).includes(wanted)) sceneBox.value = wanted;
  yieldKg = DEFAULT_YIELD[sceneBox.value as ExplosionSceneId];
  const asked = Number(query.get('yield'));
  if (query.has('yield') && Number.isFinite(asked) && asked > 0 && !isCrashScene(sceneBox.value as ExplosionSceneId)) yieldKg = roundYield(asked);
  if (query.get('fx') === '0') fxBox.checked = false;
  if (query.get('slow') === '1') slowBox.checked = true;
  windBox.value = query.get('wind') ?? '0';
  windLabel();
  windBox.oninput = windLabel;
  el('reverse').onclick = () => {
    windBox.valueAsNumber *= -1;
    windLabel();
  };
  if (query.get('paused') === '1') {
    paused = true;
    pauseButton.textContent = 'Play';
  }
  setYieldBox();
  restart();
  // `?jump=1` runs the scene to its end before the first frame.
  if (query.get('jump') === '1' && scene) while (steps < (scene as ExplosionScene).steps) step();
  show();

  sceneBox.addEventListener('change', () => {
    yieldKg = DEFAULT_YIELD[sceneBox.value as ExplosionSceneId];
    setYieldBox();
    restart();
  });
  yieldBox.addEventListener('input', () => {
    yieldKg = sliderKg(Number(yieldBox.value));
    yieldText.textContent = yieldLabel(yieldKg);
  });
  yieldBox.addEventListener('change', restart);
  fxBox.addEventListener('change', () => {
    if (layer) layer.enabled = fxBox.checked;
    showFx();
  });
  el('restart').addEventListener('click', restart);
  pauseButton.addEventListener('click', () => {
    paused = !paused;
    pauseButton.textContent = paused ? 'Play' : 'Pause';
  });
  requestAnimationFrame(frame);
  // For checks in a hidden window, where no animation frames come: step a number of times and draw.
  Object.assign(window, {
    advance(n: number): string {
      for (let i = 0; i < n; i++) step();
      show();
      return plain.textContent ?? '';
    },
    /** Point the camera, for checks and recorded videos. */
    view(from: [number, number, number], to: [number, number, number]): void {
      stage.setView(from, to);
      show();
    },
  });
}

start().catch((e: unknown) => {
  plain.textContent = `The page could not start: ${e instanceof Error ? e.message : String(e)}`;
});
