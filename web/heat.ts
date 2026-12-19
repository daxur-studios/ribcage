/**
 * Purpose: plan 035. The Heat page: the scenes of `src/heat-scenes.ts` drawn as they run, each beam
 * coloured by its hotter end, with the fire or the air's temperature on a slider.
 * Value: a person sees an ordinary craft weaken, sag and break from heat in the live solver, beside
 * the same craft cold.
 */

import { CommandBatch } from '../src/commands.ts';
import { BEAM_YIELDED, Core } from '../src/core.ts';
import { buildHeatScene, CELSIUS, HEAT_RANGE, HEAT_SCENE_IDS, heatRgb, HeatWatch, setLevel, type HeatScene, type HeatSceneId } from '../src/heat-scenes.ts';
import { World } from '../src/world.ts';
import { Stage } from './stage3d.ts';

const DT = 1 / 60;
const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const canvas = el<HTMLCanvasElement>('canvas');
const sceneBox = el<HTMLSelectElement>('scene');
const craftBox = el<HTMLSelectElement>('craft');
const levelBox = el<HTMLInputElement>('level');
const outButton = el<HTMLButtonElement>('out');
const pauseButton = el<HTMLButtonElement>('pause');
const plain = el('plain');
const status = el('status');

let core: Core;
let stage: Stage;
let world: World | null = null;
let scene: HeatScene | null = null;
let watch: HeatWatch | null = null;
let rgb = new Uint8Array(0);
let steps = 0;
let paused = false;
let cost = 0;
const texts = new Map<string, string>();

const whole = (x: number): string => Math.round(x).toLocaleString('en');
const level = (): number => Number(levelBox.value);

function showLevel(): void {
  const id = sceneBox.value as HeatSceneId;
  el('levelName').textContent = { fire: 'Fire', planet: 'Air', tank: 'Leak' }[id];
  el('levelText').textContent = { fire: `${(level() / 1000).toFixed(1)} MW`, planet: `${whole(level())} °C`, tank: `${level().toFixed(1)} kg/s` }[id];
  outButton.textContent = id === 'planet' ? 'Cool the air' : 'Put it out';
}

function resetLevel(): void {
  const r = HEAT_RANGE[sceneBox.value as HeatSceneId];
  levelBox.min = String(r.min);
  levelBox.max = String(r.max);
  levelBox.step = String(r.step);
  levelBox.value = String(r.start);
  showLevel();
}

function sendLevel(): void {
  showLevel();
  if (!world || !scene) return;
  const b = new CommandBatch();
  setLevel(scene, b, level());
  world.apply(b);
}

function restart(): void {
  world?.free();
  world = new World(core);
  scene = buildHeatScene(sceneBox.value as HeatSceneId, texts.get(craftBox.value)!, level());
  world.apply(scene.setup);
  watch = new HeatWatch(scene);
  steps = 0;
  stage.showTerrain(scene.terrain);
  stage.makeInstances(world.nodeCount, world.beamCount, 0.1);
  rgb = new Uint8Array(3 * world.beamCount);
  const h = scene.crafts[0]!.height;
  const mid = scene.crafts.length > 1 ? (world.positions()[3 * scene.crafts[1]!.firstNode]! / 2) : 0;
  stage.setView([mid + 0.4 * h, 0.5 * h + 1, 1.15 * h + 5], [mid, 0.45 * h, 0]);
}

function step(): void {
  if (!world || !watch) return;
  const t = performance.now();
  world.step();
  cost += 0.02 * (performance.now() - t - cost);
  steps++;
  watch.after(world, steps);
}

function show(): void {
  if (!world || !watch) return;
  const snap = world.snapshot();
  const t = world.temperatures();
  const { ends, flags } = snap.beams;
  for (let k = 0; k < flags.length; k++) {
    // Heat owns the colour here, so a bent beam is not marked as yielded.
    flags[k] = flags[k]! & ~BEAM_YIELDED;
    rgb.set(heatRgb(Math.max(t[ends[2 * k]!]!, t[ends[2 * k + 1]!]!)), 3 * k);
  }
  stage.drawSnapshot(snap, snap.positions, rgb, world.beamStrains());
  const flames: [number, number, number][] = [];
  for (const { tank } of scene?.crafts ?? []) {
    const f = tank && world.tankFire(tank.index);
    if (f?.state !== 'burning') continue;
    flames.push([snap.positions[3 * f.node]!, snap.positions[3 * f.node + 1]!, snap.positions[3 * f.node + 2]!]);
  }
  stage.drawFlames(flames, 1.1, steps * DT);
  stage.controls.update();
  stage.render();
  plain.textContent = report();
  status.textContent = [
    `${world.hotCount} of ${world.nodeCount} nodes moving heat, ${world.beamCount} beams, ${cost.toFixed(2)} ms a step.`,
    `Step ${steps}, hash 0x${world.stateHash.toString(16).padStart(16, '0')}.`,
    'Limits: a fire does not spread from one tank to the next. Joints between parts are not affected by heat yet. Material and fuel tables are draft numbers.',
  ].join('\n');
}

function report(): string {
  if (!world || !watch) return '';
  const lines = watch.read(world).map((r) => {
    const broke = r.broken === 0 ? 'nothing broken' : `${r.broken} beams broken, the first after ${r.firstBreak.toFixed(1)} s`;
    const melted = r.melted ? `, ${r.melted} melted` : '';
    const drop = r.drop > 0.05 ? `, top down ${r.drop.toFixed(1)} m` : '';
    const left = r.tank ? ` ${r.tank.burst >= 0 ? `Tank burst after ${r.tank.burst.toFixed(1)} s` : r.tank.out >= 0 ? `Fire out after ${r.tank.out.toFixed(1)} s, ${whole(r.tank.fuel)} kg left` : `${whole(r.tank.fuel)} kg in the tank`}.` : '';
    return `${r.name}: hottest ${whole(r.hottest)} °C, weakest beam at ${Math.round(100 * r.weakest)}% strength, ${broke}${melted}${drop}.${left}`;
  });
  return [`${(steps * DT).toFixed(1)} s.`, ...lines].join('\n');
}

let then = 0;
let owed = 0;
function frame(now: number): void {
  requestAnimationFrame(frame);
  if (!paused) owed = Math.min(owed + (then ? (now - then) / 1000 : 0), 5 * DT);
  then = now;
  while (owed >= DT) {
    step();
    owed -= DT;
  }
  show();
}

async function start(): Promise<void> {
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw new Error(`could not load beam_core.wasm (${res.status})`);
  core = await Core.load(new Uint8Array(await res.arrayBuffer()));
  for (const { value } of craftBox.options) {
    const file = await fetch(`./${value}.craft.json`);
    if (!file.ok) throw new Error(`could not load ${value}.craft.json (${file.status})`);
    texts.set(value, await file.text());
  }
  const query = new URLSearchParams(location.search);
  stage = new Stage(canvas, query.get('webgl') === '1');
  await stage.init();
  stage.resize();
  addEventListener('resize', () => stage.resize());
  const wanted = query.get('scene');
  if (wanted && (HEAT_SCENE_IDS as readonly string[]).includes(wanted)) sceneBox.value = wanted;
  const craft = query.get('craft');
  if (craft && texts.has(craft)) craftBox.value = craft;
  resetLevel();
  if (query.has('level')) levelBox.value = query.get('level')!;
  showLevel();

  el('scale').style.background = `linear-gradient(90deg, ${Array.from({ length: 13 }, (_, i) => `rgb(${heatRgb(15 + ((1200 - 15) * i) / 12 + CELSIUS).map(Math.round).join(' ')})`).join(', ')})`;
  restart();
  // `?steps=N` runs that many steps before the first frame, for checks.
  for (let i = Number(query.get('steps') ?? 0); i > 0; i--) step();
  paused = query.get('paused') === '1';
  pauseButton.textContent = paused ? 'Play' : 'Pause';
  show();

  sceneBox.addEventListener('change', () => {
    // The hopper's legs are what Venus heat breaks; the rocket stands there.
    craftBox.value = sceneBox.value === 'planet' ? 'hopper' : 'tall-rocket';
    resetLevel();
    restart();
  });
  craftBox.addEventListener('change', restart);
  levelBox.addEventListener('input', sendLevel);
  outButton.addEventListener('click', () => { levelBox.value = levelBox.min; sendLevel(); });
  el('restart').addEventListener('click', restart);
  pauseButton.addEventListener('click', () => {
    paused = !paused;
    pauseButton.textContent = paused ? 'Play' : 'Pause';
  });
  requestAnimationFrame(frame);
  Object.assign(window, {
    /** Steps and draws without animation frames, for checks in a hidden window. */
    advance(n: number): string {
      for (let i = 0; i < n; i++) step();
      show();
      return plain.textContent ?? '';
    },
    /** Starts a scene, runs `skip` seconds of it unseen, then plays on (for the recorder). */
    play(b: { scene: HeatSceneId; craft: string; level?: number; skip: number; cool?: boolean }): void {
      sceneBox.value = b.scene;
      craftBox.value = b.craft;
      resetLevel();
      if (b.level !== undefined) levelBox.value = String(b.level);
      showLevel();
      restart();
      for (let i = 0; i < b.skip * 60; i++) step();
      if (b.cool) outButton.click();
      owed = then = 0;
    },
    view(from: [number, number, number], to: [number, number, number]): void {
      stage.setView(from, to);
      show();
    },
  });
}

start().catch((e: unknown) => {
  plain.textContent = `The page could not start: ${e instanceof Error ? e.message : String(e)}`;
});
