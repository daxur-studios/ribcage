/**
 * Purpose: the drawing every MegaCrash shares: the plain it stands on, lumps on the rubble ground, and dust.
 * Value: a new megastructure draws only its own shape; its wreck and dust come from here.
 * Notes: drawing only: nothing here pushes on the physics.
 */
import * as T from 'three/webgpu';
import { attribute, texture } from 'three/tsl';
import { scatter, type MegaCrash } from '../src/mega-crash.ts';

const PUFFS = 1500;
/** Rubble: most raised ground cells drawn, and facets along each. */
const HEAPS = 4000, LUMPS = 4;
const RUBBLE = [0x8d8a84, 0x6f6a62, 0xa5a19a, 0x54504a, 0x7a6a55, 0x27384a, 0x9a8468].map(c => new T.Color(c));

export function canvas(w: number, h: number, paint: (g: CanvasRenderingContext2D) => void): T.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  paint(c.getContext('2d')!);
  const t = new T.CanvasTexture(c);
  t.colorSpace = T.SRGBColorSpace;
  t.anisotropy = 8;
  t.wrapS = t.wrapT = T.RepeatWrapping;
  return t;
}

export function groundMap(): T.CanvasTexture {
  return canvas(2048, 2048, g => {
    g.fillStyle = '#6f7059';
    g.fillRect(0, 0, 2048, 2048);
    for (let k = 0; k < 9000; k++) {
      const s = 8 + 34 * scatter(k * 5), x = scatter(k * 5 + 1) * 2048, y = scatter(k * 5 + 2) * 2048;
      g.fillStyle = `hsl(${42 + scatter(k * 5 + 3) * 38} ${10 + scatter(k * 5 + 4) * 14}% ${36 + scatter(k * 5 + 3) * 14}% / .32)`;
      g.fillRect(x, y, s, s * (0.4 + scatter(k * 5 + 4)));
    }
  });
}

/** The raised ground, with lumps finer than the physics knows about. `scale` is scene units a metre, `jagged` how far lumps stand out of the ground. */
export class RubbleMesh {
  readonly mesh: T.Mesh;
  readonly #heap = new T.BufferGeometry();
  readonly #scale: number;
  #heapTick = 0;

  readonly #jagged: number;

  constructor(scale: number, jagged = 1.3) {
    this.#scale = scale;
    this.#jagged = jagged;
    for (const name of ['position', 'color']) this.#heap.setAttribute(name, new T.BufferAttribute(new Float32Array(HEAPS * LUMPS * LUMPS * 18), 3).setUsage(T.DynamicDrawUsage));
    this.#heap.setDrawRange(0, 0);
    this.mesh = new T.Mesh(this.#heap, new T.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 }));
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = this.mesh.castShadow = true;
  }

  update(sim: MegaCrash): void {
    const g = sim.ground;
    if (!g || sim.groundTick < this.#heapTick + 4) return;
    this.#heapTick = sim.groundTick;
    const at = this.#heap.getAttribute('position') as T.BufferAttribute, tint = this.#heap.getAttribute('color') as T.BufferAttribute;
    const p = at.array as Float32Array, c = tint.array as Float32Array, cell = sim.heap.cell, side = sim.heap.points, half = cell * (side - 1) / 2, wide = side * LUMPS;
    let n = 0;
    const put = (i: number, j: number, colour: T.Color): void => {
      const x = i / LUMPS * cell - half, z = j / LUMPS * cell - half, high = sim.groundAt(x, z), k = i + j * wide;
      const lump = scatter(k + 3e6);
      p[n] = (x + (scatter(k + 1e6) - 0.5) * 0.18 * cell) * this.#scale;
      p[n + 1] = (high * (1.1 - this.#jagged / 2 + this.#jagged * lump * lump) - 0.006 * cell) * this.#scale;
      p[n + 2] = (z + (scatter(k + 2e6) - 0.5) * 0.18 * cell) * this.#scale;
      c[n++] = colour.r; c[n++] = colour.g; c[n++] = colour.b;
    };
    for (let j = 0; j < side - 1; j++) for (let i = 0; i < side - 1; i++) {
      const k = i + j * side;
      if (Math.max(g[k]!, g[k + 1]!, g[k + side]!, g[k + side + 1]!) < 0.004 * cell || n + LUMPS * LUMPS * 18 > p.length) continue;
      for (let v = j * LUMPS; v < (j + 1) * LUMPS; v++) for (let u = i * LUMPS; u < (i + 1) * LUMPS; u++) {
        const one = RUBBLE[Math.floor(scatter(u + v * wide) * RUBBLE.length)]!, two = RUBBLE[Math.floor(scatter(u + v * wide + 5e6) * RUBBLE.length)]!;
        put(u, v, one); put(u, v + 1, one); put(u + 1, v + 1, one);
        put(u, v, two); put(u + 1, v + 1, two); put(u + 1, v, two);
      }
    }
    this.#heap.setDrawRange(0, n / 3);
    at.needsUpdate = tint.needsUpdate = true;
  }
}

/** Billows of dust, and sparks. Sizes and speeds are in metres; `scale` is scene units a metre, `spread` how fast a billow grows, m/s. */
export class Dust {
  readonly mesh: T.InstancedMesh;
  readonly #fade = new Float32Array(PUFFS * 4);
  readonly #puff = new Float32Array(PUFFS * 9);
  readonly #scale: number;
  #nextPuff = 0;

  readonly #spread: number;

  constructor(scale: number, spread = 55) {
    this.#scale = scale;
    this.#spread = spread;
    // One billow: many small lumps, lit from above, so overlapping puffs keep their shape.
    const soft = canvas(256, 256, g => {
      for (let k = 0; k < 70; k++) {
        const a = scatter(k + 70) * 6.283, d = 78 * Math.sqrt(scatter(k + 170)), size = 22 + 26 * scatter(k + 270);
        const x = 128 + d * Math.cos(a), y = 128 + d * Math.sin(a), light = Math.round(250 - 0.62 * y + 30 * scatter(k + 370));
        const blob = g.createRadialGradient(x, y - size * 0.2, 1, x, y, size);
        blob.addColorStop(0, `rgb(${light} ${light} ${light} / .5)`);
        blob.addColorStop(1, `rgb(${light - 45} ${light - 45} ${light - 45} / 0)`);
        g.fillStyle = blob;
        g.fillRect(0, 0, 256, 256);
      }
    });
    const quad = new T.PlaneGeometry(1, 1);
    quad.setAttribute('tint', new T.InstancedBufferAttribute(this.#fade, 4).setUsage(T.DynamicDrawUsage));
    const dust = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    const tint = attribute<'vec4'>('tint', 'vec4');
    const billow = texture(soft);
    dust.colorNode = tint.xyz.mul(billow.rgb);
    dust.opacityNode = billow.a.mul(tint.w);
    this.mesh = new T.InstancedMesh(quad, dust, PUFFS);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;

  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, hot: boolean): void {
    this.#puff.set([x, y, z, vx, vy, vz, size, life, hot ? -life : life], this.#nextPuff * 9);
    this.#nextPuff = (this.#nextPuff + 1) % PUFFS;
  }

  update(camera: T.Camera, dt: number): void {
    const f = this.#puff, m = new T.Matrix4(), size = new T.Vector3(), at = new T.Vector3();
    for (let n = 0; n < PUFFS; n++) {
      const o = n * 9, life = Math.abs(f[o + 8]!), hot = f[o + 8]! < 0;
      if (f[o + 7]! > 0) {
        f[o + 7]! -= dt;
        const drag = Math.exp(-(hot ? 0.3 : 0.11) * dt);
        for (let k = 0; k < 3; k++) { f[o + k]! += f[o + 3 + k]! * dt; f[o + 3 + k]! *= drag; }
        f[o + 6]! += this.#spread * (hot ? 1.64 : 1) * dt;
      }
      const left = life > 0 ? Math.max(0, f[o + 7]! / life) : 0, s = left > 0 ? f[o + 6]! * this.#scale * 2 : 0;
      m.compose(at.set(f[o]!, Math.max(f[o + 1]!, f[o + 6]! * 0.35), f[o + 2]!).multiplyScalar(this.#scale), camera.quaternion, size.set(s, s, s));
      this.mesh.setMatrixAt(n, m);
      const shade = 0.75 + 0.35 * scatter(n);
      this.#fade.set(hot ? [3, 0.7 + left * 0.8, 0.15, left] : [0.5 * shade, 0.41 * shade, 0.31 * shade, 0.75 * Math.min(1, left * 1.4, (1 - left) * 12)], n * 4);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    (this.mesh.geometry.getAttribute('tint') as T.InstancedBufferAttribute).needsUpdate = true;
  }
}
