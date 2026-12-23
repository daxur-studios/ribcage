/**
 * Purpose: draws an ArcologyCrash, a unit to 100 m: the frame, floor slabs, outer walls, the falling block, fire and dust.
 * Value: the walls come away where beams break, so the storeys can be seen landing on each other.
 * Notes: the walls, slabs, fire and dust are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter } from '../src/mega-crash.ts';
import type { ArcologyCrash, Part } from '../src/arcology-crash.ts';
import {
  Dust,
  Panels,
  RubbleMesh,
  createGirderMesh,
  createGroundPlain,
  disposeGroup,
  emitBlastPlume,
  emitBreakDust,
  emitGroundDust,
  updateGirders,
  windowFacadeMap,
} from './wreck-view.ts';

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
    this.#slabs = new Panels(sim, sim.hull.slabs, 3, UNIT, new T.MeshStandardMaterial({ color: 0xa8a49a, side: T.DoubleSide, flatShading: true, roughness: 0.95 }), 0.3);
    this.#walls = new Panels(sim, sim.hull.walls, 4, UNIT, new T.MeshStandardMaterial({ map: windowFacadeMap(), side: T.DoubleSide, flatShading: true, roughness: 0.7 }), 0.4);
    this.#girders = createGirderMesh(sim.hull.beams.length);
    this.group.add(this.#walls.mesh, this.#slabs.mesh, this.#girders, this.#dust.mesh, createGroundPlain(), this.#rubble.mesh);
  }

  #random = (): number => scatter(this.#seed++);

  /** Lets go of slabs and walls, and raises fire and dust. Call after every step. */
  sample(sim: ArcologyCrash): void {
    this.#slabs.sample(sim);
    this.#walls.sample(sim);
    emitBreakDust(this.#dust, sim, this.#random);
    if (sim.fired && sim.fired !== this.#fired) {
      this.#fired = sim.fired;
      emitBlastPlume(this.#dust, sim.charge as [number, number, number], this.#random);
    }
    emitGroundDust(this.#dust, sim, this.#random);
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: ArcologyCrash, camera: T.Camera, dt: number): void {
    this.#slabs.update(sim, dt);
    this.#walls.update(sim, dt);
    this.#slabs.mesh.visible = this.#walls.mesh.visible = !this.structure;
    updateGirders(this.#girders, sim, UNIT, this.structure, k => LOOK[sim.hull.part[k]!]);
    this.#rubble.update(sim);
    this.#dust.update(camera, dt);
  }

  dispose(): void {
    disposeGroup(this.group);
  }
}
