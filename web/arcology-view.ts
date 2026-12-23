/**
 * Purpose: draws an ArcologyCrash, a unit to 100 m: the frame, floor slabs, outer walls, the falling block, fire and dust.
 * Value: the walls come away where beams break, so the storeys can be seen landing on each other.
 * Notes: the walls, slabs, fire and dust are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter } from '../src/mega-crash.ts';
import type { ArcologyCrash, Part } from '../src/arcology-crash.ts';
import { Dust, Panels, RubbleMesh, canvas, groundMap } from './wreck-view.ts';

export const UNIT = 0.01;
/** How thick each part is drawn, scene units, and its colour. */
const LOOK: Record<Part, [number, number]> = {
  column: [0.09, 0x6d727a], floor: [0.06, 0x8b9096], brace: [0.035, 0x767b83], block: [0.16, 0x3c4048],
};

export class ArcologyView {
  readonly group = new T.Group();
  readonly #girders: T.InstancedMesh;
  readonly #slabs: Panels;
  readonly #walls: Panels;
  readonly #dust = new Dust(UNIT, 4);
  readonly #rubble = new RubbleMesh(UNIT, 0.35);
  #seed = 1;
  #fired = 0;
  /** Colours every beam by its load. */
  structure = false;

  constructor(sim: ArcologyCrash) {
    const windows = canvas(64, 64, g => {
      g.fillStyle = '#8b8e95'; g.fillRect(0, 0, 64, 64);
      g.fillStyle = '#33404f';
      for (let x = 6; x < 64; x += 20) for (let y = 8; y < 64; y += 18) g.fillRect(x, y, 12, 10);
    });
    this.#slabs = new Panels(sim, sim.hull.slabs, 3, UNIT, new T.MeshStandardMaterial({ color: 0xa8a49a, side: T.DoubleSide, flatShading: true, roughness: 0.95 }), 0.3);
    this.#walls = new Panels(sim, sim.hull.walls, 4, UNIT, new T.MeshStandardMaterial({ map: windows, side: T.DoubleSide, flatShading: true, roughness: 0.7 }), 0.4);
    this.#girders = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1).translate(0, 0, 0.5), new T.MeshStandardMaterial({ roughness: 0.6, metalness: 0.25 }), sim.hull.beams.length);
    this.#girders.frustumCulled = false;
    this.#girders.castShadow = true;
    const ground = groundMap();
    ground.repeat.set(30, 30);
    const plain = new T.Mesh(new T.PlaneGeometry(600, 600).rotateX(-Math.PI / 2), new T.MeshStandardMaterial({ map: ground, roughness: 1 }));
    plain.receiveShadow = true;
    this.group.add(this.#walls.mesh, this.#slabs.mesh, this.#girders, this.#dust.mesh, plain, this.#rubble.mesh);
  }

  #random(): number { return scatter(this.#seed++); }

  /** Lets go of slabs and walls, and raises fire and dust. Call after every step. */
  sample(sim: ArcologyCrash): void {
    const p = sim.pos, w = sim.was;
    this.#slabs.sample(sim);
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
  update(sim: ArcologyCrash, camera: T.Camera, dt: number): void {
    this.#slabs.update(sim, dt);
    this.#walls.update(sim, dt);
    this.#slabs.mesh.visible = this.#walls.mesh.visible = !this.structure;
    this.#beams(sim);
    this.#rubble.update(sim);
    this.#dust.update(camera, dt);
  }

  #beams(sim: ArcologyCrash): void {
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
