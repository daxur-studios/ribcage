/**
 * Purpose: draws a ColonyCrash in kilometres: hull plating, girders, torn plates and dust.
 * Value: about 800 real joints look like 14,000 plates, so the wreck reads as something huge.
 * Notes: plating bends with the joints and lets go only beside beams that really broke. Loose plates and dust
 * are drawing only: they fall, but push on nothing.
 */
import * as T from 'three/webgpu';
import { attribute, texture } from 'three/tsl';
import { AROUND, DT, GROUND_CELL, GROUND_N, HUBS, RINGS, joint, scatter, type ColonyCrash } from '../src/colony-crash.ts';

const KM = 0.001;
/** Plates per cell, each way. */
const FINE = 4;
const SIDE = (RINGS - 1) * AROUND;
const CELLS = SIDE + 2 * AROUND;
const PLATES = CELLS * FINE * FINE;
const PUFFS = 1500;
/** Damage count of a cell with no plates left on it. */
const GONE = 255;
/** Rubble: most raised ground cells drawn, and facets along each. */
const HEAPS = 4000, LUMPS = 4;
const RUBBLE = [0x8d8a84, 0x6f6a62, 0xa5a19a, 0x54504a, 0x7a6a55, 0x27384a, 0x9a8468].map(c => new T.Color(c));

function canvas(w: number, h: number, paint: (g: CanvasRenderingContext2D) => void): T.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  paint(c.getContext('2d')!);
  const t = new T.CanvasTexture(c);
  t.colorSpace = T.SRGBColorSpace;
  t.anisotropy = 8;
  t.wrapS = t.wrapT = T.RepeatWrapping;
  return t;
}

/** The unrolled hull: 32 km across the picture, once around down it. */
function hullMap(inside: boolean): T.CanvasTexture {
  return canvas(4096, 2048, g => {
    const strip = 2048 / 6;
    let n = 0;
    const r = (): number => scatter(n++ + (inside ? 5e5 : 0));
    for (let s = 0; s < 6; s++) {
      const y = s * strip;
      if (s % 2) {
        g.fillStyle = inside ? '#9fc9e6' : '#16314c';
        g.fillRect(0, y, 4096, strip);
        g.fillStyle = inside ? '#5d7f98' : '#8b98a3';
        for (let x = 0; x < 4096; x += 32) g.fillRect(x, y, 3, strip);
        for (let k = 0; k < strip; k += 24) g.fillRect(0, y + k, 4096, 2);
      } else if (inside) {
        g.fillStyle = '#557f45';
        g.fillRect(0, y, 4096, strip);
        for (let k = 0; k < 900; k++) {
          g.fillStyle = `hsl(${70 + r() * 60} ${25 + r() * 25}% ${26 + r() * 22}%)`;
          g.fillRect(r() * 4096, y + r() * (strip - 40), 20 + r() * 90, 10 + r() * 34);
        }
        g.strokeStyle = '#4c86a8'; g.lineWidth = 11; g.beginPath();
        for (let x = 0; x <= 4096; x += 32) g.lineTo(x, y + strip * (0.5 + 0.2 * Math.sin(x / 260 + s) + 0.07 * Math.sin(x / 77)));
        g.stroke();
        for (let t = 0; t < 9; t++) {
          const cx = r() * 4096, cy = y + strip * (0.2 + 0.6 * r());
          for (let k = 0; k < 420; k++) {
            const a = r() * 6.3, d = 130 * r() * r();
            g.fillStyle = r() < 0.3 ? '#f4e7c8' : '#9b9a96';
            g.fillRect(cx + d * Math.cos(a), Math.max(y, Math.min(y + strip - 6, cy + d * 0.6 * Math.sin(a))), 3 + r() * 5, 3 + r() * 5);
          }
        }
      } else {
        g.fillStyle = '#a9adaf';
        g.fillRect(0, y, 4096, strip);
        for (let k = 0; k < 1500; k++) {
          const grey = 120 + r() * 80;
          g.fillStyle = `rgb(${grey} ${grey + 2} ${grey + 5} / .55)`;
          g.fillRect(Math.floor(r() * 256) * 16, y + Math.floor(r() * 21) * 16, 16 * (1 + Math.floor(r() * 5)), 16);
        }
        g.fillStyle = '#5b6065';
        for (let x = 0; x < 4096; x += 128) g.fillRect(x, y, 4, strip);
        g.fillStyle = '#c4703a';
        for (let x = 0; x < 4096; x += 1024) g.fillRect(x + 8, y, 26, strip);
      }
    }
  });
}

function groundMap(): T.CanvasTexture {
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

export class ColonyView {
  readonly group = new T.Group();
  readonly #skin = new Float32Array(PLATES * 12);
  readonly #geometry = new T.BufferGeometry();
  readonly #plating = new T.Group();
  /** Loose plates: centre and velocity in m, then two half-edge vectors and a turn axis. */
  readonly #loose = new Uint8Array(PLATES);
  readonly #at = new Float32Array(PLATES * 3);
  readonly #speed = new Float32Array(PLATES * 3);
  readonly #edges = new Float32Array(PLATES * 6);
  readonly #turn = new Float32Array(PLATES * 3);
  readonly #hurt = new Uint8Array(CELLS);
  readonly #cellsOf: number[][];
  readonly #girders: T.InstancedMesh;
  readonly #drawn: number[] = [];
  readonly #puffs: T.InstancedMesh;
  readonly #fade = new Float32Array(PUFFS * 4);
  readonly #puff = new Float32Array(PUFFS * 9);
  readonly #heap = new T.BufferGeometry();
  #heapTick = 0;
  #nextPuff = 0;
  #seed = 1;
  /** Shows the live beams, coloured by load, in place of the plating. */
  structure = false;

  constructor(sim: ColonyCrash) {
    const uv = new Float32Array(PLATES * 8), index = new Uint32Array(PLATES * 6);
    for (let c = 0; c < CELLS; c++) for (let k = 0; k < FINE * FINE; k++) {
      const p = c * FINE * FINE + k, u = Math.floor(k / FINE), v = k % FINE;
      const [i, j] = this.#cell(c), side = c < SIDE;
      for (let q = 0; q < 4; q++) {
        const du = u + (q === 1 || q === 2 ? 1 : 0), dv = v + (q > 1 ? 1 : 0);
        // End caps borrow the metal of the first land strip.
        uv[p * 8 + q * 2] = side ? (i + du / FINE) / (RINGS - 1) : 0.02 + 0.1 * du / FINE;
        uv[p * 8 + q * 2 + 1] = 1 - (side ? (j + dv / FINE) / AROUND : ((j % 4) + dv / FINE) / AROUND);
      }
      index.set([p * 4, p * 4 + 1, p * 4 + 2, p * 4, p * 4 + 2, p * 4 + 3], p * 6);
    }
    this.#geometry.setAttribute('position', new T.BufferAttribute(this.#skin, 3).setUsage(T.DynamicDrawUsage));
    this.#geometry.setAttribute('uv', new T.BufferAttribute(uv, 2));
    this.#geometry.setIndex(new T.BufferAttribute(index, 1));
    for (const inside of [false, true]) {
      const map = hullMap(inside);
      const m = new T.Mesh(this.#geometry, new T.MeshStandardMaterial({
        map, side: inside ? T.FrontSide : T.BackSide, flatShading: true, roughness: inside ? 0.95 : 0.6, metalness: inside ? 0 : 0.25,
        ...(inside ? { emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.22 } : {}),
      }));
      m.frustumCulled = false;
      m.castShadow = m.receiveShadow = true;
      this.#plating.add(m);
    }

    this.#cellsOf = sim.hull.beams.map(() => []);
    const byPair = new Map<string, number>();
    const key = (a: number, b: number): string => a < b ? `${a},${b}` : `${b},${a}`;
    sim.hull.beams.forEach((b, n) => byPair.set(key(b.a, b.b), n));
    for (let c = 0; c < CELLS; c++) {
      const [a, b, d, e] = this.#corners(c);
      for (const [p, q] of [[a, b], [b, d], [d, e], [e, a], [a, d], [b, e]] as const) {
        const n = byPair.get(key(p, q));
        if (n !== undefined) this.#cellsOf[n]!.push(c);
      }
    }

    sim.hull.beams.forEach((_, n) => this.#drawn.push(n));
    const box = new T.BoxGeometry(1, 1, 1).translate(0, 0, 0.5);
    this.#girders = new T.InstancedMesh(box, new T.MeshStandardMaterial({ roughness: 0.7, metalness: 0.2 }), this.#drawn.length * 2);
    this.#girders.frustumCulled = false;
    this.#girders.castShadow = true;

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
    this.#puffs = new T.InstancedMesh(quad, dust, PUFFS);
    this.#puffs.frustumCulled = false;
    this.#puffs.renderOrder = 2;

    const ground = groundMap();
    ground.repeat.set(36, 36);
    const plain = new T.Mesh(new T.PlaneGeometry(1200, 1200).rotateX(-Math.PI / 2), new T.MeshStandardMaterial({ map: ground, roughness: 1 }));
    plain.receiveShadow = true;
    for (const name of ['position', 'color']) this.#heap.setAttribute(name, new T.BufferAttribute(new Float32Array(HEAPS * LUMPS * LUMPS * 18), 3).setUsage(T.DynamicDrawUsage));
    this.#heap.setDrawRange(0, 0);
    const heap = new T.Mesh(this.#heap, new T.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 }));
    heap.frustumCulled = false;
    heap.receiveShadow = heap.castShadow = true;
    this.group.add(this.#plating, this.#girders, this.#puffs, plain, heap);
  }

  /** The raised ground, with lumps finer than the physics knows about. */
  #rubble(sim: ColonyCrash): void {
    const g = sim.ground;
    if (!g || sim.groundTick < this.#heapTick + 4) return;
    this.#heapTick = sim.groundTick;
    const at = this.#heap.getAttribute('position') as T.BufferAttribute, tint = this.#heap.getAttribute('color') as T.BufferAttribute;
    const p = at.array as Float32Array, c = tint.array as Float32Array, half = GROUND_CELL * (GROUND_N - 1) / 2, wide = GROUND_N * LUMPS;
    let n = 0;
    const put = (i: number, j: number, colour: T.Color): void => {
      const x = i / LUMPS * GROUND_CELL - half, z = j / LUMPS * GROUND_CELL - half, high = sim.groundAt(x, z), k = i + j * wide;
      const lump = scatter(k + 3e6);
      p[n] = (x + (scatter(k + 1e6) - 0.5) * 90) * KM;
      p[n + 1] = (high * (0.45 + 1.3 * lump * lump) - 3) * KM;
      p[n + 2] = (z + (scatter(k + 2e6) - 0.5) * 90) * KM;
      c[n++] = colour.r; c[n++] = colour.g; c[n++] = colour.b;
    };
    for (let j = 0; j < GROUND_N - 1; j++) for (let i = 0; i < GROUND_N - 1; i++) {
      const k = i + j * GROUND_N;
      if (Math.max(g[k]!, g[k + 1]!, g[k + GROUND_N]!, g[k + GROUND_N + 1]!) < 2 || n + LUMPS * LUMPS * 18 > p.length) continue;
      for (let v = j * LUMPS; v < (j + 1) * LUMPS; v++) for (let u = i * LUMPS; u < (i + 1) * LUMPS; u++) {
        const one = RUBBLE[Math.floor(scatter(u + v * wide) * RUBBLE.length)]!, two = RUBBLE[Math.floor(scatter(u + v * wide + 5e6) * RUBBLE.length)]!;
        put(u, v, one); put(u, v + 1, one); put(u + 1, v + 1, one);
        put(u, v, two); put(u + 1, v + 1, two); put(u + 1, v, two);
      }
    }
    this.#heap.setDrawRange(0, n / 3);
    at.needsUpdate = tint.needsUpdate = true;
  }

  #cell(c: number): [number, number] {
    return c < SIDE ? [Math.floor(c / AROUND), c % AROUND] : [c < SIDE + AROUND ? 0 : RINGS - 1, (c - SIDE) % AROUND];
  }

  /** Joints at (u0,v0), (u1,v0), (u1,v1), (u0,v1). A cap cell closes on its hub. */
  #corners(c: number): [number, number, number, number] {
    const [i, j] = this.#cell(c);
    if (c < SIDE) return [joint(i, j), joint(i + 1, j), joint(i + 1, j + 1), joint(i, j + 1)];
    return i === 0 ? [HUBS[0], joint(0, j), joint(0, j + 1), HUBS[0]] : [joint(i, j), HUBS[1], HUBS[1], joint(i, j + 1)];
  }

  #random(): number { return scatter(this.#seed++); }

  /** Lets go of plates beside beams that broke, and raises sparks and dust. Call after every step. */
  sample(sim: ColonyCrash): void {
    const p = sim.pos, w = sim.was;
    for (const n of sim.fresh) {
      const { a, b } = sim.hull.beams[n]!;
      if (this.#cellsOf[n]!.length && this.#random() < 0.35) this.#emit(
        (p[a * 3]! + p[b * 3]!) / 2, (p[a * 3 + 1]! + p[b * 3 + 1]!) / 2, (p[a * 3 + 2]! + p[b * 3 + 2]!) / 2,
        (p[a * 3]! - w[a * 3]!) / DT, (p[a * 3 + 1]! - w[a * 3 + 1]!) / DT, (p[a * 3 + 2]! - w[a * 3 + 2]!) / DT, 260, 2, true);
      for (const c of this.#cellsOf[n]!) this.#tear(sim, c, a, b);
    }
    this.#overstretched(sim);
    if (!sim.falling) return;
    for (let n = 0; n < p.length / 3; n++) {
      const y = p[n * 3 + 1]!;
      if (sim.settled[n] || y > sim.rest[n]! + 200 + sim.groundAt(p[n * 3]!, p[n * 3 + 2]!)) continue;
      const vx = (p[n * 3]! - w[n * 3]!) / DT, vy = (y - w[n * 3 + 1]!) / DT, vz = (p[n * 3 + 2]! - w[n * 3 + 2]!) / DT;
      const speed = Math.hypot(vx, vy, vz);
      if (speed < 25 || this.#random() > speed / 1100) continue;
      const a = this.#random() * 6.283, out = 60 + 0.6 * speed * this.#random();
      this.#emit(p[n * 3]!, 120, p[n * 3 + 2]!, vx * 0.3 + out * Math.cos(a), 25 + 0.3 * speed * this.#random(), vz * 0.3 + out * Math.sin(a), 600 + 900 * this.#random(), 24 + 30 * this.#random(), false);
    }
  }

  /** Plating is not rubber: a cell whose joints have drifted apart lets go of all its plates. */
  #overstretched(sim: ColonyCrash): void {
    const far = (at: Float64Array, a: number, b: number): number => Math.hypot(at[a * 3]! - at[b * 3]!, at[a * 3 + 1]! - at[b * 3 + 1]!, at[a * 3 + 2]! - at[b * 3 + 2]!);
    for (let c = 0; c < CELLS; c++) {
      if (this.#hurt[c] === GONE) continue;
      const [a, b, d, e] = this.#corners(c);
      if (![[a, b], [b, d], [d, e], [e, a], [a, d], [b, e]].some(([p, q]) => far(sim.pos, p!, q!) > 1.2 * far(sim.hull.nodes, p!, q!))) continue;
      this.#hurt[c] = GONE;
      for (let k = 0; k < FINE * FINE; k++) this.#release(sim, c, c * FINE * FINE + k);
    }
  }

  #emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, hot: boolean): void {
    this.#puff.set([x, y, z, vx, vy, vz, size, life, hot ? -life : life], this.#nextPuff * 9);
    this.#nextPuff = (this.#nextPuff + 1) % PUFFS;
  }

  #tear(sim: ColonyCrash, c: number, a: number, b: number): void {
    if (this.#hurt[c] === GONE) return;
    const hurt = ++this.#hurt[c]!, corner = this.#corners(c), ends = [corner.indexOf(a), corner.indexOf(b)].sort();
    const edge = ends.join('');
    for (let k = 0; k < FINE * FINE; k++) {
      const u = Math.floor(k / FINE), v = k % FINE;
      const near = edge === '01' ? v : edge === '12' ? FINE - 1 - u : edge === '23' ? FINE - 1 - v : edge === '03' ? u :
        edge === '02' ? Math.abs(u - v) : Math.abs(u + v - FINE + 1);
      if (hurt >= 5 || this.#random() < (near === 0 ? 0.75 : near === 1 ? 0.25 : 0.05)) this.#release(sim, c, c * FINE * FINE + k);
    }
  }

  #release(sim: ColonyCrash, c: number, plate: number): void {
    if (this.#loose[plate]) return;
    this.#loose[plate] = 1;
    const s = this.#skin, o = plate * 12, joints = this.#corners(c);
    for (let k = 0; k < 3; k++) {
      const at = [0, 3, 6, 9].map(q => s[o + q + k]! / KM);
      this.#at[plate * 3 + k] = (at[0]! + at[1]! + at[2]! + at[3]!) / 4;
      this.#edges[plate * 6 + k] = (at[1]! - at[0]!) / 2;
      this.#edges[plate * 6 + 3 + k] = (at[3]! - at[0]!) / 2;
      let v = 0;
      for (const n of joints) v += (sim.pos[n * 3 + k]! - sim.was[n * 3 + k]!) / DT / 4;
      this.#speed[plate * 3 + k] = v + (this.#random() - 0.5) * 70;
      this.#turn[plate * 3 + k] = (this.#random() - 0.5) * 0.9;
    }
  }

  #plate(sim: ColonyCrash, plate: number, dt: number): void {
    const at = this.#at, v = this.#speed, e = this.#edges, w = this.#turn, o = plate * 3;
    const falling = sim.falling, rest = falling ? 25 + 110 * scatter(plate) ** 2 + sim.groundAt(at[o]!, at[o + 2]!) : 0;
    if (dt > 0 && this.#loose[plate] === 1) {
      if (falling) v[o + 1]! -= 9.81 * dt;
      for (let k = 0; k < 3; k++) at[o + k]! += v[o + k]! * dt;
      for (const q of [plate * 6, plate * 6 + 3]) {
        const x = e[q]!, y = e[q + 1]!, z = e[q + 2]!, l = Math.hypot(x, y, z);
        const a = x + dt * (w[o + 1]! * z - w[o + 2]! * y), b = y + dt * (w[o + 2]! * x - w[o]! * z), c = z + dt * (w[o]! * y - w[o + 1]! * x);
        const f = l / (Math.hypot(a, b, c) || 1);
        e[q] = a * f; e[q + 1] = b * f; e[q + 2] = c * f;
      }
      if (falling && at[o + 1]! < rest) {
        at[o + 1] = rest;
        v[o + 1] = 0;
        const drag = Math.exp(-1.5 * dt);
        for (let k = 0; k < 3; k++) { v[o + k]! *= drag; w[o + k]! *= drag; }
        e[plate * 6 + 1]! *= drag; e[plate * 6 + 4]! *= drag;
        if (Math.hypot(v[o]!, v[o + 2]!) < 2) this.#loose[plate] = 2;
      }
    }
    for (let k = 0; k < 3; k++) for (let q = 0; q < 4; q++) this.#skin[plate * 12 + q * 3 + k] =
      KM * (at[o + k]! + e[plate * 6 + k]! * (q === 1 || q === 2 ? 1 : -1) + e[plate * 6 + 3 + k]! * (q > 1 ? 1 : -1));
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: ColonyCrash, camera: T.Camera, dt: number): void {
    const p = sim.shown, s = this.#skin, grid = new Float64Array((FINE + 1) ** 2 * 3);
    for (let c = 0; c < CELLS; c++) {
      const [a, b, d, e] = this.#corners(c), [i, j] = this.#cell(c), side = c < SIDE;
      // The next joints around, so four flat cells draw as one smooth curve until something breaks.
      const smooth = side && this.#hurt[c] === 0;
      const a0 = smooth ? joint(i, j - 1) : a, e1 = smooth ? joint(i, j + 2) : e, b0 = smooth ? joint(i + 1, j - 1) : b, d1 = smooth ? joint(i + 1, j + 2) : d;
      for (let v = 0; v <= FINE; v++) {
        const t = v / FINE, t2 = t * t, t3 = t2 * t;
        const w0 = smooth ? (-t3 + 2 * t2 - t) / 2 : 0, w1 = smooth ? (3 * t3 - 5 * t2 + 2) / 2 : 1 - t, w2 = smooth ? (-3 * t3 + 4 * t2 + t) / 2 : t, w3 = smooth ? (t3 - t2) / 2 : 0;
        for (let k = 0; k < 3; k++) {
          const left = w0 * p[a0 * 3 + k]! + w1 * p[a * 3 + k]! + w2 * p[e * 3 + k]! + w3 * p[e1 * 3 + k]!;
          const right = w0 * p[b0 * 3 + k]! + w1 * p[b * 3 + k]! + w2 * p[d * 3 + k]! + w3 * p[d1 * 3 + k]!;
          for (let u = 0; u <= FINE; u++) grid[(u * (FINE + 1) + v) * 3 + k] = (left + (right - left) * u / FINE) * KM;
        }
      }
      for (let k = 0; k < FINE * FINE; k++) {
        const plate = c * FINE * FINE + k;
        if (this.#loose[plate]) { if (this.#loose[plate] === 1) this.#plate(sim, plate, dt); continue; }
        const u = Math.floor(k / FINE), v = k % FINE, g = (u * (FINE + 1) + v) * 3, row = (FINE + 1) * 3, o = plate * 12;
        for (let q = 0; q < 3; q++) {
          s[o + q] = grid[g + q]!; s[o + 3 + q] = grid[g + row + q]!;
          s[o + 6 + q] = grid[g + row + 3 + q]!; s[o + 9 + q] = grid[g + 3 + q]!;
        }
      }
    }
    (this.#geometry.getAttribute('position') as T.BufferAttribute).needsUpdate = true;
    this.#plating.visible = this.#puffs.visible = !this.structure;
    this.#beams(sim);
    this.#rubble(sim);
    this.#dust(camera, dt);
  }

  #beams(sim: ColonyCrash): void {
    const { ratio } = sim.world.snapshot().beams, p = sim.shown, m = new T.Matrix4(), colour = new T.Color();
    const a = new T.Vector3(), b = new T.Vector3(), z = new T.Vector3(), x = new T.Vector3(), y = new T.Vector3();
    let n = 0;
    const bar = (from: T.Vector3, to: T.Vector3, width: number): void => {
      z.subVectors(to, from);
      x.set(z.z, 0.3 * z.x, -z.x).cross(z).normalize();
      y.crossVectors(z, x).normalize();
      m.makeBasis(x.multiplyScalar(width), y.multiplyScalar(width), z).setPosition(from);
      this.#girders.setMatrixAt(n, m);
      this.#girders.setColorAt(n++, colour);
    };
    for (const k of this.#drawn) {
      const s = sim.hull.beams[k]!, broken = sim.broken[k] === 1;
      // With the plating on, only the frames show, plus the stumps of whatever snapped.
      if (!this.structure && !broken && (Math.floor(s.a / AROUND) !== Math.floor(s.b / AROUND) || this.#cellsOf[k]!.length !== 2)) continue;
      a.fromArray(p, s.a * 3).multiplyScalar(KM);
      b.fromArray(p, s.b * 3).multiplyScalar(KM);
      if (this.structure) {
        if (broken || sim.settled[s.a] || sim.settled[s.b]) continue;
        const load = Math.min(1, Math.abs(ratio[k]!));
        colour.setHSL(0.55 - 0.55 * load, 0.85, 0.45 + 0.1 * load);
        bar(a, b, 0.05);
      } else if (broken) {
        const l = a.distanceTo(b) || 1, reach = Math.min(l, 1.4) * (0.12 + 0.22 * scatter(k)), mid = new T.Vector3();
        colour.set(0x4b4038);
        mid.lerpVectors(a, b, Math.min(0.5, reach / l)); if (a.y > 0.7) bar(a, mid, 0.04);
        mid.lerpVectors(b, a, Math.min(0.5, reach / l)); if (b.y > 0.7) bar(b, mid, 0.04);
      } else { colour.set(0x747b82); bar(a, b, 0.06); }
    }
    this.#girders.count = n;
    this.#girders.instanceMatrix.needsUpdate = true;
    if (this.#girders.instanceColor) this.#girders.instanceColor.needsUpdate = true;
  }

  #dust(camera: T.Camera, dt: number): void {
    const f = this.#puff, m = new T.Matrix4(), size = new T.Vector3(), at = new T.Vector3();
    for (let n = 0; n < PUFFS; n++) {
      const o = n * 9, life = Math.abs(f[o + 8]!), hot = f[o + 8]! < 0;
      if (f[o + 7]! > 0) {
        f[o + 7]! -= dt;
        const drag = Math.exp(-(hot ? 0.3 : 0.11) * dt);
        for (let k = 0; k < 3; k++) { f[o + k]! += f[o + 3 + k]! * dt; f[o + 3 + k]! *= drag; }
        f[o + 6]! += (hot ? 90 : 55) * dt;
      }
      const left = life > 0 ? Math.max(0, f[o + 7]! / life) : 0, s = left > 0 ? f[o + 6]! * KM * 2 : 0;
      m.compose(at.set(f[o]!, Math.max(f[o + 1]!, f[o + 6]! * 0.35), f[o + 2]!).multiplyScalar(KM), camera.quaternion, size.set(s, s, s));
      this.#puffs.setMatrixAt(n, m);
      const shade = 0.75 + 0.35 * scatter(n);
      this.#fade.set(hot ? [3, 0.7 + left * 0.8, 0.15, left] : [0.5 * shade, 0.41 * shade, 0.31 * shade, 0.75 * Math.min(1, left * 1.4, (1 - left) * 12)], n * 4);
    }
    this.#puffs.instanceMatrix.needsUpdate = true;
    (this.#puffs.geometry.getAttribute('tint') as T.InstancedBufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.traverse(o => {
      if (!(o instanceof T.Mesh)) return;
      o.geometry.dispose();
      const m = o.material as T.MeshStandardMaterial;
      m.map?.dispose();
      m.dispose();
    });
  }
}
