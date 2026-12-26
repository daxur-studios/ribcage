/**
 * Purpose: draws a ColonySpill in kilometres: lakes on the inner wall, lumps of water, ice and soil in flight, the
 * Moon's ground, and the lakes and heaps left on it.
 * Value: shows where the contents really are. The hull itself is the colony page's own drawing.
 * Notes: one simulated lump is drawn as a handful of balls and a patch of mist, much larger than the water in it,
 * or nothing would show at this distance. Their spread is drawing only.
 */
import * as T from 'three/webgpu';
import { float, instancedDynamicBufferAttribute, max, mix, smoothstep, uniform, uv, vec3, vec4 } from 'three/tsl';
import { GROUND_CELL, GROUND_N, scatter } from '../src/colony-crash.ts';
import { CORNERS, FINE, LUMPS, SQUARES, moonGround, type ColonySpill } from '../src/colony-spill.ts';
import { ColonyView } from './colony-view.ts';
import { RubbleMesh, canvas } from './wreck-view.ts';

const KM = 0.001, BALLS = 8, SIDE = (GROUND_N - 1) * GROUND_CELL * KM, AREA = GROUND_CELL * GROUND_CELL;
const PER = FINE * FINE;
export const SUN = new T.Vector3(-0.62, 0.5, 0.6).normalize();

/** Fixed directions in which the balls of a lump drift apart. */
const WAY = Float32Array.from({ length: 256 * 3 }, (_, n) => {
  const k = Math.floor(n / 3), up = 2 * scatter(k + 900) - 1, a = 6.283 * scatter(k + 1900), r = Math.sqrt(1 - up * up);
  return [r * Math.cos(a), up, r * Math.sin(a)][n % 3]! * (0.35 + 0.65 * scatter(k + 2900));
});

/** Many round things: position and size in one list, colour and strength in another. */
class Balls {
  readonly mesh: T.Sprite;
  readonly place: Float32Array;
  readonly tint: Float32Array;
  readonly #lists: T.InstancedBufferAttribute[];

  constructor(count: number, solid: boolean, sun: { value: T.Vector3 }) {
    this.place = new Float32Array(count * 4);
    this.tint = new Float32Array(count * 4);
    this.#lists = [this.place, this.tint].map(a => new T.InstancedBufferAttribute(a, 4).setUsage(T.DynamicDrawUsage));
    const place = instancedDynamicBufferAttribute(this.#lists[0]!, 'vec4'), tint = instancedDynamicBufferAttribute(this.#lists[1]!, 'vec4');
    const m = new T.SpriteNodeMaterial({ transparent: !solid, depthWrite: solid });
    m.positionNode = (place as unknown as ReturnType<typeof vec4>).xyz;
    m.scaleNode = (place as unknown as ReturnType<typeof vec4>).w;
    const c = (tint as unknown as ReturnType<typeof vec4>).toVarying(), at = uv().mul(2).sub(1), far = at.dot(at);
    if (solid) {
      const normal = vec3(at, max(0, float(1).sub(far)).sqrt()), lit = max(0, normal.dot(uniform(sun.value) as unknown as ReturnType<typeof vec3>));
      m.colorNode = c.xyz.mul(mix(0.22, 1.25, lit)).add(lit.pow(24).mul(c.w));
      m.opacityNode = far.lessThan(1).select(1, 0);
      m.alphaTest = 0.5;
    } else {
      m.colorNode = c.xyz;
      m.opacityNode = smoothstep(1, 0, far.sqrt()).mul(c.w);
    }
    this.mesh = new T.Sprite(m);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    if (!solid) this.mesh.renderOrder = 3;
  }

  show(count: number): void {
    this.mesh.count = count;
    this.mesh.visible = count > 0;
    for (const a of this.#lists) a.needsUpdate = true;
  }
}

/** The inner lakes: one patch for each wet square. */
class Lakes {
  readonly mesh: T.Mesh;
  readonly #at = new Float32Array(SQUARES * 12);
  readonly #tint = new Float32Array(SQUARES * 12);
  readonly #shape = new T.BufferGeometry();

  constructor() {
    const index = new Uint32Array(SQUARES * 6);
    for (let f = 0; f < SQUARES; f++) index.set([f * 4, f * 4 + 1, f * 4 + 2, f * 4, f * 4 + 2, f * 4 + 3], f * 6);
    this.#shape.setAttribute('position', new T.BufferAttribute(this.#at, 3).setUsage(T.DynamicDrawUsage));
    this.#shape.setAttribute('color', new T.BufferAttribute(this.#tint, 3).setUsage(T.DynamicDrawUsage));
    this.#shape.setIndex(new T.BufferAttribute(index, 1));
    this.mesh = new T.Mesh(this.#shape, new T.MeshStandardMaterial({ vertexColors: true, side: T.DoubleSide, flatShading: true, roughness: 0.18, metalness: 0.1, emissive: 0x0b3a5c, emissiveIntensity: 0.7 }));
    this.mesh.frustumCulled = false;
  }

  update(s: ColonySpill): void {
    const p = s.crash.shown, at = this.#at, tint = this.#tint;
    let n = 0;
    for (let f = 0; f < SQUARES; f++) {
      const deep = s.depth(f);
      if (deep < 0.5 || s.open[f]) continue;
      const c = Math.floor(f / PER), k = f % PER, u = Math.floor(k / FINE), v = k % FINE, light = Math.min(1, deep / 60);
      for (let q = 0; q < 4; q++) {
        const a = (u + (q === 1 || q === 2 ? 1 : 0)) / FINE, b = (v + (q > 1 ? 1 : 0)) / FINE;
        for (let i = 0; i < 3; i++) {
          const j = (w: number): number => p[CORNERS[c * 4 + w]! * 3 + i]!;
          // A little above the land, which bulges out past the straight line between joints.
          at[n + q * 3 + i] = ((1 - a) * (1 - b) * j(0) + a * (1 - b) * j(1) + a * b * j(2) + (1 - a) * b * j(3) - s.outward[c * 3 + i]! * (8 + deep)) * KM;
        }
        tint.set([0.2 - 0.15 * light, 0.5 - 0.25 * light, 0.62 - 0.17 * light], n + q * 3);
      }
      n += 12;
    }
    this.#shape.setDrawRange(0, n / 2);
    for (const name of ['position', 'color']) (this.#shape.getAttribute(name) as T.BufferAttribute).needsUpdate = true;
  }
}

/** The Moon near the crash, the flat plain round it, and the water lying on it. */
class Moon {
  readonly group = new T.Group();
  readonly #water = new T.BufferGeometry();
  readonly #rubble: RubbleMesh;
  #tick = -1;

  constructor(s: ColonySpill) {
    const count = GROUND_N * GROUND_N, at = new Float32Array(count * 3), map = new Float32Array(count * 2), index = new Uint32Array((GROUND_N - 1) ** 2 * 6);
    for (let k = 0; k < count; k++) {
      const x = (k % GROUND_N) * GROUND_CELL * KM - SIDE / 2, z = Math.floor(k / GROUND_N) * GROUND_CELL * KM - SIDE / 2;
      at.set([x, moonGround(x / KM, z / KM) * KM, z], k * 3);
      map.set([x / 40, z / 40], k * 2);
    }
    let n = 0;
    // The engine's own two triangles.
    for (let j = 0; j < GROUND_N - 1; j++) for (let i = 0; i < GROUND_N - 1; i++) {
      const k = i + j * GROUND_N;
      index.set([k, k + GROUND_N + 1, k + 1, k, k + GROUND_N, k + GROUND_N + 1], n);
      n += 6;
    }
    const dust = canvas(2048, 2048, g => {
      g.fillStyle = '#7d7b77'; g.fillRect(0, 0, 2048, 2048);
      for (let i = 0; i < 2600; i++) {
        // Broad pale and dark patches first, then many small craters and a few large ones.
        const patch = i < 160, r = patch ? 60 + 160 * scatter(i * 4) : 1.5 + 34 * scatter(i * 4) ** 9, x = scatter(i * 4 + 1) * 2048, y = scatter(i * 4 + 2) * 2048, shade = scatter(i * 4 + 3);
        for (const dx of [-2048, 0, 2048]) for (const dy of [-2048, 0, 2048]) {
          if (x + dx < -r || x + dx > 2048 + r || y + dy < -r || y + dy > 2048 + r) continue;
          const cx = x + dx, cy = y + dy, tone = patch ? (shade < 0.5 ? '40 39 38' : '180 177 172') : '52 50 48', fade = g.createRadialGradient(cx, cy, 0, cx, cy, r);
          fade.addColorStop(0, `rgb(${tone} / ${patch ? 0.16 : 0.42})`);
          fade.addColorStop(patch ? 0.3 : 0.7, `rgb(${tone} / ${patch ? 0.11 : 0.3})`);
          if (!patch) fade.addColorStop(0.86, 'rgb(186 183 177 / .3)');
          fade.addColorStop(1, `rgb(${patch ? tone : '186 183 177'} / 0)`);
          g.fillStyle = fade;
          g.beginPath(); g.arc(cx, cy, r, 0, 6.3); g.fill();
        }
      }
    });
    const skin = new T.MeshStandardMaterial({ map: dust, roughness: 1 }), patch = new T.BufferGeometry();
    patch.setAttribute('position', new T.BufferAttribute(at, 3));
    patch.setAttribute('uv', new T.BufferAttribute(map, 2));
    patch.setIndex(new T.BufferAttribute(index, 1));
    patch.computeVertexNormals();
    this.#add(new T.Mesh(patch, skin));
    const wide = 500;
    for (const [w, d, x, z] of [[wide * 2 + SIDE, wide, 0, -(SIDE + wide) / 2], [wide * 2 + SIDE, wide, 0, (SIDE + wide) / 2], [wide, SIDE, -(SIDE + wide) / 2, 0], [wide, SIDE, (SIDE + wide) / 2, 0]] as const) {
      const plane = new T.PlaneGeometry(w, d).rotateX(-Math.PI / 2).translate(x, 0, z), p = plane.getAttribute('position'), t = plane.getAttribute('uv');
      for (let i = 0; i < p.count; i++) t.setXY(i, p.getX(i) / 40, p.getZ(i) / 40);
      this.#add(new T.Mesh(plane, skin));
    }

    this.#water.setAttribute('position', new T.BufferAttribute(at.slice(), 3).setUsage(T.DynamicDrawUsage));
    this.#water.setAttribute('normal', new T.BufferAttribute(Float32Array.from({ length: count * 3 }, (_, i) => i % 3 === 1 ? 1 : 0), 3));
    this.#water.setAttribute('color', new T.BufferAttribute(new Float32Array(count * 4), 4).setUsage(T.DynamicDrawUsage));
    this.#water.setIndex(new T.BufferAttribute(index, 1));
    const lake = new T.Mesh(this.#water, new T.MeshStandardMaterial({ vertexColors: true, transparent: true, roughness: 0.12, metalness: 0.15, emissive: 0x06283f, emissiveIntensity: 0.8 }));
    lake.frustumCulled = false;
    lake.receiveShadow = true;
    lake.renderOrder = 1;
    this.#rubble = new RubbleMesh(KM, 1.3, k => {
      const soil = s.heapSoil[k]! / 1600, rest = Math.max(1, (s.crash.ground![k]! - s.crash.relief![k]!) * AREA);
      return Math.min(0.9, 2 * soil / rest);
    });
    this.group.add(lake, this.#rubble.mesh);
  }

  #add(m: T.Mesh): void { m.receiveShadow = true; this.group.add(m); }

  update(s: ColonySpill): void {
    this.#rubble.update(s.crash);
    if (s.poolTick === this.#tick) return;
    this.#tick = s.poolTick;
    const at = this.#water.getAttribute('position') as T.BufferAttribute, tint = this.#water.getAttribute('color') as T.BufferAttribute;
    const p = at.array as Float32Array, c = tint.array as Float32Array, bed = s.crash.ground!, { pool } = s;
    for (let k = 0; k < pool.length; k++) {
      const deep = pool[k]!, thick = Math.min(1, deep / 60);
      // Dry points dip under the ground, so the shore is where the two surfaces cross.
      p[k * 3 + 1] = (bed[k]! + (deep > 0.3 ? deep : -15)) * KM;
      c.set([0.22 - 0.18 * thick, 0.5 - 0.28 * thick, 0.62 - 0.2 * thick, deep > 0.3 ? 0.7 + 0.28 * thick : 0.6], k * 4);
    }
    at.needsUpdate = tint.needsUpdate = true;
  }
}

/** Stars and the Earth, always the same distance from the camera. */
function sky(orbit: boolean): T.Group {
  const group = new T.Group(), at = new Float32Array(3000 * 3), tint = new Float32Array(3000 * 3);
  for (let k = 0; k < 3000; k++) {
    const up = 2 * scatter(k) - 1, a = 6.283 * scatter(k + 4000), r = Math.sqrt(1 - up * up), b = 0.25 + 0.75 * scatter(k + 8000) ** 3;
    at.set([640 * r * Math.cos(a), 640 * up, 640 * r * Math.sin(a)], k * 3);
    tint.set([b, b, b * 1.05], k * 3);
  }
  const stars = new T.BufferGeometry();
  stars.setAttribute('position', new T.BufferAttribute(at, 3));
  stars.setAttribute('color', new T.BufferAttribute(tint, 3));
  const points = new T.Points(stars, new T.PointsMaterial({ vertexColors: true, depthWrite: false }));
  const face = canvas(1024, 512, g => {
    g.fillStyle = '#173f6e'; g.fillRect(0, 0, 1024, 512);
    for (let i = 0; i < 900; i++) {
      const land = i < 300, x = scatter(i * 5) * 1024, y = 60 + scatter(i * 5 + 1) * 390;
      g.fillStyle = land ? `hsl(${50 + 60 * scatter(i * 5 + 2)} 30% 30% / .8)` : `rgb(240 245 250 / ${0.12 + 0.3 * scatter(i * 5 + 2)})`;
      g.beginPath(); g.ellipse(x, y, (land ? 13 : 24) * (0.3 + scatter(i * 5 + 3)), (land ? 12 : 4) * (0.4 + scatter(i * 5 + 4)), scatter(i * 5 + 3) - 0.5, 0, 6.3); g.fill();
    }
    g.fillStyle = '#eef3f6'; g.fillRect(0, 0, 1024, 26); g.fillRect(0, 486, 1024, 26);
  });
  const earth = new T.Mesh(new T.SphereGeometry(orbit ? 210 : 13, 64, 32), new T.MeshStandardMaterial({ map: face, roughness: 0.8 }));
  if (orbit) earth.position.set(-190, -300, -470); else earth.position.set(-170, 190, -540);
  for (const o of [points, earth]) { o.frustumCulled = false; group.add(o); }
  return group;
}

export class SpillView {
  readonly group = new T.Group();
  readonly #hull: ColonyView;
  readonly #lakes = new Lakes();
  readonly #moon: Moon | null;
  readonly #sky: T.Group;
  readonly #sun = { value: new T.Vector3() };
  readonly #balls = new Balls(LUMPS * BALLS, true, this.#sun);
  readonly #mist = new Balls(LUMPS, false, this.#sun);

  constructor(s: ColonySpill) {
    this.#hull = new ColonyView(s.crash, false);
    this.#moon = s.crash.ground ? new Moon(s) : null;
    this.#sky = sky(s.place === 'orbit');
    this.group.add(this.#hull.group, this.#lakes.mesh, this.#sky, this.#balls.mesh, this.#mist.mesh);
    if (this.#moon) this.group.add(this.#moon.group);
  }

  get structure(): boolean { return this.#hull.structure; }
  set structure(on: boolean) { this.#hull.structure = on; }

  /** Call after every step. */
  sample(s: ColonySpill): void { this.#hull.sample(s.crash); }

  /** `dt`: simulated time since the last call, s; `late`: time since the last step, s. */
  update(s: ColonySpill, camera: T.Camera, dt: number, late: number): void {
    camera.updateMatrixWorld();
    this.#sun.value.copy(SUN).transformDirection(camera.matrixWorldInverse);
    this.#sky.position.copy(camera.position);
    this.#hull.update(s.crash, camera, dt);
    this.#lakes.mesh.visible = !this.structure;
    if (!this.structure) this.#lakes.update(s);
    this.#moon?.update(s);
    this.#lumps(s, late);
  }

  #lumps(s: ColonySpill, late: number): void {
    const a = this.#balls.place, b = this.#balls.tint, m = this.#mist.place, c = this.#mist.tint, near = late - s.dt;
    for (let n = 0; n < s.flying; n++) {
      const x = s.at[n * 3]! + s.speed[n * 3]! * near, y = s.at[n * 3 + 1]! + s.speed[n * 3 + 1]! * near, z = s.at[n * 3 + 2]! + s.speed[n * 3 + 2]! * near;
      const water = s.lumpWater[n]! / 1000, ice = s.lumpIce[n]! / 1000, soil = s.lumpSoil[n]! / 1600, all = water + ice + soil, age = s.age[n]!;
      const size = Math.cbrt(all) * KM, wide = size * 1.7 + Math.min(0.6, 0.008 * age), cold = ice / (water + ice || 1), pick = Math.floor(s.seed[n]! * 200);
      const dirt = soil / all;
      for (let k = 0; k < BALLS; k++) {
        const o = (n * BALLS + k) * 4, w = (pick + k * 11) % 256 * 3, mud = (k + 0.5) / BALLS < dirt, shade = 0.75 + 0.5 * scatter(pick * 5 + k);
        a[o] = x * KM + WAY[w]! * wide; a[o + 1] = y * KM + WAY[w + 1]! * wide; a[o + 2] = z * KM + WAY[w + 2]! * wide;
        a[o + 3] = size * (0.18 + 0.75 * scatter(pick * 7 + k + 50) ** 3);
        if (mud) { b[o] = 0.3 * shade; b[o + 1] = 0.21 * shade; b[o + 2] = 0.12 * shade; b[o + 3] = 0; }
        else { b[o] = (0.12 + 0.6 * cold) * shade; b[o + 1] = (0.38 + 0.42 * cold) * shade; b[o + 2] = (0.6 + 0.3 * cold) * shade; b[o + 3] = 0.5; }
      }
      const o = n * 4;
      m[o] = x * KM; m[o + 1] = y * KM; m[o + 2] = z * KM;
      m[o + 3] = size * 4 + Math.min(2.2, 0.03 * age);
      c[o] = 0.72 - 0.4 * dirt; c[o + 1] = 0.85 - 0.6 * dirt; c[o + 2] = 0.95 - 0.8 * dirt;
      c[o + 3] = (0.16 - 0.06 * dirt) * Math.min(1, 0.3 + age) / (1 + age / 20);
    }
    this.#balls.show(s.flying * BALLS);
    this.#mist.show(s.flying);
  }

  dispose(): void {
    this.#hull.dispose();
    this.group.removeFromParent();
    this.group.traverse(o => {
      const { geometry, material } = o as T.Mesh;
      if (!(o instanceof T.Sprite)) geometry?.dispose(); // sprites share one shape
      if (material) { (material as T.MeshStandardMaterial).map?.dispose(); (material as T.Material).dispose(); }
    });
  }
}
