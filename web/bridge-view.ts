/**
 * Purpose: draws a BridgeCrash, a unit to 100 m: cables, hangers, towers, the road on the deck, the falling block,
 * fire and dust.
 * Value: each live beam is drawn as what it is, so the eye can follow what gives first.
 * Notes: the road slabs, fire and dust are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter } from '../src/mega-crash.ts';
import { STATIONS, type BridgeCrash, type Part } from '../src/bridge-crash.ts';
import {
  Dust,
  Panels,
  RubbleMesh,
  canvas,
  createGirderMesh,
  createGroundPlain,
  disposeGroup,
  emitBlastPlume,
  emitBreakDust,
  emitGroundDust,
  updateGirders,
} from './wreck-view.ts';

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
    this.#girders = createGirderMesh(sim.hull.beams.length);
    this.#crates = new T.InstancedMesh(new T.BoxGeometry(0.6, 1, 0.22).translate(0, 0.5, 0), new T.MeshStandardMaterial({ color: 0xd8a23a, roughness: 0.8 }), sim.loaded.length);
    this.#crates.frustumCulled = false;
    this.#crates.castShadow = true;
    this.#crates.count = 0;
    this.group.add(this.#road.mesh, this.#crates, this.#girders, this.#dust.mesh, createGroundPlain(), this.#rubble.mesh);
  }

  #random = (): number => scatter(this.#seed++);

  /** Lets go of road slabs, and raises fire and dust. Call after every step. */
  sample(sim: BridgeCrash): void {
    this.#road.sample(sim);
    emitBreakDust(this.#dust, sim, this.#random);
    if (sim.fired && sim.fired !== this.#fired) {
      this.#fired = sim.fired;
      emitBlastPlume(this.#dust, sim.charge as [number, number, number], this.#random);
    }
    emitGroundDust(this.#dust, sim, this.#random);
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: BridgeCrash, camera: T.Camera, dt: number): void {
    this.#road.update(sim, dt);
    this.#road.mesh.visible = !this.structure;
    updateGirders(this.#girders, sim, UNIT, this.structure, k => LOOK[sim.hull.part[k]!]);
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

  dispose(): void {
    disposeGroup(this.group);
  }
}
