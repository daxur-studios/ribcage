/**
 * Purpose: draws a CloudCrash, a unit to 100 m: the bags as smooth lanterns, the deck with its runway, hull and domes, and Venus' sky.
 * Value: a bag gapes exactly where a live seam broke, and hangs as limp as its joints do.
 * Notes: domes, houses, markings, clouds, spray and the swell of fabric between ribs are drawing only.
 */
import * as T from 'three/webgpu';
import { attribute, texture, uv, vec2 } from 'three/tsl';
import { BAYS, DECK, GORES, type CloudCrash } from '../src/cloud-crash.ts';
import { scatter } from '../src/mega-crash.ts';
import { Dust, Panels, canvas, createGirderMesh, disposeGroup, updateGirders } from './wreck-view.ts';
import { PlaneView } from './plane-view.ts';

const UNIT = 0.01;
/** Where the deck is drawn: near the middle of the page's shadows. */
export const LIFTED = 4;
/** Pieces of fabric between two ribs, and between two rings. */
const ROUND = 6, UP = 4;
/** Lobes between two ribs, and how far they swell out, as a share of the width there. */
const LOBES = 2, SWELL = 0.045;
/** Cloud tops under the deck, and the side of one square of clouds, units. */
const CLOUDS = 7, TILE = 44, TILES = 5, HEAPS = 80, KINDS = 4;

type Four = readonly [number, number, number, number];
/** Something on the deck: bay, strip (0 port, 2 starboard), and where in that cell, 0 to 1. */
interface Spot { cell: Four; u: number; v: number; turn: number; size: T.Vector3 }

const HORIZON = 0xf2d6a2;

function sky(): T.Mesh {
  const paint = canvas(4, 512, g => {
    const fade = g.createLinearGradient(0, 0, 0, 512);
    for (const [at, colour] of [[0, '#7fa3b8'], [0.25, '#b9c4b8'], [0.42, '#ecd9ae'], [0.5, '#f2d6a2'], [1, '#d9a860']] as const) fade.addColorStop(at, colour);
    g.fillStyle = fade;
    g.fillRect(0, 0, 4, 512);
  });
  const dome = new T.Mesh(new T.SphereGeometry(400, 24, 32), new T.MeshBasicMaterial({ map: paint, side: T.BackSide, fog: false, depthWrite: false }));
  dome.renderOrder = -1;
  return dome;
}

/** `KINDS` heaps of cloud side by side, lit from above, each fading out at its foot. */
function heaps(): T.CanvasTexture {
  const size = 512;
  return canvas(size * KINDS, size, g => {
    for (let kind = 0; kind < KINDS; kind++) {
      const pick = (n: number): number => scatter(kind * 1000 + n), lumps = Array.from({ length: 95 }, (_, k) => {
        const x = 2 * pick(k * 4) - 1, high = (1 - x * x) * (0.55 + 0.45 * Math.sin(3 * x + 2 * kind) ** 2), up = high * Math.sqrt(pick(k * 4 + 1));
        return { x: size * (kind + 0.5 + 0.34 * x), y: size * (0.72 - 0.42 * up), r: size * (0.05 + 0.075 * pick(k * 4 + 2)), up };
      });
      // The farthest and highest first, so nearer lumps stand out against them.
      for (const { x, y, r, up } of lumps.sort((a, b) => a.y - b.y)) {
        const ball = g.createRadialGradient(x - r * 0.25, y - r * 0.45, r * 0.1, x, y, r), light = 0.25 + 0.75 * up, tone = (l: number, a: number): string => `rgb(${255 * Math.min(1, 0.66 + 0.34 * l)} ${255 * Math.min(1, 0.42 + 0.5 * l)} ${255 * Math.min(1, 0.2 + 0.58 * l)} / ${a})`;
        ball.addColorStop(0, tone(light + 0.25, 0.95)); ball.addColorStop(0.55, tone(light, 0.85)); ball.addColorStop(0.85, tone(light - 0.2, 0.4)); ball.addColorStop(1, tone(light - 0.25, 0));
        g.fillStyle = ball;
        g.fillRect(x - r, y - r, 2 * r, 2 * r);
      }
    }
    g.globalCompositeOperation = 'destination-out';
    const foot = g.createLinearGradient(0, size * 0.58, 0, size * 0.84);
    foot.addColorStop(0, 'rgb(0 0 0 / 0)'); foot.addColorStop(1, 'rgb(0 0 0 / 1)');
    g.fillStyle = foot;
    g.fillRect(0, size * 0.58, size * KINDS, size * 0.42);
  });
}

/** Cloud tops: heaps facing the camera, drawn far to near. One square of them repeats, so the base can drift for ever. */
class Clouds {
  readonly group = new T.Group();
  readonly #field: T.InstancedMesh;
  /** Per heap drawn: which picture, and how solid. */
  readonly #kind = new Float32Array(HEAPS * TILES * TILES * 2);
  readonly #eye = new T.Vector3(Infinity);
  readonly #turned = new T.Quaternion();

  constructor() {
    const quad = new T.PlaneGeometry(1, 1);
    quad.setAttribute('kind', new T.InstancedBufferAttribute(this.#kind, 2).setUsage(T.DynamicDrawUsage));
    const cloud = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide }), at = uv(), kind = attribute<'vec2'>('kind', 'vec2'), look = texture(heaps(), vec2(at.x.add(kind.x).div(KINDS), at.y));
    cloud.colorNode = look.rgb;
    cloud.opacityNode = look.a.mul(kind.y);
    this.#field = new T.InstancedMesh(quad, cloud, this.#kind.length / 2);
    this.#field.frustumCulled = false;
    this.#field.renderOrder = 1;
    const floor = new T.Mesh(new T.PlaneGeometry(700, 700).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({ color: 0xc98f4e }));
    floor.position.y = -3;
    this.group.add(floor, this.#field);
  }

  /** `eye`: the camera, in units from the middle of the cloud tops. */
  update(eye: T.Vector3, turned: T.Quaternion): void {
    if (eye.distanceToSquared(this.#eye) < 0.04 && Math.abs(turned.dot(this.#turned)) > 0.99999) return;
    this.#eye.copy(eye); this.#turned.copy(turned);
    const m = new T.Matrix4(), size = new T.Vector3(), at = new T.Vector3(), high = eye.y + CLOUDS - DECK * UNIT, x0 = Math.round(eye.x / TILE), z0 = Math.round(eye.z / TILE), all: { x: number; z: number; q: number; far: number }[] = [];
    for (let i = 0; i < TILES; i++) for (let j = 0; j < TILES; j++) for (let q = 0; q < HEAPS; q++) {
      const x = (x0 + i - (TILES - 1) / 2 + scatter(q * 5) - 0.5) * TILE, z = (z0 + j - (TILES - 1) / 2 + scatter(q * 5 + 1) - 0.5) * TILE;
      all.push({ x, z, q, far: (x - eye.x) ** 2 + (z - eye.z) ** 2 });
    }
    all.sort((a, b) => b.far - a.far).forEach(({ x, z, q, far }, k) => {
      const wide = 7 + 9 * scatter(q * 5 + 2) ** 2;
      this.#kind[k * 2] = Math.floor(KINDS * scatter(q * 5 + 3));
      // One right before the camera would hide everything.
      this.#kind[k * 2 + 1] = Math.max(0.05, Math.min(1, (Math.sqrt(far + high * high) - 4) / 6));
      this.#field.setMatrixAt(k, m.compose(at.set(x, 0.16 * wide - 0.7, z), turned, size.set(scatter(q * 5 + 4) < 0.5 ? -wide : wide, 0.75 * wide, 1)));
    });
    this.#field.instanceMatrix.needsUpdate = true;
    (this.#field.geometry.getAttribute('kind') as T.InstancedBufferAttribute).needsUpdate = true;
  }
}

/** Bag fabric: one gore wide, bottom to top. */
function fabric(glow: boolean): T.CanvasTexture {
  return canvas(128, 512, g => {
    if (glow) {
      const light = g.createLinearGradient(0, 512, 0, 0);
      light.addColorStop(0, '#ff9a3c'); light.addColorStop(0.35, '#a34f1c'); light.addColorStop(0.8, '#1c0d06'); light.addColorStop(1, '#000');
      g.fillStyle = light; g.fillRect(0, 0, 128, 512);
      return;
    }
    const body = g.createLinearGradient(0, 0, 0, 512);
    for (const [at, colour] of [[0, '#1f3a5f'], [0.17, '#27507c'], [0.175, '#e8b24a'], [0.2, '#e8b24a'], [0.205, '#fbf6ea'], [0.6, '#f6ead2'], [0.8, '#f0c078'], [1, '#d9742f']] as const) body.addColorStop(at, colour);
    g.fillStyle = body; g.fillRect(0, 0, 128, 512);
    g.fillStyle = '#0000001c';
    for (let y = 0; y < 512; y += 32) g.fillRect(0, y, 128, 1);
    for (const x of [0, 62, 125]) { g.fillStyle = '#6e5a44'; g.fillRect(x, 0, 3, 512); }
  });
}

const flat = (paint: (g: CanvasRenderingContext2D) => void): T.CanvasTexture => canvas(64, 64, paint);
const box = (g: CanvasRenderingContext2D, c: string, x: number, y: number, w: number, h: number): void => { g.fillStyle = c; g.fillRect(x, y, w, h); };

export class CloudView {
  readonly group = new T.Group();
  readonly #bags: T.Mesh<T.BufferGeometry>;
  readonly #rows: number;
  /** Per piece of fabric: the ribs either side, whose tearing opens it, or -1. */
  readonly #seams: Int32Array;
  readonly #index: Uint32Array;
  #torn = 0;
  readonly #plates: Panels[] = [];
  readonly #marks: { cell: Four; box: [number, number, number, number] }[] = [];
  readonly #paint: T.Mesh<T.BufferGeometry>;
  readonly #things: { mesh: T.InstancedMesh; spots: Spot[] }[] = [];
  /** Pieces of deck pulled out of shape: what stood on them has gone. */
  readonly #lost = new Set<Four>();
  readonly #girders: T.InstancedMesh;
  readonly #plane: PlaneView;
  readonly #spray = new Dust(UNIT, 3, [1.5, 1.6, 1.7]);
  readonly #gas = new Dust(UNIT, 14, [1, 0.97, 0.9]);
  readonly #sky = sky();
  readonly #clouds = new Clouds();
  #air: { background: T.Scene['background']; fog: T.Scene['fog'] } | null = null;
  #seed = 1;
  /** Joints of the deck, and those beside a beam that broke: the frame under the deck shows only there. */
  readonly #floor: Set<number>;
  readonly #bare = new Set<number>();
  /** Shows every beam by its load instead of fabric and plating. */
  structure = false;

  constructor(sim: CloudCrash) {
    const { frames, hung, part } = sim.hull;
    this.#floor = new Set(frames.flatMap(f => f.deck));
    this.#plane = new PlaneView(sim.plane, sim.plane.joint, UNIT);
    this.group.add(this.#plane.group);
    this.group.position.y = LIFTED - DECK * UNIT;

    const levels = hung[0]!.rings.length + 1, rows = this.#rows = levels * UP + 1, round = GORES * ROUND + 1, count = hung.length * rows * round;
    const shape = new T.BufferGeometry(), uv = new Float32Array(count * 2), index: number[] = [], seams: number[] = [];
    hung.forEach(({ ribs }, b) => {
      for (let r = 0; r < rows; r++) for (let q = 0; q < round; q++) uv.set([q / ROUND, r / (rows - 1)], (b * rows * round + r * round + q) * 2);
      for (let r = 0; r + 1 < rows; r++) for (let q = 0; q + 1 < round; q++) {
        const o = b * rows * round + r * round + q;
        index.push(o, o + round, o + 1, o + 1, o + round, o + round + 1);
        // Ribs are listed from the top down, rows from the bottom up.
        const row = ribs[levels - 1 - Math.floor(r / UP)]!, g = Math.floor(q / ROUND), inside = q % ROUND;
        seams.push(inside === 0 ? row[g]! : inside === ROUND - 1 ? row[(g + 1) % GORES]! : -1);
      }
    });
    shape.setAttribute('position', new T.BufferAttribute(new Float32Array(count * 3), 3).setUsage(T.DynamicDrawUsage));
    shape.setAttribute('normal', new T.BufferAttribute(new Float32Array(count * 3), 3).setUsage(T.DynamicDrawUsage));
    shape.setAttribute('uv', new T.BufferAttribute(uv, 2));
    this.#index = new Uint32Array(index);
    this.#seams = Int32Array.from(seams);
    shape.setIndex(new T.BufferAttribute(this.#index.slice(), 1).setUsage(T.DynamicDrawUsage));
    this.#bags = new T.Mesh(shape, new T.MeshStandardMaterial({ map: fabric(false), emissiveMap: fabric(true), emissive: 0xffffff, emissiveIntensity: 0.8, side: T.DoubleSide, roughness: 0.45 }));
    this.#bags.frustumCulled = false;
    this.#bags.castShadow = this.#bags.receiveShadow = true;

    const strip = (at: (i: number) => [number, number], bays = Array.from({ length: BAYS }, (_, i) => i)): Four[] => bays.map(i => { const [a, d] = at(i), [b, c] = at(i + 1); return [a, b, c, d]; });
    const port = strip(i => [frames[i]!.deck[0], frames[i]!.deck[1]]), runway = strip(i => [frames[i]!.deck[1], frames[i]!.deck[2]]), starboard = strip(i => [frames[i]!.deck[2], frames[i]!.deck[3]]);
    const hull = [0, 1].flatMap(s => strip(i => [frames[i]!.keel[s]!, frames[i]!.deck[s * 3]!])), keel = strip(i => [frames[i]!.keel[0], frames[i]!.keel[1]]);
    const wings = [0, 1].flatMap(s => strip(i => [frames[i]!.deck[s * 3]!, frames[i]!.rail[s]!], [2, 5, 6, 9]));
    const ends = [0, BAYS].flatMap((i): Four[] => { const { deck: d, keel: k } = frames[i]!; return [[k[0], k[1], d[2], d[1]], [k[0], d[1], d[0], k[0]], [k[1], d[3], d[2], k[1]]]; });
    const plate = (cells: Four[], fine: number, map: T.Texture, more: T.MeshStandardMaterialParameters = {}): void => { this.#plates.push(new Panels(sim, cells, fine, UNIT, new T.MeshStandardMaterial({ map, side: T.DoubleSide, flatShading: true, roughness: 0.7, ...more }), 0.25)); };
    plate([...port, ...starboard], 4, flat(g => { box(g, '#c9c3b4', 0, 0, 64, 64); box(g, '#b3ad9e', 0, 0, 64, 2); box(g, '#b3ad9e', 0, 0, 2, 64); }));
    plate(runway, 4, flat(g => { box(g, '#3b3f45', 0, 0, 64, 64); for (let k = 0; k < 60; k++) box(g, `rgb(${50 + 20 * scatter(k)} ${54 + 20 * scatter(k)} ${60 + 20 * scatter(k)})`, 64 * scatter(k + 60), 64 * scatter(k + 120), 6, 3); }));
    const lit = (on: boolean) => flat(g => { box(g, on ? '#000' : '#e9e3d4', 0, 0, 64, 64); if (!on) box(g, '#c4bca9', 0, 0, 64, 2); for (const y of [18, 44]) for (let x = 5; x < 64; x += 12) box(g, on ? (scatter(x + y * 7) < 0.7 ? '#ffc56b' : '#201408') : '#40505e', x, y, 7, 7); });
    plate([...hull, ...ends], 3, lit(false), { emissiveMap: lit(true), emissive: 0xffffff, emissiveIntensity: 0.9 });
    plate(keel, 4, flat(g => { box(g, '#9c8f78', 0, 0, 64, 64); box(g, '#7f7460', 0, 0, 64, 3); }));
    plate(wings, 5, flat(g => { box(g, '#c8ccd2', 0, 0, 64, 64); for (let x = 2; x < 64; x += 16) for (let y = 2; y < 64; y += 16) box(g, '#1c3a63', x, y, 13, 13); }), { roughness: 0.25, metalness: 0.4 });

    // Runway markings and lights: flat boxes just over the deck.
    const tint: number[] = [], mark = (cell: Four, u: number, v: number, w: number, h: number, colour: T.Color): void => { this.#marks.push({ cell, box: [u, v, u + w, v + h] }); for (let k = 0; k < 4; k++) tint.push(colour.r, colour.g, colour.b); };
    const white = new T.Color(0xf4f4ee), lamp = new T.Color(3, 2.1, 0.9), red = new T.Color(3, 0.4, 0.3), green = new T.Color(0.5, 3, 0.9);
    runway.forEach((cell, i) => {
      if (i > 0 && i < BAYS - 1) for (const u of [0.06, 0.56]) mark(cell, u, 0.485, 0.3, 0.03, white);
      else for (let k = 0; k < 10; k++) if (k !== 4 && k !== 5) mark(cell, i ? 0.35 : 0.15, 0.07 + k * 0.09, 0.5, 0.045, white);
      for (const v of [0.02, 0.965]) mark(cell, 0, v, 1, 0.012, white);
      for (let k = 0; k < 4; k++) for (const v of [-0.02, 1]) mark(cell, k / 4 + 0.1, v, 0.02, 0.025, lamp);
      if (i === 0 || i === BAYS - 1) for (let k = 0; k < 12; k++) mark(cell, i ? 0.97 : 0.01, k / 12 + 0.03, 0.02, 0.03, i ? red : green);
    });
    const paint = new T.BufferGeometry();
    paint.setAttribute('position', new T.BufferAttribute(new Float32Array(this.#marks.length * 12), 3).setUsage(T.DynamicDrawUsage));
    paint.setAttribute('color', new T.BufferAttribute(new Float32Array(tint), 3));
    paint.setIndex(this.#marks.flatMap((_, k) => [0, 1, 2, 0, 2, 3].map(q => k * 4 + q)));
    this.#paint = new T.Mesh(paint, new T.MeshBasicMaterial({ vertexColors: true, side: T.DoubleSide }));
    this.#paint.frustumCulled = false;

    // What stands on the deck. Bays alternate between domes, houses and hangars.
    const kinds: Record<'glass' | 'frame' | 'green' | 'tree' | 'house' | 'hangar' | 'tower' | 'cab', Spot[]> = { glass: [], frame: [], green: [], tree: [], house: [], hangar: [], tower: [], cab: [] };
    const put = (kind: keyof typeof kinds, cell: Four, u: number, v: number, x: number, y: number, z: number, turn = 0): void => { kinds[kind].push({ cell, u, v, turn, size: new T.Vector3(x, y, z).multiplyScalar(UNIT) }); };
    [port, starboard].forEach((cells, s) => cells.forEach((cell, i) => {
      const kind = (i + 2 * s) % 4, out = s ? 0.55 : 0.45;
      if (kind === 0 || kind === 2) {
        const r = kind ? 14 : 17.5;
        put('glass', cell, 0.5, out, r, r * 0.85, r); put('frame', cell, 0.5, out, r * 1.01, r * 0.86, r * 1.01); put('green', cell, 0.5, out, r * 0.95, 1.2, r * 0.95);
        for (let k = 0; k < 14; k++) { const a = 6.28 * scatter(i * 50 + s * 700 + k), d = r * 0.62 * Math.sqrt(scatter(i * 50 + s * 700 + k + 20)), h = 1.6 + 2 * scatter(k + i); put('tree', cell, 0.5 + d * Math.cos(a) / 50, out + d * Math.sin(a) / 40, h * 0.7, h, h * 0.7); }
      } else if (kind === 1) for (let a = 0; a < 4; a++) for (let b = 0; b < 3; b++) {
        const n = i * 40 + s * 500 + a * 3 + b;
        if (scatter(n) < 0.85) put('house', cell, 0.14 + a * 0.24, (s ? 0.28 : 0.12) + b * 0.3, 8, 6 + 15 * scatter(n + 9) ** 2, 8);
      } else for (const u of [0.27, 0.73]) put('hangar', cell, u, s ? 0.45 : 0.55, 10, 9, 13);
    }));
    put('tower', starboard[6]!, 0.5, 0.18, 2.5, 34, 2.5); put('cab', starboard[6]!, 0.5, 0.18, 5.5, 5, 5.5);
    const make = (spots: Spot[], g: T.BufferGeometry, more: T.MeshStandardMaterialParameters): void => {
      const mesh = new T.InstancedMesh(g, new T.MeshStandardMaterial(more), spots.length);
      mesh.frustumCulled = false;
      mesh.castShadow = !more.transparent;
      mesh.receiveShadow = true;
      this.#things.push({ mesh, spots });
    };
    make(kinds.green, new T.CylinderGeometry(1, 1, 1, 28).translate(0, 0.5, 0), { color: 0x5d8a45, roughness: 1 });
    make(kinds.tree, new T.IcosahedronGeometry(1, 1).translate(0, 1.2, 0), { color: 0x3f7a3a, roughness: 1, flatShading: true });
    make(kinds.glass, new T.SphereGeometry(1, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2), { color: 0xcdeefb, roughness: 0.08, metalness: 0.2, transparent: true, opacity: 0.3, flatShading: true });
    make(kinds.frame, new T.SphereGeometry(1, 14, 5, 0, Math.PI * 2, 0, Math.PI / 2), { color: 0xffffff, wireframe: true });
    make(kinds.house, new T.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), { map: lit(false), emissiveMap: lit(true), emissive: 0xffffff, emissiveIntensity: 0.8, roughness: 0.6 });
    make(kinds.hangar, new T.CylinderGeometry(1, 1, 2, 24, 1, false, -Math.PI / 2, Math.PI).rotateX(-Math.PI / 2), { color: 0xd9742f, roughness: 0.5, side: T.DoubleSide });
    make(kinds.tower, new T.CylinderGeometry(0.8, 1, 1, 12).translate(0, 0.5, 0), { color: 0xefe9da, roughness: 0.6 });
    make(kinds.cab, new T.CylinderGeometry(1, 0.75, 1, 12).translate(0, 6.8, 0), { color: 0x2b4a63, roughness: 0.15, metalness: 0.4 });

    this.#girders = createGirderMesh(part.length);
    this.group.add(this.#bags, ...this.#plates.map(p => p.mesh), this.#paint, ...this.#things.map(t => t.mesh), this.#girders, this.#spray.mesh, this.#gas.mesh);
    this.#clouds.group.position.y = DECK * UNIT - CLOUDS;
    this.group.add(this.#clouds.group, this.#sky);
  }

  #random = (): number => scatter(this.#seed++);

  /** Lets plating go, and shows ballast and gas leaving. Call after every step. */
  sample(sim: CloudCrash): void {
    for (const p of this.#plates) p.sample(sim);
    const { hung, frames, beams } = sim.hull, p = sim.pos, r = this.#random;
    hung.forEach(({ frame, side, ribs }, i) => {
      if (sim.shedding[i]! > 0) for (let k = 0; k < 3; k++) {
        const n = frames[frame]!.rail[side] * 3;
        this.#spray.emit(p[n]! + 4 * (r() - 0.5), p[n + 1]! - 4 - 3 * r(), p[n + 2]! + 4 * (r() - 0.5), 3 * (r() - 0.5), -55 - 10 * r(), 3 * (r() - 0.5), 1.8, 3.5, false);
      }
      if (sim.bags.open[i]! > 0 && sim.bags.gas[i]! > 0) for (const { bag, gore, row } of sim.holes) if (bag === i && r() < 0.5) {
        const all = [[sim.hull.hung[i]!.bottom], ...sim.hull.hung[i]!.rings, [sim.hull.hung[i]!.top]], [low, high] = [all[row]!, all[row + 1]!], a = low[(gore + (r() < 0.5 ? 0 : 1)) % low.length]!, c = high[(gore + (r() < 0.5 ? 0 : 1)) % high.length]!, t = r();
        this.#gas.emit(p[a * 3]! * t + p[c * 3]! * (1 - t), p[a * 3 + 1]! * t + p[c * 3 + 1]! * (1 - t), p[a * 3 + 2]! * t + p[c * 3 + 2]! * (1 - t), 10 * (r() - 0.5), 14 + 10 * r(), 10 * (r() - 0.5), 4, 1.5 + r(), false);
      }
      if (sim.bags.open[i]! > 0 && sim.bags.gas[i]! > 0 && sim.bags.filled[i]! > 0.12 * sim.bags.volume[i]!) for (const k of ribs[0]!) if (sim.broken[k] && r() < 0.6) {
        const { a, b } = beams[k]!, t = r();
        this.#gas.emit(p[a * 3]! * t + p[b * 3]! * (1 - t), p[a * 3 + 1]! * t + p[b * 3 + 1]! * (1 - t), p[a * 3 + 2]! * t + p[b * 3 + 2]! * (1 - t), 10 * (r() - 0.5), 30 + 20 * r(), 10 * (r() - 0.5), 5, 1.5 + r(), false);
      }
    });
    for (const k of sim.fresh) if (sim.hull.part[k] !== 'fabric' && sim.hull.part[k] !== 'plane') {
      const { a, b } = beams[k]!;
      this.#bare.add(a).add(b);
      if (r() > 0.6) continue;
      for (let q = 0; q < 2; q++) this.#gas.emit((p[a * 3]! + p[b * 3]!) / 2, (p[a * 3 + 1]! + p[b * 3 + 1]!) / 2, (p[a * 3 + 2]! + p[b * 3 + 2]!) / 2, 12 * (r() - 0.5), 8 * (r() - 0.5), 12 * (r() - 0.5), 4, 1 + r(), q === 0);
    }
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: CloudCrash, camera: T.Camera, dt: number): void {
    this.#fabric(sim);
    for (const p of this.#plates) p.update(sim, dt);
    this.#deck(sim);
    const { part, beams } = sim.hull, under = (k: number): boolean => { const { a, b } = beams[k]!; return this.#floor.has(a) && this.#floor.has(b) && !(this.#bare.has(a) && this.#bare.has(b)); };
    updateGirders(this.#girders, sim, UNIT, this.structure, k => {
      const kind = part[k]!;
      if (this.structure) return kind === 'plane' ? (sim.present ? [0.004, 0] : null) : [kind === 'cable' ? 0.008 : kind === 'fabric' ? 0.006 : 0.02, 0];
      if (kind === 'plane') return sim.present && sim.plane.part[k - sim.plane.beam] === 'leg' ? [0.003, 0x55585c] : null;
      if (under(k)) return null;
      return kind === 'cable' ? [0.007, 0x4a4238] : kind === 'fabric' ? null : kind === 'arm' ? [0.03, 0xe0d8c6] : [0.018, 0x8b8272];
    });
    for (const m of [this.#bags, this.#paint, ...this.#plates.map(q => q.mesh), ...this.#things.map(t => t.mesh)]) m.visible = !this.structure;
    this.#plane.update(sim.shown, sim.present && !this.structure, Math.abs(sim.pilot?.throttle ?? 0), dt);
    this.#spray.update(camera, dt);
    this.#gas.update(camera, dt);
    // The sky goes along; the clouds stay, repeating.
    const at = this.group.worldToLocal(camera.position.clone());
    this.#sky.position.copy(at);
    this.#clouds.update(at, camera.quaternion);
    const scene = this.group.parent as T.Scene | null;
    if (scene && !this.#air) {
      this.#air = { background: scene.background, fog: scene.fog };
      scene.fog = new T.Fog(new T.Color(HORIZON), 14, 85);
    }
  }

  /** A smooth surface through the joints of each bag, swollen between the ribs while it is full. */
  #fabric(sim: CloudCrash): void {
    const p = sim.shown, geometry = this.#bags.geometry, at = geometry.getAttribute('position') as T.BufferAttribute, out = at.array as Float32Array;
    const round = GORES * ROUND + 1, rows = this.#rows, level = new Float64Array(3 * round);
    let o = 0;
    sim.hull.hung.forEach(({ bottom, rings, top }, b) => {
      const full = Math.max(0, Math.min(1, 5 * sim.bags.filled[b]! / sim.bags.volume[b]! - 4)), last = rings.length;
      const joint = (l: number, g: number): number => l < 0 ? rings[0]![(g + GORES / 2) % GORES]! : l === 0 ? bottom : l > last + 1 ? rings[last - 1]![(g + GORES / 2) % GORES]! : l === last + 1 ? top : rings[l - 1]![g]!;
      for (let r = 0; r < rows; r++) {
        const l = Math.min(last, Math.floor(r / UP)), t = r / UP - l, w = spline(t);
        for (let g = 0; g < GORES; g++) for (let k = 0; k < 3; k++) {
          let v = 0;
          for (let q = 0; q < 4; q++) v += w[q]! * p[joint(l + q - 1, g) * 3 + k]!;
          level[g * 3 + k] = v;
        }
        let mx = 0, my = 0, mz = 0;
        for (let g = 0; g < GORES; g++) { mx += level[g * 3]! / GORES; my += level[g * 3 + 1]! / GORES; mz += level[g * 3 + 2]! / GORES; }
        for (let q = 0; q < round; q++) {
          const g = Math.floor(q / ROUND) % GORES, s = (q % ROUND) / ROUND, e = spline(s), grow = 1 + full * SWELL * Math.abs(Math.sin(LOBES * Math.PI * s));
          for (let k = 0; k < 3; k++) {
            let v = 0;
            for (let c = 0; c < 4; c++) v += e[c]! * level[((g + c - 1 + GORES) % GORES) * 3 + k]!;
            const mid = k === 0 ? mx : k === 1 ? my : mz;
            out[o++] = UNIT * (mid + (v - mid) * grow);
          }
        }
      }
    });
    at.needsUpdate = true;
    geometry.computeVertexNormals();
    // The first and last ribs of a bag are the same rib: share their normals.
    const n = geometry.getAttribute('normal') as T.BufferAttribute;
    for (let i = 0; i < n.count; i += round) {
      const x = n.getX(i) + n.getX(i + round - 1), y = n.getY(i) + n.getY(i + round - 1), z = n.getZ(i) + n.getZ(i + round - 1), len = Math.hypot(x, y, z) || 1;
      n.setXYZ(i, x / len, y / len, z / len); n.setXYZ(i + round - 1, x / len, y / len, z / len);
    }
    if (sim.brokenCount !== this.#torn) {
      this.#torn = sim.brokenCount;
      const index = geometry.getIndex()!, now = index.array as Uint32Array;
      this.#seams.forEach((k, piece) => { if (k >= 0 && sim.broken[k]) now.fill(0, piece * 6, piece * 6 + 6); });
      const wide = GORES * ROUND;
      for (const { bag, gore, row } of sim.holes) for (let u = 0; u < UP; u++) for (let q = 0; q < ROUND; q++) {
        const edge = (u === 0 || u === UP - 1 ? 1 : 0) + (q === 0 || q === ROUND - 1 ? 1 : 0), piece = (bag * (rows - 1) + row * UP + u) * wide + gore * ROUND + q;
        if (scatter(piece) > 0.45 * edge) now.fill(0, piece * 6, piece * 6 + 6);
      }
      index.needsUpdate = true;
    }
  }

  /** Markings and buildings, set square on the piece of deck they stand on. */
  #deck(sim: CloudCrash): void {
    const far = (o: Float64Array, a: number, b: number): number => Math.hypot(o[a * 3]! - o[b * 3]!, o[a * 3 + 1]! - o[b * 3 + 1]!, o[a * 3 + 2]! - o[b * 3 + 2]!);
    if (sim.brokenCount) for (const cell of new Set([...this.#marks, ...this.#things.flatMap(t => t.spots)].map(t => t.cell))) {
      const [a, b, c, d] = cell;
      if (!this.#lost.has(cell) && ([[a, b], [b, c], [c, d], [d, a], [a, c], [b, d]] as const).some(([i, j]) => Math.abs(far(sim.pos, i, j) / far(sim.hull.nodes, i, j) - 1) > 0.12)) this.#lost.add(cell);
    }
    const p = sim.shown, at = this.#paint.geometry.getAttribute('position') as T.BufferAttribute, out = at.array as Float32Array;
    const point = ([a, b, c, d]: Four, u: number, v: number, to: T.Vector3): T.Vector3 => {
      const m = (k: number): number => (1 - v) * (p[a * 3 + k]! * (1 - u) + p[b * 3 + k]! * u) + v * (p[d * 3 + k]! * (1 - u) + p[c * 3 + k]! * u);
      return to.set(m(0), m(1), m(2)).multiplyScalar(UNIT);
    };
    const v = new T.Vector3(), x = new T.Vector3(), y = new T.Vector3(), z = new T.Vector3(), m = new T.Matrix4(), axes = new Map<Four, T.Matrix4>();
    const square = (cell: Four): T.Matrix4 => {
      let there = axes.get(cell);
      if (!there) {
        point(cell, 1, 0.5, x).sub(point(cell, 0, 0.5, v)).normalize();
        point(cell, 0.5, 1, z).sub(point(cell, 0.5, 0, v)).normalize();
        y.crossVectors(z, x).normalize(); z.crossVectors(x, y);
        axes.set(cell, there = new T.Matrix4().makeBasis(x, y, z));
      }
      return there;
    };
    this.#marks.forEach(({ cell, box: [u0, v0, u1, v1] }, k) => {
      if (this.#lost.has(cell)) { out.fill(0, k * 12, k * 12 + 12); return; }
      y.setFromMatrixColumn(square(cell), 1).multiplyScalar(0.004);
      [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].forEach(([a, b], q) => point(cell, a!, b!, v).add(y).toArray(out, k * 12 + q * 3));
    });
    at.needsUpdate = true;
    for (const { mesh, spots } of this.#things) {
      spots.forEach(({ cell, u, v: across, size }, k) => { if (this.#lost.has(cell)) m.makeScale(0, 0, 0); else m.copy(square(cell)).scale(size).setPosition(point(cell, u, across, v)); mesh.setMatrixAt(k, m); });
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void {
    const scene = this.group.parent as T.Scene | null;
    if (scene && this.#air) { scene.background = this.#air.background; scene.fog = this.#air.fog; }
    this.#plane.dispose();
    disposeGroup(this.group);
  }
}

/** Shares of four neighbours in a smooth curve `t` of the way from the second to the third. */
function spline(t: number): [number, number, number, number] {
  const u = t * t, v = u * t;
  return [(-v + 2 * u - t) / 2, (3 * v - 5 * u + 2) / 2, (-3 * v + 4 * u + t) / 2, (v - u) / 2];
}
