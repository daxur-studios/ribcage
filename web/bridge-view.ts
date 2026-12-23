/**
 * Purpose: draws a BridgeCrash, a unit to 100 m: cables, hangers, towers, the road on the deck, the falling block,
 * fire and dust.
 * Value: each live beam is drawn as what it is, so the eye can follow what gives first.
 * Notes: the road slabs, fire and dust are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter } from '../src/mega-crash.ts';
import { STATIONS, type BridgeCrash, type Part } from '../src/bridge-crash.ts';
import { Dust, Panels, RubbleMesh, canvas, groundMap } from './wreck-view.ts';

export const UNIT = 0.01;
/** How thick each part is drawn, scene units, and its colour. */
const LOOK: Record<Part, [number, number]> = {
  cable: [0.05, 0xc0492f], hanger: [0.012, 0x8a3b2a], deck: [0.03, 0x76808a], tower: [0.07, 0xb24530], block: [0.11, 0x3c4048],
};

export class BridgeView {
  readonly group = new T.Group();
  readonly #girders: T.InstancedMesh;
  readonly #road: Panels;
  /** Containers stacked where the weight is piled on; they show how much. */
  readonly #crates: T.InstancedMesh;
  readonly #dust = new Dust(UNIT, 4);
  readonly #rubble = new RubbleMesh(UNIT, 0.35);
  #seed = 1;
  #fired = 0;
  /** Colours every beam by its load. */
  structure = false;

  constructor(sim: BridgeCrash) {
    const tarmac = canvas(64, 64, g => {
      g.fillStyle = '#4a4d52'; g.fillRect(0, 0, 64, 64);
      g.fillStyle = '#d9d6c8'; g.fillRect(0, 30, 40, 3);
      g.fillStyle = '#9a9d9f'; g.fillRect(0, 0, 64, 2); g.fillRect(0, 62, 64, 2);
    });
    const { deck } = sim.hull;
    this.#road = new Panels(sim, Array.from({ length: STATIONS - 1 }, (_, i) => [deck(i, 0, 0), deck(i + 1, 0, 0), deck(i + 1, 1, 0), deck(i, 1, 0)] as const),
      4, UNIT, new T.MeshStandardMaterial({ map: tarmac, side: T.DoubleSide, flatShading: true, roughness: 0.9 }), 0.15);
    this.#girders = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1).translate(0, 0, 0.5), new T.MeshStandardMaterial({ roughness: 0.6, metalness: 0.25 }), sim.hull.beams.length);
    this.#girders.frustumCulled = false;
    this.#girders.castShadow = true;
    this.#crates = new T.InstancedMesh(new T.BoxGeometry(0.6, 1, 0.22).translate(0, 0.5, 0), new T.MeshStandardMaterial({ color: 0xd8a23a, roughness: 0.8 }), sim.loaded.length);
    this.#crates.frustumCulled = false;
    this.#crates.castShadow = true;
    this.#crates.count = 0;
    const ground = groundMap();
    ground.repeat.set(30, 30);
    const plain = new T.Mesh(new T.PlaneGeometry(600, 600).rotateX(-Math.PI / 2), new T.MeshStandardMaterial({ map: ground, roughness: 1 }));
    plain.receiveShadow = true;
    this.group.add(this.#road.mesh, this.#crates, this.#girders, this.#dust.mesh, plain, this.#rubble.mesh);
  }

  #random(): number { return scatter(this.#seed++); }

  /** Lets go of road slabs, and raises fire and dust. Call after every step. */
  sample(sim: BridgeCrash): void {
    const p = sim.pos, w = sim.was;
    this.#road.sample(sim);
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
  update(sim: BridgeCrash, camera: T.Camera, dt: number): void {
    this.#road.update(sim, dt);
    this.#road.mesh.visible = !this.structure;
    this.#beams(sim);
    this.#stack(sim);
    this.#rubble.update(sim);
    this.#dust.update(camera, dt);
  }

  #stack(sim: BridgeCrash): void {
    let n = 0;
    const m = new T.Matrix4(), p = sim.shown;
    const riding = sim.loaded.filter(j => sim.carries(j));
    // 4,000 t on a joint is 10 m of containers.
    const high = riding.length ? sim.extra / 9810 / riding.length / 400 * UNIT : 0;
    if (high) for (const j of riding) this.#crates.setMatrixAt(n++, m.makeScale(1, high, 1).setPosition(p[j * 3]! * UNIT, p[j * 3 + 1]! * UNIT, p[j * 3 + 2]! * 0.6 * UNIT));
    this.#crates.count = n;
    this.#crates.instanceMatrix.needsUpdate = true;
  }

  #beams(sim: BridgeCrash): void {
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
