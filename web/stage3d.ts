/**
 * Purpose: the Three.js stage the 3D pages share: renderer, lights, orbit camera, the terrain mesh,
 * the instanced beams and nodes coloured by stress, and the skinned panels.
 * Value: `viewer3d.ts` (tower and bridge) and `craft3d.ts` (the craft page) draw the same way
 * from the core's render buffers, so a fix to drawing is made once. Drawing only reads.
 */

import {
  AmbientLight,
  BufferAttribute,
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DataTexture,
  DirectionalLight,
  DoubleSide,
  DynamicDrawUsage,
  FloatType,
  HemisphereLight,
  InstancedBufferAttribute,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardMaterial,
  MeshStandardNodeMaterial,
  NearestFilter,
  PerspectiveCamera,
  Quaternion,
  RGBAFormat,
  Scene,
  SphereGeometry,
  PlaneGeometry,
  RingGeometry,
  Vector3,
  Vector4,
  WebGPURenderer,
} from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { attribute, clamp, cos, cross, exp, float, Fn, int, ivec2, mix, positionLocal, select, sin, sqrt, textureLoad, transformNormalToView, uniform, varyingProperty, vec3 } from 'three/tsl';
import { ITERATIONS, MAX_WAVES } from '../src/water.ts';
import type { PackedSea } from '../src/water-f32.ts';
import type { PanelSet } from '../src/panels3d.ts';
import { GRAVITY_HALF, type DebrisEffect } from '../src/effects/debris.ts';
import { DRAG as DUST_DRAG, GROW as DUST_GROW, SIZE0 as DUST_SIZE0, type DustBalls } from '../src/effects/dust.ts';
import { CHUNK_REST, RING_BAND0, RING_BAND_K, type ExplosionEffect } from '../src/effects/explosion.ts';
import { BOB_DAMP, BOB_RATE, GRAVITY_HALF as BALL_GRAVITY_HALF, type WaterBalls } from '../src/effects/water-balls.ts';
import { HALF_G, PARTICLE_LIFE, type GapParticles } from '../src/effects/gap-particles.ts';
import { BEAM_ALIVE, BEAM_BROKEN, BEAM_YIELDED } from '../src/core.ts';
import { newPlacement, placeBeam, terrainTriangles } from '../src/render3d.ts';
import { NODE_TEXTURE_WIDTH, nodeTextureRows, packNodeTexture, skinAttributes } from '../src/skin.ts';
import { stressRgb, YIELDED_RGB } from '../src/stress-colour.ts';
import type { Terrain } from '../src/terrain.ts';
import type { Snapshot } from '../src/world.ts';

/** Most boxes one outline layer draws (bodies, or vessels); more are not drawn. */
const MAX_BOXES = 64;
/** Line segments the arrow layer holds (three per arrow: shaft and two barbs). */
const MAX_ARROW_SEGMENTS = 4096;
/** The 12 edges of a box, as pairs of corner numbers (bit 0 is x, bit 1 y, bit 2 z). */
const BOX_EDGES: readonly (readonly [number, number])[] = [
  [0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7],
];

/** Radius of a drawn beam, metres. */
export const BEAM_DRAW_RADIUS = 0.07;

const HIDDEN = new Matrix4().makeScale(0, 0, 0);
/** Straight pieces in a beam drawn bent. */
const BEND_PIECES = 8;
/** A beam squashed less than this is drawn straight. */
const BEND_FROM = 0.005;
/** What a beam is drawn as when the stress colours are switched off. */
const PLAIN_RGB: readonly [number, number, number] = [150, 156, 168];

/** Most flames drawn at once, and the balls in each. */
const MAX_FLAMES = 16;
const FLAME_PUFFS = 28;

export class Stage {
  readonly renderer: WebGPURenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(45, 1, 0.1, 400);
  readonly controls: OrbitControls;
  readonly canvas: HTMLCanvasElement;

  terrainMesh: Mesh | null = null;
  /** The deformable ground near the craft (plan 007, phase 7.10), and the water surface. */
  deformMesh: Mesh | null = null;
  waterMesh: Mesh | null = null;
  /** A runway strip lying on the ground (plan 017, 17.5): grey, with a dashed centre line. */
  runwayMesh: Mesh | null = null;
  /** A surface load's mark (plan 030, 30.7): an orange ring of the plume's radius on the ground and a dot at the nozzle. */
  plumeRing: Mesh | null = null;
  plumeDot: Mesh | null = null;
  #deformRef = 0;
  readonly #waveA = Array.from({ length: MAX_WAVES }, () => uniform(new Vector4()));
  readonly #waveB = Array.from({ length: MAX_WAVES }, () => uniform(new Vector4()));
  readonly #seaLevel = uniform(0);
  readonly #waterCentre = uniform(new Vector4());
  beamMesh: InstancedMesh | null = null;
  /** Squashed beams drawn as curves, `BEND_PIECES` short cylinders each; made on first use. */
  bentMesh: InstancedMesh | null = null;
  nodeMesh: InstancedMesh | null = null;
  /** The skinned panels, and the texture their vertex function reads node positions from. */
  panelMesh: Mesh | null = null;
  nodeTexture: DataTexture | null = null;

  /** What is drawn; read when the meshes are made and when `applyLayers` is called. */
  showBeams = true;
  showNodes = false;
  showPanels = true;
  /** Beams coloured by stress (true) or all one grey. */
  stressColours = true;
  /** Outline layers of the segment-state view: boxes round rigid bodies and round vessels. */
  bodyLines: LineSegments | null = null;
  vesselLines: LineSegments | null = null;
  /** The lift and drag arrows of the plane view. */
  arrowLines: LineSegments | null = null;

  readonly #place = newPlacement();
  readonly #m = new Matrix4();
  readonly #p = new Vector3();
  readonly #q = new Quaternion();
  readonly #s = new Vector3();
  readonly #c = new Color();
  readonly #bendAt = new Vector3();
  readonly #bendQ = new Quaternion();
  readonly #bendAxis = new Vector3();

  constructor(canvas: HTMLCanvasElement, forceWebGL: boolean) {
    this.canvas = canvas;
    // WebGPU where the browser has it, WebGL 2 otherwise.
    this.renderer = new WebGPURenderer({ canvas, antialias: true, forceWebGL });
    this.scene.background = new Color(0x0b0e13);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.scene.add(new AmbientLight(0xffffff, 0.25));
    this.scene.add(new HemisphereLight(0xcfe0ff, 0x2a2f3a, 1.4));
    const sun = new DirectionalLight(0xffffff, 2.4);
    sun.position.set(18, 30, 12);
    this.scene.add(sun);
  }

  /** Starts the renderer; returns which backend it got. */
  async init(): Promise<string> {
    await this.renderer.init();
    return (this.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL 2';
  }

  render(): void {
    void this.renderer.render(this.scene, this.camera);
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width));
    const h = Math.max(1, Math.round(r.height));
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Puts the camera at `from` looking at `to`. */
  setView(from: readonly [number, number, number], to: readonly [number, number, number]): void {
    this.camera.position.set(...from);
    this.controls.target.set(...to);
    this.controls.update();
  }

  /** The tear particles (plan 009, 9.3): one instance per pool slot, placed by the closed form of `particleAt`. */
  gapMesh: InstancedMesh | null = null;
  #gapStep = uniform(0);

  /**
   * The TSL version of `particleAt` (`particleAtF32` is its CPU copy, step for step): a particle is
   * `p0 + a (v0 + a h)` with `a` its age in seconds, and is hidden before birth and after its life.
   * The only per-frame input is the core's step number.
   */
  makeGapParticles(pool: number): void {
    this.#dispose(this.gapMesh);
    const g = new BoxGeometry(1, 1, 1);
    g.setAttribute('gapP0', new InstancedBufferAttribute(new Float32Array(pool * 3), 3));
    g.setAttribute('gapV0', new InstancedBufferAttribute(new Float32Array(pool * 3), 3));
    g.setAttribute('gapBorn', new InstancedBufferAttribute(new Float32Array(pool).fill(-1e9), 1));
    const m = new MeshBasicNodeMaterial({ color: 0xffd9a0 });
    m.positionNode = Fn(() => {
      const age = this.#gapStep.sub(attribute('gapBorn', 'float')).div(60);
      const live = age.greaterThanEqual(0).and(age.lessThan(PARTICLE_LIFE / 60));
      const at = attribute('gapP0', 'vec3').add(age.mul(attribute('gapV0', 'vec3').add(age.mul(vec3(0, HALF_G, 0)))));
      return positionLocal.mul(select(live, float(0.12), float(0))).add(at);
    })();
    const mesh = new InstancedMesh(g, m, pool);
    mesh.frustumCulled = false;
    this.gapMesh = mesh;
    this.scene.add(mesh);
  }

  /** Uploads the pool's spawn records and sets the step the shader ages them against. */
  drawGapParticles(fx: GapParticles, step: number): void {
    const mesh = this.gapMesh;
    if (!mesh) return;
    const a = mesh.geometry;
    this.#setRelative(a.getAttribute('gapP0') as BufferAttribute, fx.p0);
    (a.getAttribute('gapV0') as BufferAttribute).array.set(fx.v0);
    const born = (a.getAttribute('gapBorn') as BufferAttribute).array as Float32Array;
    for (let i = 0; i < fx.pool; i++) born[i] = fx.seam[i]! < 0 ? -1e9 : fx.born[i]!;
    for (const n of ['gapP0', 'gapV0', 'gapBorn']) (a.getAttribute(n) as BufferAttribute).needsUpdate = true;
    this.#gapStep.value = step;
  }

  /** The debris (plan 009, 9.5): one instance per pool slot, placed by the closed form of debrisAt. */
  debrisMesh: InstancedMesh | null = null;
  #debrisStep = uniform(0);

  /** The TSL version of debrisAt (debrisAtF32 is its CPU copy): p0 + a (v0 + a h) with the age held at the landing age; hidden before birth. */
  makeDebris(pool: number): void {
    this.#dispose(this.debrisMesh);
    const g = new BoxGeometry(1, 1, 1);
    g.setAttribute('debP0', new InstancedBufferAttribute(new Float32Array(pool * 3), 3));
    g.setAttribute('debV0', new InstancedBufferAttribute(new Float32Array(pool * 3), 3));
    g.setAttribute('debBorn', new InstancedBufferAttribute(new Float32Array(pool).fill(-1e9), 1));
    g.setAttribute('debLand', new InstancedBufferAttribute(new Float32Array(pool).fill(1e9), 1));
    const m = new MeshBasicNodeMaterial({ color: 0xb8b0a4 });
    m.positionNode = Fn(() => {
      const age = this.#debrisStep.sub(attribute('debBorn', 'float')).div(60);
      const live = age.greaterThanEqual(0);
      const a = age.min(attribute('debLand', 'float')).max(0);
      const at = attribute('debP0', 'vec3').add(a.mul(attribute('debV0', 'vec3').add(a.mul(vec3(0, GRAVITY_HALF, 0)))));
      return positionLocal.mul(select(live, float(0.2), float(0))).add(at);
    })();
    const mesh = new InstancedMesh(g, m, pool);
    mesh.frustumCulled = false;
    this.debrisMesh = mesh;
    this.scene.add(mesh);
  }

  /** Uploads the pool's hand-off records and sets the step the shader ages them against. */
  drawDebris(fx: DebrisEffect, step: number): void {
    const mesh = this.debrisMesh;
    if (!mesh) return;
    const a = mesh.geometry;
    this.#setRelative(a.getAttribute('debP0') as BufferAttribute, fx.p0);
    (a.getAttribute('debV0') as BufferAttribute).array.set(fx.v0);
    const born = (a.getAttribute('debBorn') as BufferAttribute).array as Float32Array;
    const land = (a.getAttribute('debLand') as BufferAttribute).array as Float32Array;
    for (let i = 0; i < fx.pool; i++) {
      born[i] = fx.vessel[i]! < 0 ? -1e9 : fx.born[i]!;
      land[i] = fx.landAge[i]!;
    }
    for (const n of ['debP0', 'debV0', 'debBorn', 'debLand']) (a.getAttribute(n) as BufferAttribute).needsUpdate = true;
    this.#debrisStep.value = step;
  }

  /** The water balls (plan 009, 9.7): one instance per pool slot, placed by the closed form of ballAt. */
  ballMesh: InstancedMesh | null = null;
  #ballStep = uniform(0);

  /** The TSL version of ballAt (ballAtF32 is its CPU copy): flight to the landing age, then a damped bob; hidden outside its life. */
  makeBalls(pool: number): void {
    this.#dispose(this.ballMesh);
    const g = new SphereGeometry(1, 8, 6);
    g.setAttribute('balP0', new InstancedBufferAttribute(new Float32Array(pool * 3), 3));
    g.setAttribute('balV0', new InstancedBufferAttribute(new Float32Array(pool * 3), 3));
    g.setAttribute('balBorn', new InstancedBufferAttribute(new Float32Array(pool).fill(-1e9), 1));
    // x: seconds to landing, y: seconds to end, z: bob amplitude.
    g.setAttribute('balLife', new InstancedBufferAttribute(new Float32Array(pool * 3), 3));
    const m = new MeshBasicNodeMaterial({ color: 0xcfe8f4 });
    m.positionNode = Fn(() => {
      const age = this.#ballStep.sub(attribute('balBorn', 'float')).div(60);
      const life = attribute('balLife', 'vec3');
      const live = age.greaterThanEqual(0).and(age.lessThan(life.y));
      const a = age.min(life.x);
      const t = age.sub(life.x).max(0);
      const v0 = attribute('balV0', 'vec3');
      const flight = vec3(v0.x.mul(a), a.mul(v0.y.add(a.mul(BALL_GRAVITY_HALF))), v0.z.mul(a));
      const bob = select(t.greaterThan(0), life.z.mul(exp(t.mul(-BOB_DAMP)).mul(cos(t.mul(BOB_RATE)))), float(0));
      const at = attribute('balP0', 'vec3').add(flight).add(vec3(0, bob, 0));
      return positionLocal.mul(select(live, float(0.12), float(0))).add(at);
    })();
    const mesh = new InstancedMesh(g, m, pool);
    mesh.frustumCulled = false;
    this.ballMesh = mesh;
    this.scene.add(mesh);
  }

  /** Uploads the pool's spawn records and sets the step the shader ages them against. */
  drawBalls(fx: WaterBalls, step: number): void {
    const mesh = this.ballMesh;
    if (!mesh) return;
    const a = mesh.geometry;
    this.#setRelative(a.getAttribute('balP0') as BufferAttribute, fx.p0);
    (a.getAttribute('balV0') as BufferAttribute).array.set(fx.v0);
    const born = (a.getAttribute('balBorn') as BufferAttribute).array as Float32Array;
    const life = (a.getAttribute('balLife') as BufferAttribute).array as Float32Array;
    for (let i = 0; i < fx.pool; i++) {
      born[i] = fx.kind[i] === 0 ? -1e9 : fx.born[i]!;
      life[3 * i] = fx.land[i]!;
      life[3 * i + 1] = fx.end[i]!;
      life[3 * i + 2] = fx.amp[i]!;
    }
    for (const n of ['balP0', 'balV0', 'balBorn', 'balLife']) (a.getAttribute(n) as BufferAttribute).needsUpdate = true;
    this.#ballStep.value = step;
  }

  /** The dust (plan 009, 9.8): one instance per pool slot, placed and sized by the closed form of dustAt. */
  dustMesh: InstancedMesh | null = null;
  #dustStep = uniform(0);

  /** The TSL version of dustAt (dustAtF32 is its CPU copy): drag-decayed travel, growing size, hidden outside its life. */
  makeDust(pool: number): void {
    this.#dispose(this.dustMesh);
    const g = new SphereGeometry(1, 8, 6);
    g.setAttribute('dusP0', new InstancedBufferAttribute(new Float32Array(pool * 3), 3));
    g.setAttribute('dusV0', new InstancedBufferAttribute(new Float32Array(pool * 3), 3));
    g.setAttribute('dusBorn', new InstancedBufferAttribute(new Float32Array(pool).fill(-1e9), 1));
    g.setAttribute('dusEnd', new InstancedBufferAttribute(new Float32Array(pool), 1));
    const m = new MeshBasicNodeMaterial({ color: 0xc9b48a, transparent: true, opacity: 0.55 });
    m.positionNode = Fn(() => {
      const age = this.#dustStep.sub(attribute('dusBorn', 'float')).div(60);
      const live = age.greaterThanEqual(0).and(age.lessThan(attribute('dusEnd', 'float')));
      const travel = float(1).sub(exp(age.mul(-DUST_DRAG))).div(DUST_DRAG);
      const at = attribute('dusP0', 'vec3').add(attribute('dusV0', 'vec3').mul(travel));
      const size = age.mul(DUST_GROW).add(DUST_SIZE0);
      return positionLocal.mul(select(live, size, float(0))).add(at);
    })();
    const mesh = new InstancedMesh(g, m, pool);
    mesh.frustumCulled = false;
    this.dustMesh = mesh;
    this.scene.add(mesh);
  }

  /** Uploads the pool's spawn records and sets the step the shader ages them against. */
  drawDust(fx: DustBalls, step: number): void {
    const mesh = this.dustMesh;
    if (!mesh) return;
    const a = mesh.geometry;
    this.#setRelative(a.getAttribute('dusP0') as BufferAttribute, fx.p0);
    (a.getAttribute('dusV0') as BufferAttribute).array.set(fx.v0);
    const born = (a.getAttribute('dusBorn') as BufferAttribute).array as Float32Array;
    const end = (a.getAttribute('dusEnd') as BufferAttribute).array as Float32Array;
    for (let i = 0; i < fx.pool; i++) {
      born[i] = fx.kind[i] === 0 ? -1e9 : fx.born[i]!;
      end[i] = fx.end[i]!;
    }
    for (const n of ['dusP0', 'dusV0', 'dusBorn', 'dusEnd']) (a.getAttribute(n) as BufferAttribute).needsUpdate = true;
    this.#dustStep.value = step;
  }

  /** The explosions (plan 022, 22.5): puffs (flash, fireball, smoke, cap), thrown chunks and shock rings. */
  blastPuffMesh: InstancedMesh | null = null;
  blastChunkMesh: InstancedMesh | null = null;
  blastRingMesh: InstancedMesh | null = null;
  #blastStep = uniform(0);
  /** The pool version and render origin of the last upload: the records go up again only when either changes. */
  #blastUploaded = '';
  #blastDrift = -1;

  /**
   * The TSL versions of puffAt, chunkAt and ringAt (`puffAtF32`, `chunkAtF32` and `ringAtF32` are their CPU
   * copies, operation for operation). Puffs are coloured by kind and age: the flash white, the fireball
   * orange to dark red, the smoke dark to light grey, each fading out over its life.
   */
  makeBlast(puffs: number, chunks: number, rings: number): void {
    this.#dispose(this.blastPuffMesh);
    this.#dispose(this.blastChunkMesh);
    this.#dispose(this.blastRingMesh);
    this.#blastUploaded = '';
    const g = new SphereGeometry(1, 10, 8);
    g.setAttribute('blsP0', new InstancedBufferAttribute(new Float32Array(puffs * 3), 3));
    g.setAttribute('blsV0', new InstancedBufferAttribute(new Float32Array(puffs * 3), 3));
    g.setAttribute('blsBorn', new InstancedBufferAttribute(new Float32Array(puffs).fill(-1e9), 1));
    // x: seconds to end, y: drag per second, z: first size, w: growth per second.
    g.setAttribute('blsLife', new InstancedBufferAttribute(new Float32Array(puffs * 4).fill(1), 4));
    g.setAttribute('blsKind', new InstancedBufferAttribute(new Float32Array(puffs), 1));
    const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    const age = () => this.#blastStep.sub(attribute('blsBorn', 'float')).div(60);
    m.positionNode = Fn(() => {
      const a = age();
      const life = attribute('blsLife', 'vec4');
      const live = a.greaterThanEqual(0).and(a.lessThan(life.x));
      const travel = float(1).sub(exp(a.mul(life.y.negate()))).div(life.y);
      const at = attribute('blsP0', 'vec3').add(attribute('blsV0', 'vec3').mul(travel));
      const size = a.mul(life.w).add(life.z);
      return positionLocal.mul(select(live, size, float(0))).add(at);
    })();
    const shade = () => {
      const kind = attribute('blsKind', 'float');
      const t = clamp(age().div(attribute('blsLife', 'vec4').x), 0, 1);
      const fire = mix(vec3(1, 0.82, 0.35), vec3(0.45, 0.1, 0.04), t);
      const smoke = mix(vec3(0.22, 0.2, 0.19), vec3(0.62, 0.6, 0.58), t);
      return { kind, t, colour: select(kind.lessThan(1.5), vec3(1, 0.96, 0.78), select(kind.lessThan(2.5), fire, smoke)) };
    };
    m.colorNode = Fn(() => shade().colour)();
    m.opacityNode = Fn(() => {
      const { kind, t } = shade();
      return select(kind.lessThan(1.5), float(1).sub(t), float(0.85).mul(float(1).sub(t.mul(t))));
    })();
    const puffMesh = new InstancedMesh(g, m, puffs);
    puffMesh.frustumCulled = false;
    this.blastPuffMesh = puffMesh;
    this.scene.add(puffMesh);

    const cg = new BoxGeometry(1, 1, 1);
    cg.setAttribute('bchP0', new InstancedBufferAttribute(new Float32Array(chunks * 3), 3));
    cg.setAttribute('bchV0', new InstancedBufferAttribute(new Float32Array(chunks * 3), 3));
    cg.setAttribute('bchBorn', new InstancedBufferAttribute(new Float32Array(chunks).fill(-1e9), 1));
    // x: landing age, y: edge.
    cg.setAttribute('bchLife', new InstancedBufferAttribute(new Float32Array(chunks * 2), 2));
    const cm = new MeshBasicNodeMaterial({ color: 0x5a4e44 });
    cm.positionNode = Fn(() => {
      const a = this.#blastStep.sub(attribute('bchBorn', 'float')).div(60);
      const life = attribute('bchLife', 'vec2');
      const live = a.greaterThanEqual(0).and(a.lessThan(life.x.add(CHUNK_REST)));
      const h = a.min(life.x).max(0);
      const at = attribute('bchP0', 'vec3').add(h.mul(attribute('bchV0', 'vec3').add(h.mul(vec3(0, GRAVITY_HALF, 0)))));
      return positionLocal.mul(select(live, life.y, float(0))).add(at);
    })();
    const chunkMesh = new InstancedMesh(cg, cm, chunks);
    chunkMesh.frustumCulled = false;
    this.blastChunkMesh = chunkMesh;
    this.scene.add(chunkMesh);

    // A ring is a band of quads: x and z carry the angle's cosine and sine, y which side of the band.
    const SEG = 96;
    const pos = new Float32Array((SEG + 1) * 2 * 3);
    const idx: number[] = [];
    for (let j = 0; j <= SEG; j++) {
      const t = (2 * Math.PI * j) / SEG;
      pos.set([Math.cos(t), -0.5, Math.sin(t), Math.cos(t), 0.5, Math.sin(t)], j * 6);
      if (j < SEG) idx.push(2 * j, 2 * j + 1, 2 * j + 2, 2 * j + 1, 2 * j + 3, 2 * j + 2);
    }
    const rg = new BufferGeometry();
    rg.setAttribute('position', new BufferAttribute(pos, 3));
    rg.setIndex(idx);
    rg.setAttribute('brgC', new InstancedBufferAttribute(new Float32Array(rings * 3), 3));
    rg.setAttribute('brgR', new InstancedBufferAttribute(new Float32Array(rings), 1));
    const rm = new MeshBasicNodeMaterial({ color: 0xffd9a0, transparent: true, opacity: 0.7, side: DoubleSide, depthWrite: false });
    rm.positionNode = Fn(() => {
      const r = attribute('brgR', 'float');
      const rr = r.mul(RING_BAND_K).add(RING_BAND0).mul(positionLocal.y).add(r);
      return attribute('brgC', 'vec3').add(vec3(rr.mul(positionLocal.x), 0, rr.mul(positionLocal.z)));
    })();
    const ringMesh = new InstancedMesh(rg, rm, rings);
    ringMesh.frustumCulled = false;
    ringMesh.count = 0;
    this.blastRingMesh = ringMesh;
    this.scene.add(ringMesh);
  }

  /** Uploads the pools when they or the render origin changed, the live rings every frame, and sets the step. */
  drawBlast(fx: ExplosionEffect, step: number): void {
    const puffs = this.blastPuffMesh;
    const chunks = this.blastChunkMesh;
    const rings = this.blastRingMesh;
    if (!puffs || !chunks || !rings) return;
    const key = `${fx.version} ${this.#origin.join(' ')}`;
    if (key !== this.#blastUploaded || this.#blastDrift !== fx.driftVersion) {
      this.#blastDrift = fx.driftVersion;
      const positions = puffs.geometry.getAttribute('blsP0') as BufferAttribute;
      this.#setRelative(positions, fx.p0);
      positions.needsUpdate = true;
    }
    if (key !== this.#blastUploaded) {
      this.#blastUploaded = key;
      const a = puffs.geometry;
      (a.getAttribute('blsV0') as BufferAttribute).array.set(fx.v0);
      const born = (a.getAttribute('blsBorn') as BufferAttribute).array as Float32Array;
      const life = (a.getAttribute('blsLife') as BufferAttribute).array as Float32Array;
      const kind = (a.getAttribute('blsKind') as BufferAttribute).array as Float32Array;
      for (let i = 0; i < fx.puffPool; i++) {
        born[i] = fx.kind[i] === 0 ? -1e9 : fx.born[i]!;
        life.set([fx.end[i]!, fx.drag[i]!, fx.size0[i]!, fx.grow[i]!], 4 * i);
        kind[i] = fx.kind[i]!;
      }
      for (const n of ['blsV0', 'blsBorn', 'blsLife', 'blsKind']) (a.getAttribute(n) as BufferAttribute).needsUpdate = true;
      const c = chunks.geometry;
      this.#setRelative(c.getAttribute('bchP0') as BufferAttribute, fx.cp0);
      (c.getAttribute('bchV0') as BufferAttribute).array.set(fx.cv0);
      const cborn = (c.getAttribute('bchBorn') as BufferAttribute).array as Float32Array;
      const clife = (c.getAttribute('bchLife') as BufferAttribute).array as Float32Array;
      for (let i = 0; i < fx.chunkPool; i++) {
        cborn[i] = fx.chunkBorn[i]! < 0 ? -1e9 : fx.chunkBorn[i]!;
        clife[2 * i] = fx.chunkLand[i]!;
        clife[2 * i + 1] = fx.chunkSize[i]!;
      }
      for (const n of ['bchP0', 'bchV0', 'bchBorn', 'bchLife']) (c.getAttribute(n) as BufferAttribute).needsUpdate = true;
    }
    const g = rings.geometry;
    const centre = (g.getAttribute('brgC') as BufferAttribute).array as Float32Array;
    const radius = (g.getAttribute('brgR') as BufferAttribute).array as Float32Array;
    const [ox, oy, oz] = this.#origin;
    let n = 0;
    for (let k = 0; k < fx.ringOn.length; k++) {
      if (!fx.ringOn[k]) continue;
      centre.set([fx.ringCentre[3 * k]! - ox, fx.ringCentre[3 * k + 1]! - oy, fx.ringCentre[3 * k + 2]! - oz], 3 * n);
      radius[n] = fx.ringRadius[k]!;
      n++;
    }
    rings.count = n;
    (g.getAttribute('brgC') as BufferAttribute).needsUpdate = true;
    (g.getAttribute('brgR') as BufferAttribute).needsUpdate = true;
    this.#blastStep.value = step;
  }

  /**
   * The render origin (plan 015, phase 15.6): everything on the stage is drawn relative to it. Effect
   * records are taken off it in 64 bits before their 32-bit upload; the ground meshes keep their vertices
   * and move by it; the page draws node positions already relative to it (`rc_write_render`).
   */
  #origin: readonly [number, number, number] = [0, 0, 0];

  get renderOrigin(): readonly [number, number, number] {
    return this.#origin;
  }

  /** Moves the stage to a new render origin; the page shifts its camera by the same amount. */
  setRenderOrigin(origin: readonly [number, number, number]): void {
    this.#origin = [origin[0], origin[1], origin[2]];
    this.#placeGround();
  }

  #placeGround(): void {
    const [ox, oy, oz] = this.#origin;
    const t = this.terrainMesh;
    if (t) {
      const corner = t.userData['corner'] as [number, number];
      t.position.set(corner[0] - ox, -oy, corner[1] - oz);
    }
    const d = this.deformMesh;
    if (d) {
      const corner = d.userData['corner'] as [number, number];
      d.position.set(corner[0] - ox, -oy, corner[1] - oz);
    }
    const w = this.runwayMesh;
    if (w) {
      const corner = w.userData['corner'] as [number, number];
      w.position.set(corner[0] - ox, -oy, corner[1] - oz);
    }
  }

  /** Marks a surface load at world `x`, `z` with its nozzle `h` up and its plume `r` wide on the ground, metres; `null` hides the mark. */
  drawPlume(p: { x: number; z: number; h: number; r: number } | null): void {
    if (!p) {
      if (this.plumeRing) this.plumeRing.visible = this.plumeDot!.visible = false;
      return;
    }
    if (!this.plumeRing) {
      this.plumeRing = new Mesh(new RingGeometry(0.93, 1, 64), new MeshStandardMaterial({ color: 0xff8a3d, emissive: 0xff6a1a, emissiveIntensity: 0.7 }));
      this.plumeRing.rotation.x = -Math.PI / 2;
      this.plumeDot = new Mesh(new SphereGeometry(0.3, 16, 12), new MeshStandardMaterial({ color: 0xffb070, emissive: 0xff7a2a, emissiveIntensity: 0.9 }));
      this.scene.add(this.plumeRing, this.plumeDot);
    }
    const [ox, oy, oz] = this.#origin;
    const ring = this.plumeRing;
    const dot = this.plumeDot!;
    ring.visible = dot.visible = true;
    ring.scale.set(p.r, p.r, 1);
    ring.position.set(p.x - ox, 0.06 - oy, p.z - oz);
    dot.position.set(p.x - ox, p.h - oy, p.z - oz);
  }

  /** Flames and their smoke, `FLAME_PUFFS` balls each; made on first use. */
  flameMesh: InstancedMesh | null = null;

  /**
   * Draws a flame rising from each of `at` (world metres) about `size` metres across, as it stands at
   * `seconds`: balls that climb, go from yellow to red, then thin out as dark smoke. The same time
   * gives the same picture.
   */
  drawFlames(at: readonly (readonly [number, number, number])[], size: number, seconds: number): void {
    const count = Math.min(at.length, MAX_FLAMES) * FLAME_PUFFS;
    if (count === 0) {
      if (this.flameMesh) this.flameMesh.visible = false;
      return;
    }
    if (!this.flameMesh) {
      this.flameMesh = new InstancedMesh(new SphereGeometry(1, 10, 8), new MeshBasicNodeMaterial({ transparent: true, opacity: 0.5, depthWrite: false }), MAX_FLAMES * FLAME_PUFFS);
      this.flameMesh.frustumCulled = false;
      this.scene.add(this.flameMesh);
    }
    const mesh = this.flameMesh;
    mesh.visible = true;
    mesh.count = count;
    const [ox, oy, oz] = this.#origin;
    this.#q.identity();
    for (let k = 0; k < count; k++) {
      const p = at[Math.floor(k / FLAME_PUFFS)]!;
      const i = k % FLAME_PUFFS;
      // Every ball loops over 1.6 s, each at its own moment and angle.
      const age = (seconds / 1.6 + i / FLAME_PUFFS) % 1;
      const turn = i * 2.4 + 5 * age;
      const out = size * (0.12 + 0.35 * age);
      this.#p.set(p[0] - ox + out * Math.cos(turn), p[1] - oy + size * 3.2 * age, p[2] - oz + 0.25 * size + out * Math.sin(turn));
      // It swells from the leak, then shrinks away before it starts again.
      const r = size * 0.42 * Math.min(1, 6 * age) * (age < 0.7 ? 0.6 + 0.6 * age : 3.4 * (1 - age));
      this.#s.set(r, 1.3 * r, r);
      mesh.setMatrixAt(k, this.#m.compose(this.#p, this.#q, this.#s));
      if (age < 0.5) this.#c.setRGB(1, 0.85 - 1.3 * age, 0.35 * (1 - 2 * age));
      else this.#c.setRGB(0.95 - 1.7 * (age - 0.5), 0.2 - 0.2 * (age - 0.5), 0.05);
      mesh.setColorAt(k, this.#c);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  /** How far the camera sees, metres: the flight scenes need kilometres, the rest keep the default. */
  setFar(far: number): void {
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
  }

  /** Lays a runway strip (x and z limits, metres) on the ground: a grey band with a dashed white centre line. */
  showRunway(x0: number, x1: number, z0: number, z1: number): void {
    this.#dispose(this.runwayMesh);
    const quads: { x0: number; x1: number; z0: number; z1: number; y: number; rgb: [number, number, number] }[] = [{ x0: 0, x1: x1 - x0, z0: 0, z1: z1 - z0, y: 0.04, rgb: [0.55, 0.56, 0.58] }];
    const mid = (x1 - x0) / 2;
    for (let z = 10; z + 12 < z1 - z0; z += 40) quads.push({ x0: mid - 0.3, x1: mid + 0.3, z0: z, z1: z + 12, y: 0.07, rgb: [0.95, 0.95, 0.92] });
    const positions = new Float32Array(quads.length * 12);
    const colours = new Float32Array(quads.length * 12);
    const indices: number[] = [];
    quads.forEach((q, i) => {
      const corners = [q.x0, q.z0, q.x1, q.z0, q.x1, q.z1, q.x0, q.z1];
      for (let c = 0; c < 4; c++) {
        positions.set([corners[2 * c]!, q.y, corners[2 * c + 1]!], i * 12 + c * 3);
        colours.set(q.rgb, i * 12 + c * 3);
      }
      indices.push(4 * i, 4 * i + 2, 4 * i + 1, 4 * i, 4 * i + 3, 4 * i + 2);
    });
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(positions, 3));
    g.setAttribute('color', new BufferAttribute(colours, 3));
    g.setIndex(indices);
    g.computeVertexNormals();
    this.runwayMesh = new Mesh(g, new MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    this.runwayMesh.userData['corner'] = [x0, z0];
    this.#placeGround();
    this.scene.add(this.runwayMesh);
  }

  /** World positions (64-bit, three per record) into a 32-bit attribute, relative to the render origin. */
  #setRelative(attr: BufferAttribute, world: ArrayLike<number>): void {
    const out = attr.array as Float32Array;
    const [ox, oy, oz] = this.#origin;
    const n = Math.min(out.length, world.length);
    for (let i = 0; i + 2 < n; i += 3) {
      out[i] = world[i]! - ox;
      out[i + 1] = world[i + 1]! - oy;
      out[i + 2] = world[i + 2]! - oz;
    }
  }

  #dispose(m: Mesh | null): void {
    if (!m) return;
    this.scene.remove(m);
    m.geometry.dispose();
  }

  /** The ground, from the same triangles the core uses. */
  showTerrain(t: Terrain): void {
    this.#dispose(this.terrainMesh);
    const { positions, indices } = terrainTriangles(t);
    // Local to the field's corner (the core's triangles, moved): the mesh sits at the corner less the
    // render origin, so the field keeps its cell spacing in 32 bits wherever it is (plan 015, 15.6).
    for (let j = 0; j < t.nz; j++) {
      for (let i = 0; i < t.nx; i++) {
        const k = (i + j * t.nx) * 3;
        positions[k] = i * t.cell;
        positions[k + 2] = j * t.cell;
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(positions, 3));
    g.setIndex(new BufferAttribute(indices, 1));
    // Vertex colours: lower ground darker, so a valley reads as a valley.
    const colours = new Float32Array(t.nx * t.nz * 3);
    for (let i = 0; i < t.nx * t.nz; i++) {
      const h = positions[i * 3 + 1]!;
      const k = Math.max(0, Math.min(1, (h + 5) / 6));
      colours[i * 3] = 0.16 + 0.2 * k;
      colours[i * 3 + 1] = 0.2 + 0.22 * k;
      colours[i * 3 + 2] = 0.17 + 0.14 * k;
    }
    g.setAttribute('color', new BufferAttribute(colours, 3));
    g.computeVertexNormals();
    this.terrainMesh = new Mesh(g, new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1, metalness: 0 }));
    this.terrainMesh.userData['corner'] = [t.x0, t.z0];
    this.#placeGround();
    this.scene.add(this.terrainMesh);
  }

  /** The deform grid as a mesh of its own, coloured by `rgb` (0..1) and darkened where it sits below the untouched ground. */
  showDeform(x0: number, z0: number, n: number, cell: number, rgb: readonly [number, number, number]): void {
    this.#dispose(this.deformMesh);
    const g = new BufferGeometry();
    const pos = new Float32Array(n * n * 3);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const o = (i + j * n) * 3;
        // Local to the grid's corner; the mesh sits at the corner less the render origin, so the cells
        // keep their spacing in 32 bits wherever the grid is.
        pos[o] = i * cell;
        pos[o + 2] = j * cell;
      }
    }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    let w = 0;
    for (let j = 0; j < n - 1; j++) {
      for (let i = 0; i < n - 1; i++) {
        const a = i + j * n;
        idx.set([a, a + n, a + 1, a + 1, a + n, a + n + 1], w);
        w += 6;
      }
    }
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(n * n * 3), 3));
    g.setIndex(new BufferAttribute(idx, 1));
    this.deformMesh = new Mesh(g, new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1, metalness: 0 }));
    this.deformMesh.frustumCulled = false;
    this.deformMesh.userData['rgb'] = rgb;
    this.deformMesh.userData['corner'] = [x0, z0];
    this.#placeGround();
    this.#deformRef = Number.NaN;
    if (this.terrainMesh) this.terrainMesh.visible = false;
    this.scene.add(this.deformMesh);
  }

  /** Uploads the grid's heights (the page calls this only when the grid changed). */
  drawDeform(heights: Float64Array): void {
    const m = this.deformMesh;
    if (!m) return;
    const p = m.geometry.getAttribute('position') as BufferAttribute;
    const c = m.geometry.getAttribute('color') as BufferAttribute;
    const rgb = m.userData['rgb'] as [number, number, number];
    if (Number.isNaN(this.#deformRef)) this.#deformRef = heights[0]!; // a corner, far from any track
    const ref = this.#deformRef;
    for (let i = 0; i < heights.length; i++) {
      const h = heights[i]!;
      p.setY(i, h);
      const dark = 1 - 0.5 * Math.min(1, Math.max(0, (ref - h) / 0.12));
      c.setXYZ(i, rgb[0] * dark, rgb[1] * dark, rgb[2] * dark);
    }
    p.needsUpdate = true;
    c.needsUpdate = true;
    m.geometry.computeVertexNormals();
  }

  /** The water surface: a grid that follows the camera target, its height and normal from the 32-bit formula of `src/water-f32.ts`. */
  showWater(): void {
    this.#dispose(this.waterMesh);
    const geo = new PlaneGeometry(160, 160, 320, 320);
    geo.rotateX(-Math.PI / 2);
    const mat = new MeshStandardNodeMaterial({ color: 0x2f7fa6, roughness: 0.25, metalness: 0.1, transparent: true, opacity: 0.88 });
    const surfN = varyingProperty('vec3', 'surfN');
    const A = this.#waveA;
    const B = this.#waveB;
    const level = this.#seaLevel;
    const centre = this.#waterCentre;
    mat.positionNode = Fn(() => {
      const xf = positionLocal.x.add(centre.x).toVar();
      const zf = positionLocal.z.add(centre.z).toVar();
      const x0 = xf.toVar();
      const z0 = zf.toVar();
      for (let it = 0; it < ITERATIONS; it++) {
        const px = x0.toVar();
        const pz = z0.toVar();
        const a = float(0).toVar();
        const b = float(0).toVar();
        const c = float(0).toVar();
        for (let i = 0; i < MAX_WAVES; i++) {
          const dx = A[i]!.x, dz = A[i]!.y, k = A[i]!.z, amp = A[i]!.w, q = B[i]!.x;
          const th = k.mul(dx.mul(x0).add(dz.mul(z0))).sub(B[i]!.y);
          const s = sin(th);
          const co = cos(th);
          px.subAssign(q.mul(amp).mul(dx).mul(s));
          pz.subAssign(q.mul(amp).mul(dz).mul(s));
          const g = q.mul(k).mul(amp).mul(co);
          a.addAssign(g.mul(dx).mul(dx));
          b.addAssign(g.mul(dx).mul(dz));
          c.addAssign(g.mul(dz).mul(dz));
        }
        const rx = xf.sub(px);
        const rz = zf.sub(pz);
        const jxx = float(1).sub(a);
        const jxz = b.negate();
        const jzz = float(1).sub(c);
        const det = jxx.mul(jzz).sub(jxz.mul(jxz));
        x0.addAssign(jzz.mul(rx).sub(jxz.mul(rz)).div(det));
        z0.addAssign(jxx.mul(rz).sub(jxz.mul(rx)).div(det));
      }
      const height = level.toVar();
      const a = float(0).toVar();
      const b = float(0).toVar();
      const c = float(0).toVar();
      const hx = float(0).toVar();
      const hz = float(0).toVar();
      for (let i = 0; i < MAX_WAVES; i++) {
        const dx = A[i]!.x, dz = A[i]!.y, k = A[i]!.z, amp = A[i]!.w, q = B[i]!.x;
        const th = k.mul(dx.mul(x0).add(dz.mul(z0))).sub(B[i]!.y);
        const s = sin(th);
        const co = cos(th);
        height.addAssign(amp.mul(co));
        const g = q.mul(k).mul(amp).mul(co);
        a.addAssign(g.mul(dx).mul(dx));
        b.addAssign(g.mul(dx).mul(dz));
        c.addAssign(g.mul(dz).mul(dz));
        const ak = amp.mul(k).mul(s);
        hx.addAssign(ak.mul(dx));
        hz.addAssign(ak.mul(dz));
      }
      const ux = float(1).sub(a), uy = hx.negate(), uz = b.negate();
      const wx = b.negate(), wy = hz.negate(), wz = float(1).sub(c);
      const n = vec3(wy.mul(uz).sub(wz.mul(uy)), wz.mul(ux).sub(wx.mul(uz)), wx.mul(uy).sub(wy.mul(ux)));
      surfN.assign(n.div(sqrt(n.dot(n))));
      return vec3(xf, height, zf);
    })();
    mat.normalNode = transformNormalToView(surfN).normalize();
    this.waterMesh = new Mesh(geo, mat);
    this.waterMesh.frustumCulled = false;
    this.waterMesh.renderOrder = 1;
    this.scene.add(this.waterMesh);
  }

  /**
   * Sets the sea for this frame (`packSea` at the drawn step, packed for the stage's render origin) and keeps
   * the grid under the camera target, snapped to its spacing.
   */
  drawWater(sea: PackedSea): void {
    if (!this.waterMesh) return;
    const t = this.controls.target;
    this.#waterCentre.value.set(Math.round(t.x / 0.5) * 0.5, 0, Math.round(t.z / 0.5) * 0.5, 0);
    this.#seaLevel.value = sea.level;
    const w = sea.waves;
    for (let i = 0; i < MAX_WAVES; i++) {
      this.#waveA[i]!.value.set(w[i * 6]!, w[i * 6 + 1]!, w[i * 6 + 2]!, w[i * 6 + 3]!);
      this.#waveB[i]!.value.set(w[i * 6 + 4]!, w[i * 6 + 5]!, 0, 0);
    }
  }

  /** Takes the ground and water extras off the stage (a new scene). */
  clearGround(): void {
    this.#dispose(this.deformMesh);
    this.#dispose(this.waterMesh);
    this.#dispose(this.runwayMesh);
    this.deformMesh = null;
    this.waterMesh = null;
    this.runwayMesh = null;
    this.drawPlume(null);
    this.setFar(400);
    if (this.terrainMesh) this.terrainMesh.visible = true;
  }

  /** One instanced cylinder per beam and one sphere per node, sized for this world. */
  makeInstances(nodes: number, beams: number, nodeRadius: number): void {
    this.#dispose(this.beamMesh);
    this.#dispose(this.bentMesh);
    this.bentMesh = null;
    this.#dispose(this.nodeMesh);
    const cyl = new CylinderGeometry(BEAM_DRAW_RADIUS, BEAM_DRAW_RADIUS, 1, 8, 1);
    this.beamMesh = new InstancedMesh(cyl, new MeshStandardMaterial({ roughness: 0.55, metalness: 0.1 }), beams);
    this.beamMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.beamMesh.frustumCulled = false;
    this.beamMesh.setColorAt(0, new Color(1, 1, 1)); // makes the colour buffer
    this.beamMesh.visible = this.showBeams;
    this.scene.add(this.beamMesh);
    this.nodeMesh = new InstancedMesh(new SphereGeometry(nodeRadius, 12, 8), new MeshStandardMaterial({ color: 0xcfd6e2, roughness: 0.6 }), nodes);
    this.nodeMesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.nodeMesh.frustumCulled = false;
    this.nodeMesh.visible = this.showNodes;
    this.scene.add(this.nodeMesh);
  }

  /** The TSL vertex function of `src/skin.ts` (`shadeVertexF32` is its CPU copy). */
  #skinMaterial(tex: DataTexture): MeshStandardNodeMaterial {
    // Read the vertex's four nodes from the node texture, place the vertex at `Σ wᵢ pᵢ`, and turn
    // its normal by the cofactor of the current edges `eᵢ = pᵢ − p₀`: `m₁ (e₂×e₃) + m₂ (e₃×e₁) + m₃ (e₁×e₂)`.
    const m = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
    const W = int(NODE_TEXTURE_WIDTH);
    const nodeAt = (i: ReturnType<typeof int>) => textureLoad(tex, ivec2(i.mod(W), i.div(W))).xyz;
    const skinNormal = varyingProperty('vec3', 'skinNormal');
    m.positionNode = Fn(() => {
      const idx = attribute('cellNodes', 'vec4');
      const w = attribute('cellWeights', 'vec4');
      const r = attribute('restNormal', 'vec3');
      const p0 = nodeAt(int(idx.x)).toVar();
      const p1 = nodeAt(int(idx.y)).toVar();
      const p2 = nodeAt(int(idx.z)).toVar();
      const p3 = nodeAt(int(idx.w)).toVar();
      const e1 = p1.sub(p0).toVar();
      const e2 = p2.sub(p0).toVar();
      const e3 = p3.sub(p0).toVar();
      skinNormal.assign(cross(e2, e3).mul(r.x).add(cross(e3, e1).mul(r.y)).add(cross(e1, e2).mul(r.z)));
      return p0.mul(w.x).add(p1.mul(w.y)).add(p2.mul(w.z)).add(p3.mul(w.w));
    })();
    m.normalNode = transformNormalToView(skinNormal).normalize();
    return m;
  }

  /** The panels as one mesh, bound to a node texture sized for `nodeCount` nodes. */
  makePanels(set: PanelSet, nodeCount: number): void {
    this.#dispose(this.panelMesh);
    this.nodeTexture?.dispose();
    const rows = nodeTextureRows(nodeCount);
    const tex = new DataTexture(new Float32Array(NODE_TEXTURE_WIDTH * rows * 4), NODE_TEXTURE_WIDTH, rows, RGBAFormat, FloatType);
    tex.minFilter = NearestFilter;
    tex.magFilter = NearestFilter;
    tex.generateMipmaps = false;
    this.nodeTexture = tex;
    const a = skinAttributes(set.binding);
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(Float32Array.from(set.positions), 3));
    g.setAttribute('normal', new BufferAttribute(Float32Array.from(set.normals), 3));
    g.setAttribute('color', new BufferAttribute(set.colours, 3));
    g.setAttribute('cellNodes', new BufferAttribute(a.nodes, 4));
    g.setAttribute('cellWeights', new BufferAttribute(a.weights, 4));
    g.setAttribute('restNormal', new BufferAttribute(a.restNormal, 3));
    g.setIndex(new BufferAttribute(set.indices, 1));
    this.panelMesh = new Mesh(g, this.#skinMaterial(tex));
    this.panelMesh.frustumCulled = false; // the rest-pose bounds say nothing about where the nodes are
    this.panelMesh.visible = this.showPanels;
    this.scene.add(this.panelMesh);
  }

  /** A line layer that holds up to `MAX_BOXES` boxes. */
  #makeLines(rgb: number): LineSegments {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(MAX_BOXES * 24 * 3), 3));
    g.setDrawRange(0, 0);
    const l = new LineSegments(g, new LineBasicMaterial({ color: rgb }));
    l.frustumCulled = false;
    this.scene.add(l);
    return l;
  }

  /**
   * Draws boxes (`minx miny minz maxx maxy maxz` each) into a line layer, making it on first use;
   * an empty list hides it. Returns the layer.
   */
  drawBoxes(layer: 'body' | 'vessel', boxes: Float32Array): void {
    let l = layer === 'body' ? this.bodyLines : this.vesselLines;
    if (!l) {
      l = this.#makeLines(layer === 'body' ? 0xffffff : 0xffd24a);
      if (layer === 'body') this.bodyLines = l;
      else this.vesselLines = l;
    }
    const n = Math.min(MAX_BOXES, Math.floor(boxes.length / 6));
    const a = l.geometry.getAttribute('position') as BufferAttribute;
    const out = a.array as Float32Array;
    let w = 0;
    for (let k = 0; k < n; k++) {
      for (const [c0, c1] of BOX_EDGES) {
        for (const c of [c0, c1]) {
          out[w++] = boxes[6 * k + (c & 1 ? 3 : 0)]!;
          out[w++] = boxes[6 * k + 1 + (c & 2 ? 3 : 0)]!;
          out[w++] = boxes[6 * k + 2 + (c & 4 ? 3 : 0)]!;
        }
      }
    }
    a.needsUpdate = true;
    l.geometry.setDrawRange(0, n * 24);
    l.visible = n > 0;
  }

  /**
   * Draws the lift and drag arrows (plan 006, phase 6.12) as vertex-coloured line segments, making the
   * layer on first use; null or an empty list hides it. Positions and colours are the ArrowLines of plane-page.
   */
  drawArrows(lines: { positions: Float32Array; colours: Float32Array; count: number } | null): void {
    let l = this.arrowLines;
    if (!l) {
      if (lines === null || lines.count === 0) return;
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(MAX_ARROW_SEGMENTS * 6), 3));
      g.setAttribute('color', new BufferAttribute(new Float32Array(MAX_ARROW_SEGMENTS * 6), 3));
      g.setDrawRange(0, 0);
      l = new LineSegments(g, new LineBasicMaterial({ vertexColors: true }));
      l.frustumCulled = false;
      this.scene.add(l);
      this.arrowLines = l;
    }
    const n = lines === null ? 0 : Math.min(MAX_ARROW_SEGMENTS, lines.count);
    if (lines !== null && n > 0) {
      const p = l.geometry.getAttribute('position') as BufferAttribute;
      const c = l.geometry.getAttribute('color') as BufferAttribute;
      (p.array as Float32Array).set(lines.positions.subarray(0, n * 6));
      (c.array as Float32Array).set(lines.colours.subarray(0, n * 6));
      p.needsUpdate = true;
      c.needsUpdate = true;
    }
    l.geometry.setDrawRange(0, n * 2);
    l.visible = n > 0;
  }

  /** Takes the cell attributes of a re-bound panel mesh (a torn seam changes which nodes a copy follows). */
  rebindPanels(a: { nodes: Float32Array; weights: Float32Array; restNormal: Float32Array }): void {
    const g = this.panelMesh?.geometry;
    if (!g) return;
    for (const [name, v] of [['cellNodes', a.nodes], ['cellWeights', a.weights], ['restNormal', a.restNormal]] as const) {
      const attr = g.getAttribute(name) as BufferAttribute;
      (attr.array as Float32Array).set(v);
      attr.needsUpdate = true;
    }
  }

  /** Takes the visual layer's meshes off the stage. */
  clearFx(): void {
    for (const k of ['gapMesh', 'debrisMesh', 'ballMesh', 'dustMesh'] as const) {
      const m = (this as unknown as Record<string, InstancedMesh | null>)[k];
      if (m) this.#dispose(m);
      (this as unknown as Record<string, InstancedMesh | null>)[k] = null;
    }
  }

  /** Hides both outline layers. */
  hideBoxes(): void {
    if (this.bodyLines) this.bodyLines.visible = false;
    if (this.vesselLines) this.vesselLines.visible = false;
  }

  /** Takes the craft's beams, nodes and panels off the stage (the ground stays). */
  clearCraft(): void {
    for (const l of [this.bodyLines, this.vesselLines]) {
      if (l) {
        this.scene.remove(l);
        l.geometry.dispose();
      }
    }
    this.bodyLines = null;
    this.vesselLines = null;
    if (this.arrowLines) {
      this.scene.remove(this.arrowLines);
      this.arrowLines.geometry.dispose();
      this.arrowLines = null;
    }
    this.#dispose(this.bentMesh);
    this.bentMesh = null;
    this.#dispose(this.beamMesh);
    this.#dispose(this.nodeMesh);
    this.#dispose(this.panelMesh);
    this.nodeTexture?.dispose();
    this.beamMesh = null;
    this.nodeMesh = null;
    this.panelMesh = null;
    this.nodeTexture = null;
  }

  /** Shows or hides the three layers as `showBeams`, `showNodes` and `showPanels` say. */
  applyLayers(): void {
    if (this.beamMesh) this.beamMesh.visible = this.showBeams;
    if (this.nodeMesh) this.nodeMesh.visible = this.showNodes;
    if (this.panelMesh) this.panelMesh.visible = this.showPanels;
  }

  /** Uploads the drawn node positions for the panels' vertex function. */
  drawPanels(positions: Float32Array): void {
    if (!this.panelMesh || !this.nodeTexture || !this.panelMesh.visible) return;
    packNodeTexture(positions, this.nodeTexture.image.data as Float32Array);
    this.nodeTexture.needsUpdate = true;
  }

  /**
   * Draws beam `i`, centred at `#p` and turned by `#q`, as half a sine wave between its ends, in
   * colour `#c`. `squash` is the share of its length lost. Returns the next free piece.
   */
  #drawBent(i: number, length: number, squash: number, at: number, beams: number): number {
    let mesh = this.bentMesh;
    if (!mesh) {
      mesh = new InstancedMesh(new CylinderGeometry(BEAM_DRAW_RADIUS, BEAM_DRAW_RADIUS, 1, 8, 1), new MeshStandardMaterial({ roughness: 0.55, metalness: 0.1 }), beams * BEND_PIECES);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.setColorAt(0, new Color(1, 1, 1));
      this.scene.add(mesh);
      this.bentMesh = mesh;
    }
    // A half sine of height h over L is longer than L by about (pi h)^2 / (4 L).
    const built = length / (1 - Math.min(squash, 0.9));
    const h = Math.min(0.5 * built, (2 / Math.PI) * Math.sqrt(length * (built - length)));
    // Each beam bends its own way, the same way every frame.
    const way = i * 2.399963;
    const cx = Math.cos(way), cz = Math.sin(way);
    const dy = length / BEND_PIECES;
    for (let k = 0; k < BEND_PIECES; k++) {
      const a = h * Math.sin((Math.PI * k) / BEND_PIECES), b = h * Math.sin((Math.PI * (k + 1)) / BEND_PIECES);
      const d = b - a;
      const turn = Math.atan2(d, dy);
      // Local frame: along the beam is y, the bend is towards (cx, 0, cz).
      this.#bendAt.set(cx * (a + d / 2), (k + 0.5) * dy - length / 2, cz * (a + d / 2)).applyQuaternion(this.#q).add(this.#p);
      this.#bendQ.setFromAxisAngle(this.#bendAxis.set(cz, 0, -cx), turn).premultiply(this.#q);
      this.#s.set(1, Math.hypot(d, dy) * 1.14, 1);
      mesh.setMatrixAt(at, this.#m.compose(this.#bendAt, this.#bendQ, this.#s));
      mesh.setColorAt(at++, this.#c);
    }
    return at;
  }

  /**
   * Copies a snapshot's beams and flags, with node positions `positions` (blended between steps),
   * into the instance buffers. With `beamRgb` (three bytes per beam, `beamModeColours`) the beams
   * take those colours instead of the stress ones, except a beam bent past yield, which stays its own colour.
   * With `strains` (`World.beamStrains`) a squashed beam is drawn as a curve as long as the beam was
   * built, and a stretched one thinner. Only the picture bends: the beam still acts in a straight line.
   */
  drawSnapshot(s: Snapshot, positions: Float32Array, beamRgb: Uint8Array | null = null, strains: Float32Array | null = null): void {
    const { beamMesh, nodeMesh } = this;
    if (!beamMesh || !nodeMesh) return;
    const { beams, nodeFlags } = s;
    const place = this.#place;
    const n = beams.flags.length;
    let bent = 0;
    for (let i = 0; i < n; i++) {
      const f = beams.flags[i]!;
      if (!(f & BEAM_ALIVE) || f & BEAM_BROKEN) {
        beamMesh.setMatrixAt(i, HIDDEN);
        continue;
      }
      placeBeam(positions, beams.ends[i * 2]!, beams.ends[i * 2 + 1]!, place);
      this.#p.set(place.x, place.y, place.z);
      this.#q.set(place.qx, place.qy, place.qz, place.qw);
      const strain = strains ? strains[i]! : 0;
      const thin = strain > 0 ? 1 / Math.sqrt(1 + strain) : 1;
      this.#s.set(thin, place.length, thin);
      const bend = strain < -BEND_FROM;
      beamMesh.setMatrixAt(i, bend ? HIDDEN : this.#m.compose(this.#p, this.#q, this.#s));
      const [r, g, b] =
        beamRgb !== null
          ? f & BEAM_YIELDED
            ? YIELDED_RGB
            : [beamRgb[3 * i]!, beamRgb[3 * i + 1]!, beamRgb[3 * i + 2]!]
          : !this.stressColours
            ? PLAIN_RGB
            : f & BEAM_YIELDED
              ? YIELDED_RGB
              : stressRgb(beams.ratio[i]!);
      beamMesh.setColorAt(i, this.#c.setRGB(r / 255, g / 255, b / 255));
      if (bend) bent = this.#drawBent(i, place.length, -strain - BEND_FROM, bent, n);
    }
    if (this.bentMesh) {
      this.bentMesh.count = bent;
      this.bentMesh.visible = beamMesh.visible && bent > 0;
      this.bentMesh.instanceMatrix.needsUpdate = true;
      if (this.bentMesh.instanceColor) this.bentMesh.instanceColor.needsUpdate = true;
    }
    beamMesh.instanceMatrix.needsUpdate = true;
    if (beamMesh.instanceColor) beamMesh.instanceColor.needsUpdate = true;
    if (nodeMesh.visible) {
      for (let i = 0; i < nodeFlags.length; i++) {
        if (!(nodeFlags[i]! & 1)) {
          nodeMesh.setMatrixAt(i, HIDDEN);
          continue;
        }
        this.#m.makeTranslation(positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!);
        nodeMesh.setMatrixAt(i, this.#m);
      }
      nodeMesh.instanceMatrix.needsUpdate = true;
    }
  }
}
