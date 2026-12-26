/**
 * Purpose: draws a ColonyCrash in kilometres: hull plating, girders, torn plates and dust.
 * Value: about 800 real joints look like 14,000 plates, so the wreck reads as something huge.
 * Notes: plating bends with the joints and lets go only beside beams that really broke. Loose plates and dust
 * are drawing only: they fall, but push on nothing.
 */
import * as T from 'three/webgpu';
import { AROUND, DT, HUBS, RINGS, joint, scatter, type ColonyCrash } from '../src/colony-crash.ts';
import { Dust, RubbleMesh, canvas, groundMap } from './wreck-view.ts';

const KM = 0.001;
/** Plates per cell, each way. */
const FINE = 4;
const SIDE = (RINGS - 1) * AROUND;
const CELLS = SIDE + 2 * AROUND;
const PLATES = CELLS * FINE * FINE;
/** Damage count of a cell with no plates left on it. */
const GONE = 255;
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
  readonly #dust = new Dust(KM);
  readonly #rubble = new RubbleMesh(KM);
  #seed = 1;
  /** Shows the live beams, coloured by load, in place of the plating. */
  structure = false;

  /** Corners of every plate, km: four points each, `FINE` by `FINE` plates to a cell. */
  get plates(): Float32Array { return this.#skin; }

  readonly #linger: number;

  /** `plain`: draw the flat ground and the rubble on it. Without it there is no air either, and dust soon falls back. */
  constructor(sim: ColonyCrash, plain = true) {
    this.#linger = plain ? 1 : 0.25;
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

    this.group.add(this.#plating, this.#girders, this.#dust.mesh);
    if (!plain) return;
    const ground = groundMap();
    ground.repeat.set(36, 36);
    const flat = new T.Mesh(new T.PlaneGeometry(1200, 1200).rotateX(-Math.PI / 2), new T.MeshStandardMaterial({ map: ground, roughness: 1 }));
    flat.receiveShadow = true;
    this.group.add(flat, this.#rubble.mesh);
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
      if (this.#cellsOf[n]!.length && this.#random() < 0.35) this.#dust.emit(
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
      this.#dust.emit(p[n * 3]!, 120, p[n * 3 + 2]!, vx * 0.3 + out * Math.cos(a), 25 + 0.3 * speed * this.#random(), vz * 0.3 + out * Math.sin(a), 600 + 900 * this.#random(), (24 + 30 * this.#random()) * this.#linger, false);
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
      if (falling) v[o + 1]! -= sim.gravity * dt;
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
    this.#plating.visible = this.#dust.mesh.visible = !this.structure;
    this.#beams(sim);
    this.#rubble.update(sim);
    this.#dust.update(camera, dt);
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
