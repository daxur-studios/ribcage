/**
 * Purpose: draws a DomeCrash, a unit to 100 m: the lattice, the glass in it, the city under it, the falling
 * block, fire and dust.
 * Value: the frame stays visible through the glass, so the eye can follow what gives first.
 * Notes: the glass, walls, piled ash, fire and dust are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter } from '../src/mega-crash.ts';
import type { DomeCrash, Part } from '../src/dome-crash.ts';
import { Dust, Panels, RubbleMesh, canvas, groundMap } from './wreck-view.ts';

export const UNIT = 0.01;
/** How thick each part is drawn, scene units, and its colour. */
const LOOK: Record<Part, [number, number]> = {
  rib: [0.045, 0xe7ecef], ring: [0.04, 0xd5dde2], frame: [0.05, 0x6d727a], block: [0.11, 0x3c4048],
};

export class DomeView {
  readonly group = new T.Group();
  readonly #girders: T.InstancedMesh;
  readonly #glass: Panels;
  readonly #walls: Panels;
  /** Ash heaped where the weight is piled on; it shows how much. */
  readonly #heaps: T.InstancedMesh;
  readonly #dust = new Dust(UNIT, 4);
  readonly #rubble = new RubbleMesh(UNIT, 0.35);
  #seed = 1;
  #fired = 0;
  /** Colours every beam by its load. */
  structure = false;

  constructor(sim: DomeCrash) {
    const windows = canvas(64, 64, g => {
      g.fillStyle = '#8b8e95'; g.fillRect(0, 0, 64, 64);
      g.fillStyle = '#33404f';
      for (let x = 6; x < 64; x += 20) for (let y = 8; y < 64; y += 18) g.fillRect(x, y, 12, 10);
    });
    this.#glass = new Panels(sim, sim.hull.roof, 3, UNIT, new T.MeshStandardMaterial({ color: 0x9fd4ee, transparent: true, opacity: 0.2, depthWrite: false, side: T.DoubleSide, flatShading: true, roughness: 0.15, metalness: 0.3 }), 0.5);
    this.#glass.mesh.castShadow = false;
    this.#walls = new Panels(sim, sim.hull.walls, 2, UNIT, new T.MeshStandardMaterial({ map: windows, side: T.DoubleSide, flatShading: true, roughness: 0.8 }), 0.35);
    this.#girders = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1).translate(0, 0, 0.5), new T.MeshStandardMaterial({ roughness: 0.6, metalness: 0.25 }), sim.hull.beams.length);
    this.#girders.frustumCulled = false;
    this.#girders.castShadow = true;
    this.#heaps = new T.InstancedMesh(new T.ConeGeometry(0.5, 1, 9).translate(0, 0.5, 0), new T.MeshStandardMaterial({ color: 0x57524c, roughness: 1 }), sim.hull.crown.length);
    this.#heaps.frustumCulled = false;
    this.#heaps.castShadow = true;
    this.#heaps.count = 0;
    const ground = groundMap();
    ground.repeat.set(30, 30);
    const plain = new T.Mesh(new T.PlaneGeometry(600, 600).rotateX(-Math.PI / 2), new T.MeshStandardMaterial({ map: ground, roughness: 1 }));
    plain.receiveShadow = true;
    this.group.add(this.#walls.mesh, this.#heaps, this.#girders, this.#glass.mesh, this.#dust.mesh, plain, this.#rubble.mesh);
  }

  #random(): number { return scatter(this.#seed++); }

  /** Lets go of glass and walls, and raises fire and dust. Call after every step. */
  sample(sim: DomeCrash): void {
    const p = sim.pos, w = sim.was;
    this.#glass.sample(sim);
    this.#walls.sample(sim);
    for (const n of sim.fresh) {
      const { a, b } = sim.hull.beams[n]!;
      if (this.#random() < 0.3) this.#dust.emit((p[a * 3]! + p[b * 3]!) / 2, (p[a * 3 + 1]! + p[b * 3 + 1]!) / 2, (p[a * 3 + 2]! + p[b * 3 + 2]!) / 2,
        0, 4, 0, 14 + 12 * this.#random(), 4 + 4 * this.#random(), false);
    }
    if (sim.fired && sim.fired !== this.#fired) {
      this.#fired = sim.fired;
      const [x, y, z] = sim.charge as [number, number, number];
      for (let k = 0; k < 160; k++) {
        const a = this.#random() * 6.283, up = this.#random(), speed = 40 + 120 * this.#random(), hot = k < 60;
        this.#dust.emit(x, y, z, speed * Math.cos(a) * (1 - up * 0.6), speed * up, speed * Math.sin(a) * (1 - up * 0.6),
          (hot ? 25 : 40) + 30 * this.#random(), (hot ? 1.5 : 6) + 3 * this.#random(), hot);
      }
    }
    if (!sim.impact) return;
    for (let n = 0; n < p.length / 3; n++) {
      if (sim.settled[n] || p[n * 3 + 1]! > sim.rest[n]! + 30 + sim.groundAt(p[n * 3]!, p[n * 3 + 2]!)) continue;
      const vx = (p[n * 3]! - w[n * 3]!) / sim.dt, vy = (p[n * 3 + 1]! - w[n * 3 + 1]!) / sim.dt, vz = (p[n * 3 + 2]! - w[n * 3 + 2]!) / sim.dt;
      const speed = Math.hypot(vx, vy, vz);
      if (speed < 8 || this.#random() > speed / 200) continue;
      const a = this.#random() * 6.283, out = 10 + 0.5 * speed * this.#random();
      this.#dust.emit(p[n * 3]!, 15, p[n * 3 + 2]!, vx * 0.3 + out * Math.cos(a), 4 + 0.2 * speed * this.#random(), vz * 0.3 + out * Math.sin(a), 25 + 30 * this.#random(), 8 + 10 * this.#random(), false);
    }
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: DomeCrash, camera: T.Camera, dt: number): void {
    this.#glass.update(sim, dt);
    this.#walls.update(sim, dt);
    this.#glass.mesh.visible = this.#walls.mesh.visible = !this.structure;
    this.#beams(sim);
    this.#stack(sim);
    this.#rubble.update(sim);
    this.#dust.update(camera, dt);
  }

  #stack(sim: DomeCrash): void {
    let n = 0;
    const m = new T.Matrix4(), p = sim.shown;
    const riding = sim.hull.crown.filter(j => sim.carries(j));
    // 4,000 t on a joint is a heap 40 m high.
    const high = riding.length ? Math.min(0.7, sim.extra / 9810 / riding.length / 4000 * 0.4) : 0;
    if (high) for (const j of riding) this.#heaps.setMatrixAt(n++, m.makeScale(high * 2.2, high, high * 2.2).setPosition(p[j * 3]! * UNIT, p[j * 3 + 1]! * UNIT, p[j * 3 + 2]! * UNIT));
    this.#heaps.count = n;
    this.#heaps.instanceMatrix.needsUpdate = true;
  }

  #beams(sim: DomeCrash): void {
    const { ratio } = sim.world.snapshot().beams, p = sim.shown, m = new T.Matrix4(), colour = new T.Color();
    const a = new T.Vector3(), b = new T.Vector3(), z = new T.Vector3(), x = new T.Vector3(), y = new T.Vector3();
    let n = 0;
    for (let k = 0; k < sim.hull.beams.length; k++) {
      const s = sim.hull.beams[k]!;
      if (sim.broken[k] || sim.settled[s.a] || sim.settled[s.b]) continue;
      a.fromArray(p, s.a * 3).multiplyScalar(UNIT);
      b.fromArray(p, s.b * 3).multiplyScalar(UNIT);
      z.subVectors(b, a);
      x.set(z.z + 1e-3, 0.3 * z.x, -z.x).cross(z).normalize();
      y.crossVectors(z, x).normalize();
      const [width, paint] = LOOK[sim.hull.part[k]!];
      m.makeBasis(x.multiplyScalar(width), y.multiplyScalar(width), z).setPosition(a);
      if (this.structure) { const load = Math.min(1, Math.abs(ratio[k]!)); colour.setHSL(0.55 - 0.55 * load, 0.85, 0.45 + 0.1 * load); }
      else colour.set(paint);
      this.#girders.setMatrixAt(n, m);
      this.#girders.setColorAt(n++, colour);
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
