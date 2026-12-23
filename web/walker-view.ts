/**
 * Purpose: draws a WalkerCrash, a unit to 100 m: the legs, the deck and its plating, and houses either side for scale.
 * Value: the size and the gait can be seen.
 * Notes: the plating, feet and houses are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter } from '../src/mega-crash.ts';
import type { Part, WalkerCrash } from '../src/walker-crash.ts';
import { Panels, groundMap } from './wreck-view.ts';

export const UNIT = 0.01;
/** How thick each part is drawn, scene units, and its colour. */
const LOOK: Record<Part, [number, number]> = { deck: [0.035, 0x6d727a], thigh: [0.055, 0xc8942f], shin: [0.055, 0x8b9096], jib: [0.028, 0xb5532f], cable: [0.012, 0x22242a], house: [0.012, 0x6b5c50] };

export class WalkerView {
  readonly group = new T.Group();
  /** Colours every beam by its load. */
  structure = false;
  readonly #girders: T.InstancedMesh;
  readonly #plates: Panels;
  readonly #feet: T.InstancedMesh;
  readonly #homes: Panels;
  /** The load and the counterweight. */
  readonly #blocks: T.Mesh[];

  constructor(sim: WalkerCrash) {
    // The deck's joints run two layers of three rows of four.
    const at = (layer: number, x: number, z: number): number => sim.hull.deck[layer * 12 + x * 4 + z]!;
    const cells: [number, number, number, number][] = [];
    for (let layer = 0; layer < 2; layer++) for (let x = 0; x < 2; x++) for (let z = 0; z < 3; z++) cells.push([at(layer, x, z), at(layer, x + 1, z), at(layer, x + 1, z + 1), at(layer, x, z + 1)]);
    for (let x = 0; x < 2; x++) for (const z of [0, 3]) cells.push([at(0, x, z), at(0, x + 1, z), at(1, x + 1, z), at(1, x, z)]);
    for (const x of [0, 2]) for (let z = 0; z < 3; z++) cells.push([at(0, x, z), at(0, x, z + 1), at(1, x, z + 1), at(1, x, z)]);
    this.#plates = new Panels(sim, cells, 2, UNIT, new T.MeshStandardMaterial({ color: 0xc8942f, side: T.DoubleSide, flatShading: true, roughness: 0.6, metalness: 0.2 }), 0.3);
    // Four walls and a roof to each house.
    const walls = sim.hull.houses.flatMap(h => [[0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7], [4, 5, 6, 7]].map(f => f.map(i => h[i]!) as [number, number, number, number]));
    this.#homes = new Panels(sim, walls, 1, UNIT, new T.MeshStandardMaterial({ color: 0xc9b39b, side: T.DoubleSide, flatShading: true, roughness: 0.9 }), 0.3);
    this.#blocks = ([[0.24, 0x2f6f8f], [0.3, 0x44474e]] as const).map(([size, color]) => {
      const block = new T.Mesh(new T.BoxGeometry(size, size, size), new T.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.2 }));
      block.castShadow = true;
      return block;
    });
    this.#girders = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1).translate(0, 0, 0.5), new T.MeshStandardMaterial({ roughness: 0.55, metalness: 0.3 }), sim.hull.beams.length);
    this.#girders.frustumCulled = false;
    this.#girders.castShadow = true;
    this.#feet = new T.InstancedMesh(new T.CylinderGeometry(0.09, 0.14, 0.1, 16), new T.MeshStandardMaterial({ color: 0x33363c, roughness: 0.7 }), sim.hull.feet.length * 2);
    this.#feet.frustumCulled = false;
    this.#feet.castShadow = true;

    const ground = groundMap();
    ground.repeat.set(60, 60);
    const plain = new T.Mesh(new T.PlaneGeometry(1200, 1200).rotateX(-Math.PI / 2), new T.MeshStandardMaterial({ map: ground, roughness: 1 }));
    plain.receiveShadow = true;
    // Houses either side of the way, so there is something to measure it against.
    const houses = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new T.MeshStandardMaterial({ roughness: 0.9 }), 240);
    const m = new T.Matrix4(), colour = new T.Color();
    for (let i = 0; i < houses.count; i++) {
      const side = i % 2 ? 1 : -1, high = 0.08 + 0.3 * scatter(i * 3 + 2) ** 2;
      m.makeScale(0.12 + 0.16 * scatter(i * 3), high, 0.12 + 0.16 * scatter(i * 3 + 1))
        .setPosition(-6 + 0.11 * i + 0.3 * scatter(i + 900), 0, side * (3.6 + 2.5 * scatter(i + 500)));
      houses.setMatrixAt(i, m);
      houses.setColorAt(i, colour.setHSL(0.07 + 0.08 * scatter(i + 77), 0.2, 0.45 + 0.2 * scatter(i + 33)));
    }
    houses.castShadow = houses.receiveShadow = true;
    this.group.add(plain, houses, this.#plates.mesh, this.#homes.mesh, ...this.#blocks, this.#girders, this.#feet);
  }

  /** Lets go of plates beside broken beams. Call after every step. */
  sample(sim: WalkerCrash): void { this.#plates.sample(sim); this.#homes.sample(sim); }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: WalkerCrash, dt: number): void {
    this.#plates.update(sim, dt);
    this.#homes.update(sim, dt);
    [sim.hull.hook, sim.hull.counter].forEach((n, i) => this.#blocks[i]!.position.fromArray(sim.shown, n * 3).multiplyScalar(UNIT));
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
    sim.hull.feet.flat().forEach((joint, i) => this.#feet.setMatrixAt(i, m.makeTranslation(p[joint * 3]! * UNIT, p[joint * 3 + 1]! * UNIT - 0.02, p[joint * 3 + 2]! * UNIT)));
    this.#feet.instanceMatrix.needsUpdate = true;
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
