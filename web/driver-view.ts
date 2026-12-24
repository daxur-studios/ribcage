/**
 * Purpose: draws a DriverCrash, a unit to 100 m: the track and pylons, the sled with its capsule and trail, dust and rubble.
 * Value: the sled can be followed down two kilometres of track, and what it hits can be seen.
 * Notes: the capsule, trail, buildings and dust are drawing only.
 */
import * as T from 'three/webgpu';
import { scatter } from '../src/mega-crash.ts';
import type { DriverCrash, Part } from '../src/driver-crash.ts';
import { Dust, RubbleMesh, createGirderMesh, createGroundPlain, disposeGroup, emitBlastPlume, emitBreakDust, emitGroundDust, updateGirders } from './wreck-view.ts';

export const UNIT = 0.01;
/** How thick each part is drawn, scene units, and its colour. */
const LOOK: Record<Part, [number, number]> = { rail: [0.045, 0x3f6f8c], girder: [0.018, 0xc9d1d6], pylon: [0.035, 0x8b9096], sled: [0.04, 0xd2602c], hold: [0.02, 0x22242a] };
/** Points kept in the sled's trail. */
const TRAIL = 90;
/** How far down the line the camera goes with the sled, m, before it stops and watches it go. */
const FOLLOW_TO = 400;

export class DriverView {
  readonly group = new T.Group();
  /** Colours every beam by its load. */
  structure = false;
  /** The camera goes along with the sled. */
  follow = false;
  readonly #girders: T.InstancedMesh;
  readonly #shell: T.Mesh;
  readonly #trail = new T.Line(new T.BufferGeometry(), new T.LineBasicMaterial({ color: 0xfff2d0 }));
  readonly #points: T.Vector3[] = [];
  readonly #dust = new Dust(UNIT, 2);
  readonly #rubble = new RubbleMesh(UNIT, 0.5);
  #seed = 1;
  #fired = 0;

  constructor(sim: DriverCrash) {
    this.#girders = createGirderMesh(sim.hull.beams.length);
    this.#shell = new T.Mesh(new T.CapsuleGeometry(0.07, 0.22, 4, 12).rotateZ(-Math.PI / 2), new T.MeshStandardMaterial({ color: 0xe8702c, roughness: 0.4, metalness: 0.3 }));
    this.#shell.castShadow = true;
    this.#trail.frustumCulled = false;
    const houses = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new T.MeshStandardMaterial({ roughness: 0.9 }), 200);
    const m = new T.Matrix4(), colour = new T.Color();
    for (let i = 0; i < houses.count; i++) {
      const high = 0.08 + 0.3 * scatter(i * 3 + 2) ** 2;
      m.makeScale(0.12 + 0.16 * scatter(i * 3), high, 0.12 + 0.16 * scatter(i * 3 + 1))
        .setPosition(-13 + 0.12 * i + 0.3 * scatter(i + 900), 0, -(1.5 + 4 * scatter(i + 500)));
      houses.setMatrixAt(i, m);
      houses.setColorAt(i, colour.setHSL(0.07 + 0.08 * scatter(i + 77), 0.2, 0.45 + 0.2 * scatter(i + 33)));
    }
    houses.castShadow = houses.receiveShadow = true;
    this.group.add(createGroundPlain(), houses, this.#girders, this.#shell, this.#trail, this.#dust.mesh, this.#rubble.mesh);
  }

  #random = (): number => scatter(this.#seed++);

  /** Raises dust and lengthens the trail. Call after every step. */
  sample(sim: DriverCrash): void {
    emitBreakDust(this.#dust, sim, this.#random, { chance: 0.15, minSize: 5, spreadSize: 5, minLife: 2, spreadLife: 2 });
    if (sim.fired && sim.fired !== this.#fired) {
      this.#fired = sim.fired;
      emitBlastPlume(this.#dust, sim.charge, this.#random);
    }
    emitGroundDust(this.#dust, sim, this.#random, { minSize: 6, spreadSize: 8, minLife: 3, spreadLife: 3 });
    if (sim.thrust) {
      this.#points.push(new T.Vector3(...sim.sledAt).multiplyScalar(UNIT));
      if (this.#points.length > TRAIL) this.#points.shift();
    }
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: DriverCrash, camera: T.PerspectiveCamera, dt: number): void {
    updateGirders(this.#girders, sim, UNIT, this.structure, k => LOOK[sim.hull.part[k]!]);
    const at = new T.Vector3(), [rear, front] = sim.hull.sled;
    for (const n of sim.hull.sled) at.add(new T.Vector3().fromArray(sim.shown, n * 3));
    at.multiplyScalar(UNIT / 4);
    // The capsule rides in the sled until the sled comes apart.
    this.#shell.visible = sim.hull.part.reduce((n, p, k) => n + (p === 'sled' && sim.broken[k] ? 1 : 0), 0) <= 4;
    this.#shell.position.copy(at).y += 0.04;
    const way = new T.Vector3().fromArray(sim.shown, front! * 3).sub(new T.Vector3().fromArray(sim.shown, rear! * 3));
    if (way.lengthSq() > 1e-9) this.#shell.quaternion.setFromUnitVectors(new T.Vector3(1, 0, 0), way.normalize());
    this.#trail.visible = this.#points.length > 1;
    if (this.#trail.visible) this.#trail.geometry.setFromPoints(this.#points);
    if (this.follow) {
      // Along with the sled as far as the curve, then holding the curve and the tip in view.
      const x = Math.min(at.x, FOLLOW_TO * UNIT), wide = Math.max(1, 1.5 / camera.aspect);
      camera.position.set(x - 2.5, 2.6, 8.5 * wide);
      camera.lookAt(x + 0.5, 1, 0);
    }
    // After the camera has moved: the billows turn to face it.
    this.#rubble.update(sim);
    this.#dust.update(camera, dt);
  }

  dispose(): void {
    this.#trail.geometry.dispose();
    disposeGroup(this.group);
  }
}
