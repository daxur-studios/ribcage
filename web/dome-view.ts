/**
 * Purpose: draws a DomeCrash, a unit to 100 m: the lattice, the glass in it, the city under it, the falling
 * block, fire and dust.
 * Value: the frame stays visible through the glass, so the eye can follow what gives first.
 * Notes: the glass, walls, piled ash, fire and dust are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter } from '../src/mega-crash.ts';
import type { DomeCrash, Part } from '../src/dome-crash.ts';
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
    this.#glass = new Panels(sim, sim.hull.roof, 3, UNIT, new T.MeshStandardMaterial({ color: 0x9fd4ee, transparent: true, opacity: 0.2, depthWrite: false, side: T.DoubleSide, flatShading: true, roughness: 0.15, metalness: 0.3 }), 0.5);
    this.#glass.mesh.castShadow = false;
    this.#walls = new Panels(sim, sim.hull.walls, 2, UNIT, new T.MeshStandardMaterial({ map: windowFacadeMap(), side: T.DoubleSide, flatShading: true, roughness: 0.8 }), 0.35);
    this.#girders = createGirderMesh(sim.hull.beams.length);
    this.#heaps = new T.InstancedMesh(new T.ConeGeometry(0.5, 1, 9).translate(0, 0.5, 0), new T.MeshStandardMaterial({ color: 0x57524c, roughness: 1 }), sim.hull.crown.length);
    this.#heaps.frustumCulled = false;
    this.#heaps.castShadow = true;
    this.#heaps.count = 0;
    this.group.add(this.#walls.mesh, this.#heaps, this.#girders, this.#glass.mesh, this.#dust.mesh, createGroundPlain(), this.#rubble.mesh);
  }

  #random = (): number => scatter(this.#seed++);

  /** Lets go of glass and walls, and raises fire and dust. Call after every step. */
  sample(sim: DomeCrash): void {
    this.#glass.sample(sim);
    this.#walls.sample(sim);
    emitBreakDust(this.#dust, sim, this.#random);
    if (sim.fired && sim.fired !== this.#fired) {
      this.#fired = sim.fired;
      emitBlastPlume(this.#dust, sim.charge as [number, number, number], this.#random);
    }
    emitGroundDust(this.#dust, sim, this.#random);
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: DomeCrash, camera: T.Camera, dt: number): void {
    this.#glass.update(sim, dt);
    this.#walls.update(sim, dt);
    this.#glass.mesh.visible = this.#walls.mesh.visible = !this.structure;
    updateGirders(this.#girders, sim, UNIT, this.structure, k => LOOK[sim.hull.part[k]!]);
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

  dispose(): void {
    disposeGroup(this.group);
  }
}
