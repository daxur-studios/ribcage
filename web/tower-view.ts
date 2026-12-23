/**
 * Purpose: draws a TowerCrash, a unit to 100 m: glass on the four faces and the roof, the columns, loose panes and dust.
 * Value: about 250 real joints carry 4,000 panes, so the fall reads as a tower and not as a frame.
 * Notes: panes let go beside beams that really broke. Loose panes and dust are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter } from '../src/mega-crash.ts';
import { ROUND, STOREYS, at, type TowerCrash } from '../src/tower-crash.ts';
import {
  Dust,
  Panels,
  RubbleMesh,
  canvas,
  createGirderMesh,
  createGroundPlain,
  disposeGroup,
  emitBreakDust,
  emitGroundDust,
  updateGirders,
} from './wreck-view.ts';

export const UNIT = 0.01;
/** Panes per bay and storey, each way. */
const FINE = 4;
/** The faces, then the roof as three strips from one side to the other. */
const CELLS = STOREYS * ROUND + 3;
const TOWER_GIRDER_COLOR = 0x8a9198;

/** Joints at the corners of a cell, going round it. */
function corners(c: number): [number, number, number, number] {
  if (c < STOREYS * ROUND) {
    const i = Math.floor(c / ROUND), k = c % ROUND;
    return [at(i, k), at(i, k + 1), at(i + 1, k + 1), at(i + 1, k)];
  }
  // Across the roof: the south face's joints and their opposites on the north.
  const s = c - STOREYS * ROUND;
  return [at(STOREYS, s), at(STOREYS, s + 1), at(STOREYS, 8 - s), at(STOREYS, 9 - s)];
}

export class TowerView {
  readonly group = new T.Group();
  readonly #girders: T.InstancedMesh;
  readonly #glass: Panels;
  readonly #dust = new Dust(UNIT, 3);
  readonly #rubble = new RubbleMesh(UNIT, 0.35);
  #seed = 1;
  /** Shows the live beams, coloured by load, in place of the glass. */
  structure = false;

  constructor(sim: TowerCrash) {
    const window_ = canvas(64, 64, g => {
      g.fillStyle = '#c3c8cc'; g.fillRect(0, 0, 64, 64);
      const sky = g.createLinearGradient(0, 0, 40, 64);
      sky.addColorStop(0, '#7fa9c4'); sky.addColorStop(1, '#27455f');
      g.fillStyle = sky; g.fillRect(3, 9, 58, 52);
      g.fillStyle = '#9fb3c0'; g.fillRect(31, 9, 2, 52);
    });
    this.#glass = new Panels(sim, Array.from({ length: CELLS }, (_, c) => corners(c)), FINE, UNIT,
      new T.MeshStandardMaterial({ map: window_, side: T.DoubleSide, flatShading: true, roughness: 0.3, metalness: 0.45 }), 0.35);
    this.#girders = createGirderMesh(sim.hull.beams.length, { roughness: 0.7, metalness: 0.2 });
    this.group.add(this.#glass.mesh, this.#girders, this.#dust.mesh, createGroundPlain(), this.#rubble.mesh);
  }

  #random = (): number => scatter(this.#seed++);

  /** Lets go of panes beside broken beams, and raises dust. Call after every step. */
  sample(sim: TowerCrash): void {
    emitBreakDust(this.#dust, sim, this.#random, {
      chance: 0.5,
      minSize: 25,
      spreadSize: 20,
      minLife: 6,
      spreadLife: 6,
      filter: n => this.#glass.beside(n),
    });
    this.#glass.sample(sim);
    emitGroundDust(this.#dust, sim, this.#random, { y: 20, minSize: 35, spreadSize: 45, minLife: 10, spreadLife: 14 });
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: TowerCrash, camera: T.Camera, dt: number): void {
    this.#glass.update(sim, dt);
    this.#glass.mesh.visible = this.#dust.mesh.visible = !this.structure;
    updateGirders(this.#girders, sim, UNIT, this.structure, k => {
      // With the glass on, only the outer frame shows.
      if (!this.structure && !sim.hull.beams[k]!.skin) return null;
      return [this.structure ? 0.05 : 0.07, TOWER_GIRDER_COLOR];
    });
    this.#rubble.update(sim);
    this.#dust.update(camera, dt);
  }

  dispose(): void {
    disposeGroup(this.group);
  }
}
