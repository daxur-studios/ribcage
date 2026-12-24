/**
 * Purpose: the Solids page (plan 031, phase 31.7; the other scenes come with 31.11): the reference
 * plane with a solid fuselage and live wings in flight and into a rock, and a rigid, soft, rigid chain.
 * Value: shows what is one rigid piece (drawn as its hull) and what still bends and tears (drawn as
 * beams), with the numbers read off the core.
 * Query: `?stepped=1` hands time to `window.stepSolids(ms)`, for the recorder.
 */

import { BoxGeometry, Color, GridHelper, Mesh, MeshStandardMaterial, Quaternion, Vector3, type BufferGeometry } from 'three/webgpu';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { CommandBatch } from '../src/commands.ts';
import { BEAM_ALIVE, BEAM_BROKEN, Core } from '../src/core.ts';
import { compileCraft, type Craft } from '../src/parts/assemble.ts';
import { loadCraft, saveCraft, type CraftFile } from '../src/parts/craft-file.ts';
import { CIRCUIT, CircuitPilot, LIVE_TRIM_DEGREES, planeState, preparePlaneFlight, SOLID_TRIM_DEGREES, START_HEIGHT, trimFromDegrees, type PlaneFlight } from '../src/plane-flight.ts';
import { World } from '../src/world.ts';
import { Stage } from './stage3d.ts';

type SceneName = 'fly' | 'rock' | 'chain';
type Vec = readonly [number, number, number];

const DT = 1 / 60;
const NO_BODY = 0xffff_ffff;
const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const play = el<HTMLButtonElement>('play');
const stage = new Stage(el<HTMLCanvasElement>('view'), new URLSearchParams(location.search).get('webgl') === '1');
const stepped = new URLSearchParams(location.search).get('stepped') === '1';

/** One run of a scene: the world, what to draw besides beams, and how to look at it. */
interface Run {
  world: World;
  craft: Craft;
  seconds: number;
  /** Playback speed. */
  speed: number;
  /** Where the camera stands from what it looks at, and that point (world frame). */
  eye: Vec;
  look: () => Vec;
  before?: () => void;
  readouts: () => [string, string][];
  hulls: { mesh: Mesh; node: number }[];
  props: Mesh[];
}

const HULL = new MeshStandardMaterial({ color: 0xe9eef2, roughness: 0.45, metalness: 0.15 });
const ROCK = new MeshStandardMaterial({ color: 0x8a7f74, roughness: 0.95, flatShading: true });
const v = (p: ArrayLike<number>, i: number): Vector3 => new Vector3(p[3 * i], p[3 * i + 1], p[3 * i + 2]);

/** The body a node rides, as a place to measure from. */
function frameOf(world: World, node: number): { at: Vector3; turn: Quaternion } {
  const b = world.bodies();
  const k = b.nodeBody[node]!;
  if (k === NO_BODY || k === undefined) return { at: v(world.positions(), node), turn: new Quaternion() };
  return { at: v(b.centre, k), turn: new Quaternion(b.rot[4 * k + 1], b.rot[4 * k + 2], b.rot[4 * k + 3], b.rot[4 * k]) };
}

function hullsOf(world: World, craft: Craft): Run['hulls'] {
  return (craft.skins ?? []).map(({ nodes }) => {
    const { at, turn } = frameOf(world, nodes[0]!);
    const back = turn.clone().invert();
    const geometry: BufferGeometry = new ConvexGeometry(nodes.map((n) => v(world.positions(), n).sub(at).applyQuaternion(back)));
    const mesh = new Mesh(geometry, HULL);
    stage.scene.add(mesh);
    return { mesh, node: nodes[0]! };
  });
}

/** How far a node has moved as seen from the piece `base` rides, against where it was in the design: metres. */
function drift(world: World, base: number, node: number): () => number {
  const local = (): Vector3 => {
    const { at, turn } = frameOf(world, base);
    return v(world.positions(), node).sub(at).applyQuaternion(turn.invert());
  };
  const start = local();
  return () => local().distanceTo(start);
}

const broken = (world: World): number => world.snapshot().beams.flags.filter((f) => f & BEAM_BROKEN || !(f & BEAM_ALIVE)).length;

const files = new Map<string, string>();

function plane(solid: boolean, crash: boolean): { flight: PlaneFlight; world: World } {
  const flight = preparePlaneFlight(files.get(solid ? 'solid' : 'lattice')!, { trim: trimFromDegrees(solid ? SOLID_TRIM_DEGREES : LIVE_TRIM_DEGREES), collide: crash, selfCollide: crash });
  const world = new World(core);
  world.apply(flight.setup);
  return { flight, world };
}

function fly(solid: boolean): Run {
  const { flight, world } = plane(solid, false);
  const pilot = new CircuitPilot(flight, CIRCUIT, START_HEIGHT, solid ? 0.5 : 1);
  const { nose, tail, left } = flight.marks;
  const [tip, end] = [drift(world, nose, left), drift(world, nose, tail)];
  let step = 0;
  return {
    world, craft: flight.craft, seconds: 60, speed: 1, eye: [9, 5, 13], hulls: hullsOf(world, flight.craft), props: [],
    look: () => planeState(world, flight).centre as Vec,
    before: () => {
      const b = new CommandBatch();
      pilot.commands(b, world, ++step);
      if (b.count > 0) world.apply(b);
    },
    readouts: () => {
      const s = planeState(world, flight);
      return [['Speed', `${s.speed.toFixed(0)} m/s`], ['Bank', `${s.roll.toFixed(0)}°`], ['Wing tip moves', solid ? `${(1000 * tip()).toFixed(0)} mm` : 'whole plane bends'], ['Fuselage bends', solid ? `${(1000 * end()).toFixed(3)} mm` : 'yes']];
    },
  };
}

function rock(solid: boolean): Run {
  const { flight, world } = plane(solid, true);
  const { craft, marks } = flight;
  const n = craft.nodes[marks.nose]!;
  const R = 2;
  const at: Vec = [n.x + 2, n.y, n.z + 14 + R];
  const points = [[1, 0.2, 0], [-1, 0.1, 0.1], [0, 1, 0], [0.1, -1, 0], [0, 0, 1], [0.2, 0, -1], [-0.7, 0.4, -0.7], [0.8, -0.3, -0.6], [-0.6, -0.5, -0.7]].map(([x, y, z]): Vec => [x! * R, y! * R, z! * R]);
  const b = new CommandBatch();
  b.addSolid([{ kind: 'hull', at, points }], { fixed: true });
  world.apply(b);
  const stone = new Mesh(new ConvexGeometry(points.map((p) => new Vector3(...p))), ROCK);
  stone.userData['at'] = at;
  stage.scene.add(stone);
  const whole = broken(world);
  const length = (): number => v(world.positions(), marks.nose).distanceTo(v(world.positions(), marks.tail));
  const long = length();
  const wing = (id: string): number[] => craft.tree.find((t) => t.id === id)!.nodeOf.filter((i) => !(craft.segments[craft.nodes[i]!.segment]!.neverLive ?? false));
  return {
    world, craft, seconds: 1, speed: 0.1, eye: [-15, 9, 17], hulls: hullsOf(world, craft), props: [stone],
    look: () => {
      const c = planeState(world, flight).centre;
      return [at[0] + (c[0]! - at[0]) * 0.75, at[1] + (c[1]! - at[1]) * 0.75, at[2] + (c[2]! - at[2]) * 0.75];
    },
    readouts: () => {
      const { nodeVessel } = world.vessels();
      const off = [['right', 'wingR'], ['left', 'wingL']].filter(([, id]) => wing(id!).some((i) => nodeVessel[i] !== nodeVessel[marks.nose])).map(([side]) => side);
      return [['Time', `${(Number(world.stepCount) * DT).toFixed(2)} s`], ['Wings torn', off.length ? off.join(', ') : 'none'], ['Beams broken', `${broken(world) - whole}`], ['Fuselage bends', nodeVessel[marks.nose] !== nodeVessel[marks.tail] ? 'torn apart' : `${(1000 * Math.abs(length() - long)).toFixed(solid ? 3 : 0)} mm`]];
    },
  };
}

function chain(): Run {
  const link = (id: string, solid: boolean) => ({ id, type: 'truss', ...(solid ? { solid: true } : {}), params: { section: 'square', length: 2, width: 0.5, bays: 2, material: 'aluminium', memberArea: 0.0004, mass: 60 } });
  const { craft } = loadCraft(saveCraft({
    root: 'top', place: { x: 0, y: 0, z: 0, yaw: 0 }, parts: [link('top', true), link('mid', false), link('low', true)],
    joins: [{ child: 'mid', childPort: 'top', parent: 'top', parentPort: 'bottom', clock: 0 }, { child: 'low', childPort: 'top', parent: 'mid', parentPort: 'bottom', clock: 0 }],
  } as unknown as CraftFile));
  const world = new World(core);
  const batch = new CommandBatch();
  // Structural damping brakes a piece tied to a fixed point as a whole, so a swing needs it off.
  compileCraft(batch, craft, { structDamp: 0 });
  const hook = craft.nodes.length;
  const y = 3;
  batch.addNode(0, y, 0, 0, 0.05);
  for (const [i, n] of craft.nodes.entries()) {
    if (Math.abs(n.y - 2) < 1e-6) batch.addBeam(i, hook, { rest: Math.hypot(n.x, y - n.y, n.z), compliance: 1e-7, damping: 200, yieldStrain: 1, breakStrain: 2 });
    batch.addForce(i, n.mass * 1.5 * 60, 0, 0);
  }
  world.apply(batch);
  const beam = new Mesh(new BoxGeometry(3, 0.2, 0.5), ROCK);
  beam.userData['at'] = [0, y + 0.1, 0];
  stage.scene.add(beam);
  const low = craft.nodes.findIndex((n) => Math.abs(n.y + 4) < 1e-6);
  const x0 = craft.nodes[low]!.x;
  const live = craft.nodes.filter((_, i) => world.bodies().nodeBody[i] === NO_BODY).length;
  return {
    world, craft, seconds: 60, speed: 1, eye: [2.5, 1.5, 11], hulls: hullsOf(world, craft), props: [beam], look: () => [0, -0.6, 0],
    readouts: () => [['Swing', `${(world.positions()[3 * low]! - x0).toFixed(2)} m`], ['Rigid parts', '2'], ['Live corners', `${live}`], ['Broken', `${broken(world)}`]],
  };
}

let core: Core;
let run: Run;
let name: SceneName = 'fly';
let playing = false;
let owed = 0;
/** A grid 30 m under the plane, for a sense of speed. */
const grid = new GridHelper(800, 80, 0x3c5a6e, 0x24394a);
stage.scene.add(grid);
stage.scene.background = new Color(0x101b28);
stage.camera.far = 900;
stage.stressColours = true;

function draw(): void {
  const look = run.look();
  const p = run.world.positions();
  const near = new Float32Array(p.length);
  for (let i = 0; i < p.length; i++) near[i] = p[i]! - look[i % 3]!;
  // A solid part is drawn as its hull only; every live beam is amber, violet once it has yielded.
  const s = run.world.snapshot();
  const { flags, ends } = s.beams;
  // By the skin's own segment: a hull's corners may be shared with the live part it is welded to.
  const skinned = new Set((run.craft.skins ?? []).map(({ segment }) => segment));
  const solid = (n: number): boolean => skinned.has(run.craft.nodes[n]?.segment ?? -1);
  const shown = flags.map((f, i) => (solid(ends[2 * i]!) && solid(ends[2 * i + 1]!) ? 0 : f));
  const amber = new Uint8Array(3 * flags.length).map((_, i) => [255, 176, 66][i % 3]!);
  stage.drawSnapshot({ ...s, beams: { ...s.beams, flags: shown } }, near, amber);
  for (const h of run.hulls) {
    const { at, turn } = frameOf(run.world, h.node);
    h.mesh.position.set(at.x - look[0], at.y - look[1], at.z - look[2]);
    h.mesh.quaternion.copy(turn);
  }
  for (const m of run.props) {
    const at = m.userData['at'] as Vec;
    m.position.set(at[0] - look[0], at[1] - look[1], at[2] - look[2]);
  }
  grid.visible = name !== 'chain';
  grid.position.set(-(look[0] % 10), START_HEIGHT - 30 - look[1], -(look[2] % 10));
  el('numbers').replaceChildren(...run.readouts().map(([k, value]) => {
    const box = document.createElement('div');
    const [dt, dd] = [document.createElement('dt'), document.createElement('dd')];
    dt.textContent = k;
    dd.textContent = value;
    box.append(dt, dd);
    return box;
  }));
  stage.controls.update();
  stage.render();
}

const TEXT: Record<SceneName, [string, string]> = {
  fly: ['Solid body, live wings', 'White: one rigid piece. Amber: live beams, which still bend.'],
  rock: ['Into a rock at 70 m/s', 'Shown ten times slower. White is solid, amber is live.'],
  chain: ['Rigid, soft, rigid', 'The amber link is soft. The white links cannot bend.'],
};

function open(next: SceneName): void {
  if (run) {
    run.world.free();
    for (const m of [...run.hulls.map((h) => h.mesh), ...run.props]) {
      stage.scene.remove(m);
      m.geometry.dispose();
    }
  }
  name = next;
  const solid = !el<HTMLInputElement>('lattice').checked;
  run = name === 'fly' ? fly(solid) : name === 'rock' ? rock(solid) : chain();
  const s = run.world.snapshot();
  stage.makeInstances(s.nodeFlags.length, s.beams.flags.length, 0.06);
  stage.setView(run.eye, [0, 0, 0]);
  for (const id of ['fly', 'rock', 'chain']) el(id).setAttribute('aria-pressed', String(id === name));
  el('kind').hidden = name === 'chain';
  el('title').textContent = TEXT[name][0];
  el('detail').textContent = solid || name === 'chain' ? TEXT[name][1] : 'The same plane made only of beams, for comparison.';
  playing = false;
  owed = 0;
  play.textContent = 'Play';
  draw();
}

function advance(ms: number): void {
  if (playing) {
    owed += (ms / 1000) * run.speed;
    while (owed >= DT && Number(run.world.stepCount) * DT < run.seconds) {
      run.before?.();
      run.world.step();
      owed -= DT;
    }
    if (Number(run.world.stepCount) * DT >= run.seconds) {
      playing = false;
      play.textContent = 'Replay';
    }
  }
  draw();
}

async function start(): Promise<void> {
  const text = async (path: string): Promise<string> => (await fetch(path)).text();
  const [bytes, solid, lattice] = await Promise.all([fetch('./beam_core.wasm').then((r) => r.arrayBuffer()), text('./plane-solid.craft.json'), text('./plane.craft.json')]);
  files.set('solid', solid).set('lattice', lattice);
  core = await Core.load(new Uint8Array(bytes));
  await stage.init();
  stage.resize();
  addEventListener('resize', () => stage.resize());
  for (const id of ['fly', 'rock', 'chain'] as const) el(id).addEventListener('click', () => open(id));
  el('lattice').addEventListener('change', () => open(name));
  play.addEventListener('click', () => {
    if (play.textContent === 'Replay') open(name);
    playing = !playing;
    play.textContent = playing ? 'Pause' : 'Play';
  });
  open('fly');
  play.disabled = false;
  document.documentElement.dataset['ready'] = '1';
  if (stepped) {
    (window as unknown as { stepSolids: (ms: number) => void }).stepSolids = advance;
    return;
  }
  let last = performance.now();
  stage.renderer.setAnimationLoop((now: number) => {
    advance(Math.min(100, now - last));
    last = now;
  });
}

void start().catch((e: unknown) => {
  el('detail').textContent = `This page could not start: ${e instanceof Error ? e.message : String(e)}`;
});
