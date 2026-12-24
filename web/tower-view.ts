/**
 * Purpose: draws a TowerCrash, a unit to 100 m: glass on the four faces and the roof, the columns, loose panes and dust.
 * Value: about 250 real joints carry 4,000 panes, so the fall reads as a tower and not as a frame.
 * Notes: panes go when the simulation's own panels do. Once loose they fall and blow away, but hit nothing. Floors, inner walls and dust are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter } from '../src/mega-crash.ts';
import { FACES, FINE, STOREYS, floor, walls, type TowerCrash } from '../src/tower-crash.ts';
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
const TOWER_GIRDER_COLOR = 0x8a9198;

export class TowerView {
  readonly group = new T.Group();
  readonly #girders: T.InstancedMesh;
  readonly #glass: Panels;
  readonly #floors: Panels;
  readonly #walls: Panels;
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
    this.#glass = new Panels(sim, FACES, FINE, UNIT,
      new T.MeshStandardMaterial({ map: window_, side: T.DoubleSide, flatShading: true, roughness: 0.3, metalness: 0.45 }), 0, sim.clad);
    this.#floors = new Panels(sim, Array.from({ length: STOREYS - 1 }, (_, i) => floor(i + 1)).flat(), 3, UNIT,
      new T.MeshStandardMaterial({ color: 0xa39d92, side: T.DoubleSide, flatShading: true, roughness: 0.95 }), 0.3);
    // Each piece of wall is about 20 m high: five floors of rooms.
    const rooms = canvas(64, 64, g => {
      g.fillStyle = '#8b867c'; g.fillRect(0, 0, 64, 64);
      for (let y = 0; y < 5; y++) {
        g.fillStyle = '#d0cabd'; g.fillRect(0, y * 12.8, 64, 2.5);
        g.fillStyle = '#4b4a47'; for (let x = 0; x < 4; x++) g.fillRect(5 + x * 16, y * 12.8 + 5, 6, 7.8);
      }
    });
    this.#walls = new Panels(sim, Array.from({ length: STOREYS }, (_, i) => walls(i)).flat(), 4, UNIT,
      new T.MeshStandardMaterial({ map: rooms, side: T.DoubleSide, flatShading: true, roughness: 0.95 }), 0.3);
    this.#girders = createGirderMesh(sim.hull.beams.length, { roughness: 0.7, metalness: 0.2 });
    this.group.add(this.#glass.mesh, this.#floors.mesh, this.#walls.mesh, this.#girders, this.#dust.mesh, createGroundPlain(), this.#rubble.mesh);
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
    this.#floors.sample(sim);
    this.#walls.sample(sim);
    emitGroundDust(this.#dust, sim, this.#random, { y: 20, minSize: 35, spreadSize: 45, minLife: 10, spreadLife: 14 });
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: TowerCrash, camera: T.Camera, dt: number): void {
    this.#glass.update(sim, dt);
    this.#floors.update(sim, dt);
    this.#walls.update(sim, dt);
    this.#glass.mesh.visible = this.#floors.mesh.visible = this.#walls.mesh.visible = this.#dust.mesh.visible = !this.structure;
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
