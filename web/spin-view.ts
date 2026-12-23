/**
 * Purpose: draws a SpinCrash, a unit to 100 m: the arm, its bearing frames, the casing with its back wall, and the payload with its trail.
 * Value: the size, the speed and what each failure does can be seen.
 * Notes: the wall plates, ground buildings, axle drum and trail are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter } from '../src/mega-crash.ts';
import { AXLE, type Part, type SpinCrash } from '../src/spin-crash.ts';
import { Panels, groundMap } from './wreck-view.ts';

export const UNIT = 0.01;
/** How thick each part is drawn, scene units, and its colour. */
const LOOK: Record<Part, [number, number]> = { arm: [0.022, 0xd8d5cc], hub: [0.08, 0x44474e], support: [0.075, 0x8b9096], casing: [0.028, 0x3f6f8c], payload: [0.035, 0xd2602c], hold: [0.02, 0x22242a] };
/** Points kept in the payload's trail. */
const TRAIL = 90;

export class SpinView {
  readonly group = new T.Group();
  /** Colours every beam by its load. */
  structure = false;
  readonly #girders: T.InstancedMesh;
  /** The back wall of the casing. */
  readonly #plates: Panels;
  readonly #drum: T.Mesh;
  readonly #shell: T.Mesh;
  readonly #trail: T.Line;
  readonly #points: T.Vector3[] = [];

  constructor(sim: SpinCrash) {
    const rings = sim.hull.rings;
    const cells = rings.map((r, s) => {
      const next = rings[(s + 1) % rings.length]!;
      return [r[0]!, r[2]!, next[2]!, next[0]!] as [number, number, number, number];
    });
    this.#plates = new Panels(sim, cells, 2, UNIT, new T.MeshStandardMaterial({ color: 0x5f87a0, side: T.DoubleSide, flatShading: true, roughness: 0.6, metalness: 0.3 }), 0.4);
    this.#drum = new T.Mesh(new T.CylinderGeometry(0.14, 0.14, 0.8, 24).rotateX(Math.PI / 2), new T.MeshStandardMaterial({ color: 0x2c2f36, roughness: 0.5, metalness: 0.5 }));
    this.#shell = new T.Mesh(new T.CapsuleGeometry(0.055, 0.1, 4, 12), new T.MeshStandardMaterial({ color: 0xe8702c, roughness: 0.4, metalness: 0.3 }));
    this.#drum.castShadow = this.#shell.castShadow = true;
    this.#trail = new T.Line(new T.BufferGeometry(), new T.LineBasicMaterial({ color: 0xfff2d0 }));
    this.#trail.frustumCulled = false;
    this.#girders = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1).translate(0, 0, 0.5), new T.MeshStandardMaterial({ roughness: 0.55, metalness: 0.3 }), sim.hull.beams.length);
    this.#girders.frustumCulled = false;
    this.#girders.castShadow = true;

    const ground = groundMap();
    ground.repeat.set(60, 60);
    const plain = new T.Mesh(new T.PlaneGeometry(1200, 1200).rotateX(-Math.PI / 2), new T.MeshStandardMaterial({ map: ground, roughness: 1 }));
    plain.receiveShadow = true;
    // Buildings well back from it, so there is something to measure it against.
    const houses = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new T.MeshStandardMaterial({ roughness: 0.9 }), 160);
    const m = new T.Matrix4(), colour = new T.Color();
    for (let i = 0; i < houses.count; i++) {
      const high = 0.08 + 0.3 * scatter(i * 3 + 2) ** 2;
      m.makeScale(0.12 + 0.16 * scatter(i * 3), high, 0.12 + 0.16 * scatter(i * 3 + 1))
        .setPosition(-8 + 0.1 * i + 0.3 * scatter(i + 900), 0, -(3 + 4 * scatter(i + 500)));
      houses.setMatrixAt(i, m);
      houses.setColorAt(i, colour.setHSL(0.07 + 0.08 * scatter(i + 77), 0.2, 0.45 + 0.2 * scatter(i + 33)));
    }
    houses.castShadow = houses.receiveShadow = true;
    this.group.add(plain, houses, this.#plates.mesh, this.#drum, this.#shell, this.#trail, this.#girders);
  }

  /** Lets go of plates beside broken beams and lengthens the trail. Call after every step. */
  sample(sim: SpinCrash): void {
    this.#plates.sample(sim);
    this.#points.push(new T.Vector3(...sim.payloadAt).multiplyScalar(UNIT));
    if (this.#points.length > TRAIL) this.#points.shift();
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: SpinCrash, _camera: T.PerspectiveCamera, dt: number): void {
    this.#plates.update(sim, dt);
    const [a0, a1] = sim.hull.axle;
    this.#drum.position.set(0, (sim.shown[a0! * 3 + 1]! + sim.shown[a1! * 3 + 1]!) / 2 * UNIT, 0);
    // The shell points from its tail joints to its nose on the arm, and along its flight once let go.
    const [nose, ...tail] = sim.hull.payload;
    const tip = new T.Vector3().fromArray(sim.shown, nose! * 3).multiplyScalar(UNIT);
    const back = tail.reduce((sum, n) => sum.add(new T.Vector3().fromArray(sim.shown, n * 3)), new T.Vector3()).multiplyScalar(UNIT / tail.length);
    this.#shell.position.addVectors(tip, back).multiplyScalar(0.5);
    const flying = sim.released && this.#points.length > 1;
    const way = flying ? new T.Vector3().subVectors(this.#points[this.#points.length - 1]!, this.#points[this.#points.length - 2]!) : tip.sub(back);
    if (way.lengthSq() > 1e-9) this.#shell.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), way.normalize());
    this.#trail.visible = flying;
    if (flying) this.#trail.geometry.setFromPoints(this.#points);
    const p = sim.shown, m = new T.Matrix4(), colour = new T.Color(), { ratio } = sim.world.snapshot().beams;
    const a = new T.Vector3(), b = new T.Vector3(), z = new T.Vector3(), x = new T.Vector3(), y = new T.Vector3();
    let n = 0;
    for (let k = 0; k < sim.hull.beams.length; k++) {
      const s = sim.hull.beams[k]!;
      if (sim.broken[k]) continue;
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
      if (!(o instanceof T.Mesh || o instanceof T.Line)) return;
      o.geometry.dispose();
      const m = o.material as T.MeshStandardMaterial;
      m.map?.dispose();
      m.dispose();
    });
  }
}
