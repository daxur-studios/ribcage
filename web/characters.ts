/**
 * Purpose: plan 028, phase 28.10. The human, the robot and the cat live in the core: a playground to
 * steer, push, knock down and weaken them, and the scripted scenes of `src/character-scenes.ts`
 * (shove, drop, crash, rover, crowd, blast), which end on the same hash as under Node.
 * Value: the gait tests check distance and direction, not how a walk looks; this page is where a
 * person judges it. Everything drawn is placed from the simulated nodes: no pose is invented here.
 */

import { CommandBatch } from '../src/commands.ts';
import { characterScene, CHARACTER_SCENE_IDS, KIND_WEIGHT, shoveTorso, type CharacterScene, type CharacterSceneId } from '../src/character-scenes.ts';
import { addCat, type Cat } from '../src/parts/cat.ts';
import { Core, EVENT_CHARACTER_FELL, EVENT_CHARACTER_STOOD, EVENT_CHARACTER_STUCK, EVENT_EJECTED, EVENT_FOOTSTEP, EVENT_JOINT_BROKEN, EVENT_JOINT_HURT, type CoreEvent } from '../src/core.ts';
import { EventStream } from '../src/events.ts';
import { catEyes, GooglyEyes, walkerEyes, type Eye } from '../src/googly.ts';
import { addHuman } from '../src/parts/human.ts';
import { addRobot } from '../src/parts/robot.ts';
import type { Walker } from '../src/parts/walker.ts';
import { compileTerrain, flatTerrain, heightAt, type Terrain } from '../src/terrain.ts';
import { World } from '../src/world.ts';
import { BoxGeometry, BufferAttribute, BufferGeometry, CircleGeometry, CylinderGeometry, DoubleSide, Mesh, MeshStandardMaterial, SphereGeometry, MeshBasicNodeMaterial, Vector3 } from 'three/webgpu';
import { Stage } from './stage3d.ts';

const DT = 1 / 60;
const ROBOT_COLOUR = 0xe08a3c;
const SETTLE_STEPS = 60;
/** The human's shoulder lets go past this pin force, newtons, and a pull on the hand uses more; both scale with weight. */
const SHOULDER_BREAK = 4000;
const ARM_PULL = 6000;

const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const canvas = el<HTMLCanvasElement>('canvas');
const sceneBox = el<HTMLSelectElement>('scene');
const speedBox = el<HTMLInputElement>('speed');
const speedText = el('speedText');
const whoBox = el<HTMLSelectElement>('who');
const followBox = el<HTMLSelectElement>('follow');
const nodesBox = el<HTMLInputElement>('nodes');
const eyesBox = el<HTMLInputElement>('eyes');
const pauseButton = el<HTMLButtonElement>('pause');
const plain = el('plain');
const status = el('status');
const assistBox = el<HTMLInputElement>('assist');
const assistText = el('assistText');

/** Height noise in [0, 1) from a grid cell, the same on every load. */
function noise(i: number, j: number): number {
  const a = (Math.imul(i, 374761393) ^ Math.imul(j, 668265263)) >>> 0;
  const b = Math.imul(a ^ (a >>> 13), 1274126177) >>> 0;
  return (((b ^ (b >>> 16)) >>> 0) % 1000) / 1000;
}

/** Flat at the start, then lumps up to 18 cm every half metre, or rocks up to 20 cm high. */
function broken(rocks: boolean): Terrain {
  const cell = rocks ? 0.25 : 0.5;
  const t = flatTerrain(20 / cell + 1, 64 / cell + 1, -10, -4, cell);
  for (let j = 0; j < t.nz; j++) {
    if (-4 + j * cell <= 1) continue;
    for (let i = 0; i < t.nx; i++) {
      let h = 0.18 * noise(i, j);
      if (rocks) h = noise(i, j) > 0.94 ? 0.2 * (0.5 + 0.5 * noise(j, i)) : 0;
      t.heights[i + j * t.nx] = h;
    }
  }
  return t;
}

/** The ramps start after a 3 m run-up. The traverse starts on the incline. */
function ground(kind: string): Terrain {
  if (kind === 'rough' || kind === 'rocks') return broken(kind === 'rocks');
  if (!['slope', 'downhill', 'traverse'].includes(kind)) return flatTerrain(101, 101, -50, -50, 1);
  const t = flatTerrain(41, 61, -20, -10, 1);
  const rise = 0.2679491924311227; // tan(15°)
  for (let j = 0; j < t.nz; j++) {
    const run = Math.max(0, Math.min(14, t.z0 + j - 3));
    for (let i = 0; i < t.nx; i++) {
      const distance = kind === 'traverse' ? t.x0 + i : kind === 'downhill' ? -run : run;
      t.heights[i + j * t.nx] = distance * rise;
    }
  }
  return t;
}

interface Figure {
  name: string;
  walker: Walker | Cat;
  heading: number;
  /** Mass over the human torso's: forces scale with it. */
  weight: number;
  /** Steps of push left, and whether it is the knock-down couple. */
  push: number;
  knock: boolean;
  footsteps: number;
  falls: number;
  stands: number;
  stuck: number;
  down: boolean;
  /** Joints hurt so far, and whether it was thrown out of its seat. */
  hurt: number;
  ejected: boolean;
  /** Arms torn off, and the arm being pulled now with the steps left. */
  lost: boolean[];
  yank: { arm: number; left: number };
  parts: Parts;
  eyes: GooglyEyes;
}

interface Parts {
  torso: Mesh;
  limbs: Mesh[];
  joints: Mesh[];
  feet: Mesh[];
  /** A walker's head; the cat has none. */
  head: Mesh | null;
  dots: Mesh[];
  dotMaterial: MeshStandardMaterial;
  /** A white disc and a pupil for each googly eye. */
  eyes: { white: Mesh; pupil: Mesh }[];
}

const unitCylinder = new CylinderGeometry(1, 1, 1, 12);
const unitSphere = new SphereGeometry(1, 12, 8);
const unitDisc = new CircleGeometry(1, 24);
const eyeWhite = new MeshBasicNodeMaterial({ color: 0xffffff });
const eyeBlack = new MeshBasicNodeMaterial({ color: 0x101216 });
/** The torso's six faces over its eight corners (bit 0 x, bit 1 y, bit 2 z). */
const FACES = [
  [0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5],
];

let stage: Stage;
let core: Core;
let world: World | null = null;
let stream: EventStream | null = null;
let figures: Figure[] = [];
let steps = 0;
/** Steps of the cat's toss left. */
let toss = 0;
let paused = false;
/** The scripted scene now playing, or `null` in the playground. */
let scripted: CharacterScene | null = null;
/** The last step's events, which a scene's script reads. */
let events: CoreEvent[] = [];
/** Set once a control changes a scripted scene, whose hash then differs from Node's. */
let touched = false;
let endHash = '';
/** The rover's beams and the thrown blocks, in a scene that has them. */
let rods: Mesh[] = [];
let boxes: Mesh[] = [];

function material(color: number): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.1, side: DoubleSide });
}

function mesh(geometry: BufferGeometry, m: MeshStandardMaterial): Mesh {
  const out = new Mesh(geometry, m);
  out.frustumCulled = false;
  stage.scene.add(out);
  return out;
}

function disc(m: MeshBasicNodeMaterial): Mesh {
  const out = new Mesh(unitDisc, m);
  out.frustumCulled = false;
  stage.scene.add(out);
  return out;
}

function makeParts(colour: number, walker: Walker | Cat): Parts {
  const skin = material(colour);
  const dark = material(0x39414f);
  const front = material(0xf2f4f8);
  const torsoGeometry = new BufferGeometry();
  torsoGeometry.setAttribute('position', new BufferAttribute(new Float32Array(FACES.length * 4 * 3), 3));
  const index: number[] = [];
  for (let f = 0; f < FACES.length; f++) index.push(4 * f, 4 * f + 1, 4 * f + 2, 4 * f, 4 * f + 2, 4 * f + 3);
  torsoGeometry.setIndex(index);
  // Face 1 is the front (+z): white, so the way it faces shows.
  torsoGeometry.addGroup(0, 6, 0);
  torsoGeometry.addGroup(6, 6, 1);
  torsoGeometry.addGroup(12, 24, 0);
  const torso = new Mesh(torsoGeometry, [skin, front]);
  torso.frustumCulled = false;
  stage.scene.add(torso);
  const dotMaterial = material(0xffd54a);
  dotMaterial.depthTest = false;
  return {
    torso,
    limbs: Array.from({ length: 8 }, (_, i) => mesh(unitCylinder, i % 2 ? dark : skin)),
    // A walker's: six leg joints, four arm joints and two hands.
    joints: Array.from({ length: 'ankles' in walker ? 12 : 8 }, () => mesh(unitSphere, dark)),
    head: 'ankles' in walker ? mesh(colour === ROBOT_COLOUR ? new BoxGeometry(1.7, 1.7, 1.7) : new SphereGeometry(1, 16, 12), skin) : null,
    feet: 'ankles' in walker ? [0, 1].map(() => mesh(new BoxGeometry(1, 1, 1), skin)) : [0, 1, 2, 3].map(() => mesh(unitSphere, front)),
    // Made when first asked for: a crowd has thousands of nodes.
    dots: [],
    dotMaterial,
    eyes: [0, 1].map(() => ({ white: disc(eyeWhite), pupil: disc(eyeBlack) })),
  };
}

let grid: Mesh | null = null;

/** The ground cells as lines, one metre apart, so that walking shows against them. */
function drawGrid(): void {
  if (grid) stage.scene.remove(grid);
  const ground = stage.terrainMesh;
  if (!ground) return;
  grid = new Mesh(ground.geometry, new MeshBasicNodeMaterial({ color: 0x4d5a52, wireframe: true }));
  grid.position.copy(ground.position);
  grid.position.y += 0.005;
  stage.scene.add(grid);
}

function removeParts(p: Parts): void {
  for (const m of [p.torso, ...p.limbs, ...p.joints, ...p.feet, ...p.dots, ...p.eyes.flatMap((e) => [e.white, e.pupil])]) stage.scene.remove(m);
  p.torso.geometry.dispose();
  if (p.head) {
    stage.scene.remove(p.head);
    p.head.geometry.dispose();
  }
  // The cat's paws share one sphere; only the walkers' feet own their boxes.
  for (const f of p.feet) if (f.geometry !== unitSphere) f.geometry.dispose();
}

const A = new Vector3();
const B = new Vector3();
const UP = new Vector3(0, 1, 0);

function mean(p: Float64Array, nodes: readonly number[], out: Vector3): Vector3 {
  out.set(0, 0, 0);
  for (const n of nodes) {
    out.x += p[3 * n]!;
    out.y += p[3 * n + 1]!;
    out.z += p[3 * n + 2]!;
  }
  return out.divideScalar(nodes.length);
}

function limb(m: Mesh, a: Vector3, b: Vector3, radius: number): void {
  const d = b.clone().sub(a);
  const length = d.length();
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(UP, d.divideScalar(length || 1));
  m.scale.set(radius, length, radius);
}

function draw(f: Figure, p: Float64Array): void {
  const { walker, parts } = f;
  const first = walker.torso[0]!;
  const corners = parts.torso.geometry.getAttribute('position') as BufferAttribute;
  for (let face = 0; face < FACES.length; face++) {
    for (let k = 0; k < 4; k++) {
      const n = walker.torso[FACES[face]![k]!]!;
      corners.setXYZ(4 * face + k, p[3 * n]!, p[3 * n + 1]!, p[3 * n + 2]!);
    }
  }
  corners.needsUpdate = true;
  parts.torso.geometry.computeVertexNormals();
  if ('ankles' in walker) drawBiped(f, walker, p);
  else drawCat(walker, parts, p);
  f.eyes.eyes.forEach((eye, i) => drawEye(eye, parts.eyes[i]!));
  const show = nodesBox.checked;
  while (show && parts.dots.length < walker.nodeCount) {
    const d = mesh(unitSphere, parts.dotMaterial);
    d.scale.setScalar(0.02);
    d.renderOrder = 1;
    parts.dots.push(d);
  }
  for (let i = 0; i < parts.dots.length; i++) {
    const d = parts.dots[i]!;
    d.visible = show;
    const n = first + i;
    d.position.set(p[3 * n]!, p[3 * n + 1]!, p[3 * n + 2]!);
  }
}

/** The disc faces out of the head; the pupil sits a little in front of it. Placed once a step has run. */
function drawEye(eye: Eye, m: { white: Mesh; pupil: Mesh }): void {
  m.white.visible = m.pupil.visible = eyesBox.checked && eye.past.length > 0;
  const right = A.set(...eye.right);
  const up = B.set(...eye.up);
  const forward = new Vector3(...eye.forward);
  m.white.matrix.makeBasis(right, up, forward);
  m.white.quaternion.setFromRotationMatrix(m.white.matrix);
  m.pupil.quaternion.copy(m.white.quaternion);
  m.white.position.set(...eye.centre);
  m.pupil.position.set(...eye.centre).addScaledVector(right, eye.x).addScaledVector(up, eye.y).addScaledVector(forward, 0.002);
  m.white.scale.setScalar(eye.mount.radius);
  m.pupil.scale.setScalar(eye.mount.pupil);
}

/** Four legs from hip to knee to paw; a paw is the middle of its two nodes. */
function drawCat(cat: Cat, parts: Parts, p: Float64Array): void {
  for (let leg = 0; leg < 4; leg++) {
    const { hip: h, knee: k } = cat.hinges[leg]!;
    const hip = mean(p, [h, h + 1], new Vector3());
    const knee = mean(p, [k, k + 1], new Vector3());
    const pads = cat.feet.slice(2 * leg, 2 * leg + 2);
    const paw = mean(p, pads, new Vector3());
    limb(parts.limbs[2 * leg]!, hip, knee, 0.028);
    limb(parts.limbs[2 * leg + 1]!, knee, paw, 0.02);
    for (const [i, at] of [hip, knee].entries()) {
      const j = parts.joints[2 * leg + i]!;
      j.position.copy(at);
      j.scale.setScalar(0.028);
    }
    const foot = parts.feet[leg]!;
    foot.position.copy(paw);
    // The two pad centres follow the shin's roll, including across a slope.
    const across = mean(p, [pads[1]!], A).sub(mean(p, [pads[0]!], B));
    foot.scale.set(0.025, 0.025 + across.length() / 2, 0.025);
    foot.quaternion.setFromUnitVectors(UP, across.normalize());
  }
}

function drawBiped(f: Figure, walker: Walker, p: Float64Array): void {
  const { parts } = f;
  const first = walker.torso[0]!;
  const thick = f.weight > 1 ? 0.075 : 0.06;
  for (let leg = 0; leg < 2; leg++) {
    // The builder's order: torso 8, feet 4 + 4, then per leg six hinge triples.
    const hinge = first + 16 + 18 * leg;
    const hip = mean(p, [hinge + 3, hinge + 4], A.clone());
    const knee = mean(p, [hinge + 6, hinge + 7], B.clone());
    const ankle = mean(p, [hinge + 15, hinge + 16], new Vector3());
    const foot = walker.feet.slice(4 * leg, 4 * leg + 4);
    const sole = mean(p, foot, new Vector3());
    limb(parts.limbs[2 * leg]!, hip, knee, thick);
    limb(parts.limbs[2 * leg + 1]!, knee, ankle, thick * 0.8);
    for (const [k, at] of [hip, knee, ankle].entries()) {
      const j = parts.joints[3 * leg + k]!;
      j.position.copy(at);
      j.scale.setScalar(thick * 0.9);
    }
    // The foot's own frame from its four nodes: bit 0 is across, bit 1 along.
    const across = mean(p, [foot[1]!, foot[3]!], new Vector3()).sub(mean(p, [foot[0]!, foot[2]!], A));
    const along = mean(p, [foot[2]!, foot[3]!], new Vector3()).sub(mean(p, [foot[0]!, foot[1]!], B));
    const box = parts.feet[leg]!;
    box.position.copy(sole);
    const width = across.length();
    const length = along.length();
    const x = across.normalize();
    const z = along.normalize();
    const y = z.clone().cross(x);
    box.matrix.makeBasis(x, y, z);
    box.quaternion.setFromRotationMatrix(box.matrix);
    // The contact nodes have a 4 cm radius. Centre the sole on their plane.
    box.scale.set(width + 0.04, 0.08, length + 0.06);
  }
  for (let arm = 0; arm < 2; arm++) {
    const { shoulder: s, elbow: e } = walker.armHinges[arm]!;
    // Each piece is drawn from its own nodes (a hinge's second side sits three after the first),
    // so a torn-off arm is drawn where it lies.
    const shoulder = mean(p, [s + 3, s + 4], new Vector3());
    const elbow = mean(p, [e, e + 1], new Vector3());
    const hand = mean(p, [walker.hands[arm]!], new Vector3());
    limb(parts.limbs[4 + 2 * arm]!, shoulder, elbow, thick * 0.65);
    limb(parts.limbs[5 + 2 * arm]!, elbow, hand, thick * 0.55);
    for (const [k, at] of [shoulder, elbow, hand].entries()) {
      const j = parts.joints[6 + 3 * arm + k]!;
      j.position.copy(at);
      j.scale.setScalar(thick * (k === 2 ? 0.75 : 0.7));
    }
  }
  // The head is part of the torso body, so it turns with it.
  const head = parts.head!;
  mean(p, [walker.head], head.position);
  const t = walker.torso;
  const x = mean(p, [t[1]!], new Vector3()).sub(mean(p, [t[0]!], A)).normalize();
  const y = mean(p, [t[2]!], new Vector3()).sub(mean(p, [t[0]!], B)).normalize();
  head.matrix.makeBasis(x, y, x.clone().cross(y));
  head.quaternion.setFromRotationMatrix(head.matrix);
  head.scale.setScalar(0.11);
}

function chosen(): Figure[] {
  return figures.filter((f) => whoBox.value === 'all' || f.name === whoBox.value);
}

function sendMoves(): void {
  if (!world) return;
  speedText.textContent = `${Number(speedBox.value).toFixed(1)} m/s`;
  const b = new CommandBatch();
  for (const f of figures) b.setCharacterMove(f.walker.character, Math.sin(f.heading), 0, Math.cos(f.heading), Number(speedBox.value));
  world.apply(b);
}

/** A box over eight corner nodes, drawn like a torso. */
function boxMesh(): Mesh {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(FACES.length * 4 * 3), 3));
  const index: number[] = [];
  for (let f = 0; f < FACES.length; f++) index.push(4 * f, 4 * f + 1, 4 * f + 2, 4 * f, 4 * f + 2, 4 * f + 3);
  g.setIndex(index);
  return mesh(g, material(0x9aa0ab));
}

function placeBox(m: Mesh, nodes: readonly number[], p: Float64Array): void {
  const corners = m.geometry.getAttribute('position') as BufferAttribute;
  for (let face = 0; face < FACES.length; face++) {
    for (let k = 0; k < 4; k++) {
      const n = nodes[FACES[face]![k]!]!;
      corners.setXYZ(4 * face + k, p[3 * n]!, p[3 * n + 1]!, p[3 * n + 2]!);
    }
  }
  corners.needsUpdate = true;
  m.geometry.computeVertexNormals();
}

const sceneId = (): CharacterSceneId | null => CHARACTER_SCENE_IDS.find((id) => id === sceneBox.value) ?? null;

function restart(): void {
  for (const f of figures) removeParts(f.parts);
  for (const m of [...rods, ...boxes]) stage.scene.remove(m);
  for (const m of boxes) m.geometry.dispose();
  rods = [];
  boxes = [];
  world?.free();
  world = new World(core);
  stream = new EventStream(core, world.host);
  const b = new CommandBatch();
  const id = sceneId();
  dialled = false;
  scripted = id ? characterScene(id, b) : null;
  let t: Terrain;
  let cast: { name: string; walker: Walker | Cat }[];
  if (scripted) {
    t = scripted.terrain;
    cast = scripted.characters.map((c) => ({ name: c.kind, walker: c.walker }));
  } else {
    t = ground(sceneBox.value);
    compileTerrain(b, t);
    const startAt = (x: number) => ({ x, y: sceneBox.value === 'traverse' ? heightAt(t, x, 0) + 0.1 : 0, z: 0 });
    const human = addHuman(b, { node: 0, segment: 0, joint: 0, character: 0 }, startAt(-1.2));
    const robot = addRobot(b, { node: human.nodeCount, segment: human.segmentCount, joint: human.jointCount, character: 1 }, startAt(1.2));
    const cat = addCat(b, { node: human.nodeCount + robot.nodeCount, segment: human.segmentCount + robot.segmentCount, joint: human.jointCount + robot.jointCount, character: 2 }, startAt(-2.4));
    for (const [walker, weight] of [[human, 1], [robot, KIND_WEIGHT.robot]] as const) {
      for (const joint of walker.shoulders) b.setJointPinBreak(joint, SHOULDER_BREAK * weight);
    }
    cast = [{ name: 'human', walker: human }, { name: 'robot', walker: robot }, { name: 'cat', walker: cat }];
  }
  const result = world.apply(b);
  if (result.rejected) throw new Error(`${result.rejected} commands refused`);
  stage.showTerrain(t);
  drawGrid();
  const colours = { human: 0x4aa3ff, robot: ROBOT_COLOUR, cat: 0x8fa37a };
  figures = cast.map((c) => figure(c.name, c.walker, colours[c.name as keyof typeof colours], KIND_WEIGHT[c.name as keyof typeof colours]));
  if (scripted?.rover) rods = scripted.rover.craft.beams.map(() => mesh(unitCylinder, material(0xc9ced8)));
  boxes = (scripted?.blocks ?? []).map(() => boxMesh());
  events = [];
  touched = false;
  endHash = '';
  sendAssist(figures);
  stream.on(EVENT_FOOTSTEP, (e) => figures[e.index]!.footsteps++);
  stream.on(EVENT_CHARACTER_STUCK, (e) => figures[e.index]!.stuck++);
  stream.on(EVENT_CHARACTER_FELL, (e) => {
    const f = figures[e.index]!;
    f.falls++;
    f.down = true;
    f.push = 0;
  });
  stream.on(EVENT_CHARACTER_STOOD, (e) => {
    const f = figures[e.index]!;
    f.stands++;
    f.down = false;
  });
  stream.on(EVENT_JOINT_HURT, (e) => {
    for (const f of figures) if (jointsOf(f.walker).includes(e.index)) f.hurt++;
  });
  stream.on(EVENT_EJECTED, (e) => {
    const f = figures[e.index];
    if (f) f.ejected = true;
  });
  stream.on(EVENT_JOINT_BROKEN, (e) => {
    for (const f of figures) {
      if (!('shoulders' in f.walker)) continue;
      const arm = Math.max(f.walker.shoulders.indexOf(e.index), f.walker.elbows.indexOf(e.index));
      if (arm >= 0) {
        f.lost[arm] = true;
        f.yank.left = 0;
      }
    }
  });
  steps = 0;
  toss = 0;
  const [from, to] = VIEWS[id ?? 'play']!;
  stage.setView(from, to);
  followBox.value = id && id !== 'rover' ? 'free' : id === 'rover' ? 'robot' : 'human';
  followed = '';
}

/** The camera's start per scene: where it stands and what it looks at. */
const VIEWS: Record<string, [[number, number, number], [number, number, number]]> = {
  play: [[-5.5, 2, 1], [0, 0.8, 0.5]],
  shove: [[-1.5, 2.2, 6.5], [-0.5, 0.8, 0]],
  drop: [[-1.2, 2.8, 6.8], [-0.4, 1.4, 0]],
  crash: [[5, 3, 7], [0, 0.8, 0]],
  rover: [[-24, 4, 10], [-18, 1, 0]],
  crowd: [[-14, 11, -12], [0, 0, 4]],
  // Behind the blast from the cat's side, high enough to see all three thrown out.
  blast: [[0, 7, -14], [0, 1, 4]],
};

function jointsOf(w: Walker | Cat): number[] {
  if (!('ankles' in w)) return [];
  return [...w.shoulders, ...w.elbows, ...w.hips, ...w.knees, ...w.ankles];
}

/** Set once the dial has been sent, so that turning it back to full is sent too. */
let dialled = false;

/** The assist dial goes to the core only once it is off full, so an untouched scene keeps its hash. */
function sendAssist(to: readonly Figure[]): void {
  const dial = Number(assistBox.value);
  assistText.textContent = dial === 0 ? 'ragdoll' : dial === 1 ? 'full' : `${Math.round(dial * 100)}%`;
  if (!world || (dial === 1 && !dialled)) return;
  dialled = true;
  const b = new CommandBatch();
  for (const f of to) b.setCharacterAssist(f.walker.character, dial);
  world.apply(b);
  touched = true;
}

function figure(name: string, walker: Walker | Cat, colour: number, weight: number): Figure {
  // The robot's box of a head has its face a little nearer the middle than the human's round one.
  const eyes = new GooglyEyes('ankles' in walker ? walkerEyes(walker, colour === ROBOT_COLOUR ? 0.097 : 0.11) : catEyes(walker));
  return { name, walker, eyes, heading: 0, weight, push: 0, knock: false, footsteps: 0, falls: 0, stands: 0, stuck: 0, down: false, hurt: 0, ejected: false, lost: [false, false], yank: { arm: 0, left: 0 }, parts: makeParts(colour, walker) };
}

function step(): void {
  if (!world || !stream) return;
  if (steps === SETTLE_STEPS && !scripted) sendMoves();
  const b = new CommandBatch();
  scripted?.script(steps, b, events);
  for (const f of figures) {
    if (f.push <= 0) continue;
    f.push--;
    shoveTorso(b, f.walker.torso, f.weight, f.knock);
  }
  for (const f of figures) {
    if (f.yank.left <= 0 || !('shoulders' in f.walker)) continue;
    f.yank.left--;
    // The hand is pulled outward and up, the torso held back by the same force.
    const p = world.positions();
    const side = mean(p, [f.walker.armHinges[f.yank.arm]!.shoulder], new Vector3()).sub(mean(p, f.walker.torso, new Vector3()));
    side.y = 0;
    side.normalize().multiplyScalar(ARM_PULL * f.weight);
    b.addForce(f.walker.hands[f.yank.arm]!, side.x, 0, side.z);
    for (const n of f.walker.torso) b.addForce(n, -side.x / 8, 0, -side.z / 8);
  }
  const cat = figures.find((f) => f.name === 'cat');
  if (toss > 0 && cat) {
    toss--;
    // Up on every torso node, and a roll (top one way, bottom the other) so it comes down turning.
    for (let k = 0; k < 8; k++) b.addForce(cat.walker.torso[k]!, k & 2 ? 12 : -12, 28, 0);
  }
  world.apply(b);
  world.step();
  events = world.events().map((e) => ({ ...e }));
  stream.pull();
  // The eyes move with the sim's steps, not with the screen's frames.
  const after = world.positions();
  for (const f of figures) f.eyes.step(after);
  steps++;
  if (scripted && steps === scripted.steps) endHash = `0x${world.stateHash.toString(16).padStart(16, '0')}`;
}

/** One line per figure, or one for a whole crowd. */
function report(): string {
  if (figures.length > 6) {
    const count = (test: (f: Figure) => boolean): number => figures.filter(test).length;
    return `${figures.length} characters: ${count((f) => !f.down)} standing, ${count((f) => f.down)} down`;
  }
  return figures
    .map((f) => {
      const extra = [f.hurt ? `${f.hurt} joints hurt` : '', f.lost.some(Boolean) ? (f.lost.every(Boolean) ? '2 arms off' : '1 arm off') : '', f.ejected ? 'thrown out of the rover' : ''].filter(Boolean);
      return `${f.name}: ${f.down ? 'down' : 'standing'}, ${f.footsteps} footsteps, ${f.falls} falls, ${f.stands} get-ups${extra.map((x) => `, ${x}`).join('')}`;
    })
    .join('\n');
}

function verdict(): string {
  if (!scripted) return 'Playground: yours to drive.';
  if (!endHash) return `Scene at step ${steps} of ${scripted.steps}.`;
  return `Step ${scripted.steps}, hash ${endHash}. ${touched ? 'You changed the scene, so this differs from Node.' : 'Node ends on the same hash.'}`;
}

const last = new Vector3();
let followed = '';

function follow(p: Float64Array): void {
  const f = figures.find((x) => x.name === followBox.value);
  if (!f) {
    followed = '';
    return;
  }
  const at = mean(p, f.walker.torso, new Vector3());
  if (followed === f.name) {
    const d = at.clone().sub(last);
    stage.camera.position.add(d);
    stage.controls.target.add(d);
  }
  followed = f.name;
  last.copy(at);
}

let then = 0;
let owed = 0;

function frame(now: number): void {
  requestAnimationFrame(frame);
  if (!world) return;
  if (!paused) owed = Math.min(owed + (then ? (now - then) / 1000 : 0), 5 * DT);
  then = now;
  while (owed >= DT) {
    step();
    owed -= DT;
  }
  show();
}

function show(): void {
  if (!world) return;
  const p = world.positions();
  for (const f of figures) draw(f, p);
  scripted?.rover?.craft.beams.forEach((beam, i) => limb(rods[i]!, mean(p, [beam.a], A), mean(p, [beam.b], B), 0.025));
  scripted?.blocks.forEach((corners, i) => placeBox(boxes[i]!, corners, p));
  follow(p);
  stage.controls.update();
  stage.render();
  plain.textContent = report();
  status.textContent = verdict();
}

async function start(): Promise<void> {
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw new Error(`could not load beam_core.wasm (${res.status})`);
  core = await Core.load(new Uint8Array(await res.arrayBuffer()));
  stage = new Stage(canvas, false);
  await stage.init();
  stage.resize();
  addEventListener('resize', () => stage.resize());
  const query = new URLSearchParams(location.search);
  const wanted = query.get('scene');
  if (wanted && [...sceneBox.options].some((o) => o.value === wanted)) sceneBox.value = wanted;
  restart();
  // `?jump=1` runs a scripted scene to its end before the first frame.
  if (query.get('jump') === '1' && scripted) for (let i = steps; i < (scripted as CharacterScene).steps; i++) step();
  show();

  sceneBox.addEventListener('change', restart);
  el('restart').addEventListener('click', restart);
  speedBox.addEventListener('input', () => {
    touched = true;
    sendMoves();
  });
  assistBox.addEventListener('input', () => {
    touched = true;
    sendAssist(chosen());
  });
  const turn = (by: number): void => {
    for (const f of chosen()) f.heading += by;
    touched = true;
    sendMoves();
  };
  // Facing +z, the walker's left is +x.
  el('left').addEventListener('click', () => turn(Math.PI / 4));
  el('right').addEventListener('click', () => turn(-Math.PI / 4));
  const push = (knock: boolean, length: number): void => {
    touched = true;
    for (const f of chosen()) {
      f.knock = knock;
      f.push = length;
    }
  };
  el('nudge').addEventListener('click', () => push(false, 12));
  el('knock').addEventListener('click', () => push(true, 40));
  el('pull').addEventListener('click', () => {
    touched = true;
    for (const f of chosen()) {
      const arm = f.lost.indexOf(false);
      if ('shoulders' in f.walker && arm >= 0) f.yank = { arm, left: 20 };
    }
  });
  el('toss').addEventListener('click', () => {
    touched = true;
    toss = 12;
  });
  // The cat is a quarter of a walker's height: following it moves the camera in.
  followBox.addEventListener('change', () => {
    const f = figures.find((x) => x.name === followBox.value);
    if (!f || !world) return;
    const at = mean(world.positions(), f.walker.torso, new Vector3());
    const near = f.name === 'cat' ? 0.35 : 1;
    stage.setView([at.x - 5.5 * near, at.y + 1.2 * near, at.z + 0.5 * near], [at.x, at.y, at.z]);
    followed = '';
  });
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
  });
}

start().catch((e: unknown) => {
  plain.textContent = e instanceof Error ? e.message : String(e);
});
