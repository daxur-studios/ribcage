/**
 * Purpose: draws a CityCrash, a unit to 100 m: whole blocks for the buildings left out, and panels on the live joints of those in the simulation.
 * Value: a hundred towers in a few draws; only what moves is redrawn.
 * Notes: windows, floors, streets and dust are drawing only. With `structure` on, buildings in the simulation show as their beams.
 */
import * as T from 'three/webgpu';
import { BLOCKS, PITCH, type CityCrash } from '../src/city-crash.ts';
import { scatter } from '../src/mega-crash.ts';
import { ROUND, at, floor, walls } from '../src/tower-crash.ts';
import { Dust, Panels, RubbleMesh, canvas, createGirderMesh, createGroundPlain, disposeGroup, emitBreakDust, emitGroundDust, updateGirders } from './wreck-view.ts';

const UNIT = 0.01;
/** Panels along each side of a cell, and beams drawn at once. */
const FINE = 2, GIRDERS = 20_000;
/** How likely a panel is to go when a beam beside it breaks: low, so that a tower falls as a building and not as a cage. */
const LOSS = 0.08;
const TINTS = [0xffffff, 0xe6d3bd, 0xbfd0da, 0xd8d8d2, 0xc9b6a4];

type Shell = Panels[];

export class CityView {
  readonly group = new T.Group();
  readonly #dust = new Dust(UNIT, 3);
  readonly #rubble = new RubbleMesh(UNIT, 0.35);
  readonly #girders = createGirderMesh(GIRDERS, { roughness: 0.7, metalness: 0.2 });
  readonly #storeys: T.InstancedMesh;
  readonly #roofs: T.InstancedMesh;
  /** The first storey of each building in `#storeys`. */
  readonly #first: number[] = [];
  readonly #glass: T.MeshStandardMaterial[];
  readonly #concrete = new T.MeshStandardMaterial({ color: 0xa39d92, side: T.DoubleSide, flatShading: true, roughness: 0.95 });
  readonly #shells = new Map<number, Shell>();
  /** Buildings with a broken beam: their frames show. */
  readonly #hurt = new Set<number>();
  readonly #part: Int32Array;
  #seed = 1;
  /** Shows the buildings in the simulation as their beams, coloured by load. */
  structure = false;

  constructor(sim: CityCrash) {
    const windows = (): T.CanvasTexture => canvas(128, 128, g => {
      g.fillStyle = '#c3c8cc'; g.fillRect(0, 0, 128, 128);
      for (let x = 0; x < 2; x++) for (let y = 0; y < 2; y++) {
        const sky = g.createLinearGradient(x * 64, y * 64, x * 64 + 40, y * 64 + 64);
        sky.addColorStop(0, '#7fa9c4'); sky.addColorStop(1, '#27455f');
        g.fillStyle = sky; g.fillRect(x * 64 + 3, y * 64 + 9, 58, 52);
        g.fillStyle = '#9fb3c0'; g.fillRect(x * 64 + 31, y * 64 + 9, 2, 52);
      }
    });
    const pane = windows(), face = windows();
    face.repeat.set(3 * FINE, FINE);
    const look = { side: T.DoubleSide, flatShading: true, roughness: 0.3, metalness: 0.45 };
    this.#glass = TINTS.map(color => new T.MeshStandardMaterial({ map: pane, color, ...look }));
    // The four sides of a box, without its top and bottom.
    const sides = new T.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), index = [...sides.index!.array];
    sides.setIndex([...index.slice(0, 12), ...index.slice(24)]);
    sides.clearGroups();
    // None are drawn at first, and the material is made ready with colours only if there are some.
    this.#girders.setColorAt(0, new T.Color());
    // Drawn once, too small to see, so that the first building to go in does not stop the picture while its materials are made ready.
    const speck = new T.BufferGeometry();
    speck.setAttribute('position', new T.BufferAttribute(new Float32Array(9).fill(-0.1), 3));
    speck.setAttribute('uv', new T.BufferAttribute(new Float32Array(6), 2));
    speck.setIndex(new T.BufferAttribute(new Uint32Array([0, 1, 2]), 1));
    for (const m of [...this.#glass, this.#concrete]) {
      const mesh = new T.Mesh(speck, m);
      mesh.frustumCulled = false;
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    const storeys = sim.plan.reduce((a, b) => a + b.storeys, 0), tint = new T.Color();
    this.#storeys = new T.InstancedMesh(sides, new T.MeshStandardMaterial({ map: face, ...look }), storeys);
    this.#roofs = new T.InstancedMesh(new T.BoxGeometry(1, 0.02, 1), new T.MeshStandardMaterial({ color: 0xa39d92, roughness: 0.95 }), sim.plan.length);
    this.#part = new Int32Array(sim.hull.beams.length);
    let next = 0;
    sim.plan.forEach((b, i) => {
      this.#first.push(next);
      for (let s = 0; s < b.storeys; s++) this.#storeys.setColorAt(next++, tint.set(TINTS[this.#tint(i)]!));
      this.#place(sim, i, true);
      const { beam, beams } = sim.blocks[i]!;
      this.#part.fill(i, beam, beam + beams);
    });
    for (const mesh of [this.#storeys, this.#roofs]) {
      mesh.frustumCulled = false;
      mesh.castShadow = mesh.receiveShadow = true;
    }
    const lot = canvas(256, 256, g => {
      g.fillStyle = '#4b4d50'; g.fillRect(0, 0, 256, 256);
      g.fillStyle = '#8f8c84'; g.fillRect(24, 24, 208, 208);
      g.fillStyle = '#7d8a68'; g.fillRect(32, 32, 192, 192);
      g.fillStyle = '#d8d3b8'; for (let k = 0; k < 8; k++) { g.fillRect(k * 32 + 8, 0, 16, 2); g.fillRect(0, k * 32 + 8, 2, 16); }
    });
    lot.repeat.set(BLOCKS, BLOCKS);
    const streets = new T.Mesh(new T.PlaneGeometry(BLOCKS * PITCH * UNIT, BLOCKS * PITCH * UNIT).rotateX(-Math.PI / 2).translate(0, 0.012, 0), new T.MeshStandardMaterial({ map: lot, roughness: 1 }));
    streets.receiveShadow = true;
    this.group.add(this.#storeys, this.#roofs, this.#girders, this.#dust.mesh, createGroundPlain(), streets, this.#rubble.mesh);
  }

  #tint(i: number): number { return Math.floor(scatter(i + 3000) * TINTS.length); }
  #random = (): number => scatter(this.#seed++);

  /** Shows building `i` as a whole block, or hides it. */
  #place(sim: CityCrash, i: number, shown: boolean): void {
    const { x, z, wide, storeys } = sim.plan[i]!, m = new T.Matrix4(), none = new T.Matrix4().makeScale(0, 0, 0);
    const high = (level: number): number => level ? sim.pos[(sim.blocks[i]!.joint + at(level, 0)) * 3 + 1]! * UNIT : 0;
    for (let s = 0; s < storeys; s++) this.#storeys.setMatrixAt(this.#first[i]! + s, shown
      ? m.makeScale(wide * UNIT, high(s + 1) - high(s), wide * UNIT).setPosition(x * UNIT, high(s), z * UNIT) : none);
    this.#roofs.setMatrixAt(i, shown ? m.makeScale(wide * UNIT, 1, wide * UNIT).setPosition(x * UNIT, high(storeys), z * UNIT) : none);
    this.#storeys.instanceMatrix.needsUpdate = this.#roofs.instanceMatrix.needsUpdate = true;
  }

  /** Swaps whole blocks for panels on live joints, and back. */
  #follow(sim: CityCrash): void {
    sim.blocks.forEach((part, i) => {
      const shell = this.#shells.get(i);
      if (!!shell === !sim.out[i]) return;
      this.#place(sim, i, !!shell);
      if (shell) {
        for (const p of shell) { p.mesh.removeFromParent(); p.mesh.geometry.dispose(); }
        this.#shells.delete(i);
        return;
      }
      const { storeys } = sim.plan[i]!, on = (n: number): number => part.joint + n;
      const faces = Array.from({ length: storeys * ROUND }, (_, c) => {
        const s = Math.floor(c / ROUND), k = c % ROUND;
        return [on(at(s, k)), on(at(s, k + 1)), on(at(s + 1, k + 1)), on(at(s + 1, k))] as const;
      });
      const inside = Array.from({ length: storeys }, (_, s) => [...floor(s + 1), ...walls(s)]).flat().map(([a, b, c, d]) => [on(a), on(b), on(c), on(d)] as const);
      const next: Shell = [
        new Panels(sim, faces, FINE, UNIT, this.#glass[this.#tint(i)]!, LOSS, null, part),
        new Panels(sim, inside, 1, UNIT, this.#concrete, LOSS, null, part),
      ];
      this.#shells.set(i, next);
      for (const p of next) this.group.add(p.mesh);
    });
  }

  /** Lets go of panes beside broken beams, and raises dust. Call after every step. */
  sample(sim: CityCrash): void {
    this.#follow(sim);
    for (const k of sim.fresh) this.#hurt.add(this.#part[k]!);
    emitBreakDust(this.#dust, sim, this.#random, { chance: 0.35, minSize: 25, spreadSize: 20, minLife: 6, spreadLife: 6, filter: k => sim.hull.beams[k]!.skin });
    for (const shell of this.#shells.values()) for (const p of shell) p.sample(sim);
    emitGroundDust(this.#dust, sim, this.#random, { y: 20, minSize: 35, spreadSize: 45, minLife: 10, spreadLife: 14 });
  }

  /** Redraws from the joints. `dt` is the simulated time since the last call, s. */
  update(sim: CityCrash, camera: T.Camera, dt: number): void {
    for (const shell of this.#shells.values()) for (const p of shell) {
      p.update(sim, dt);
      p.mesh.visible = !this.structure;
    }
    this.#dust.mesh.visible = !this.structure;
    updateGirders(this.#girders, sim, UNIT, this.structure, k =>
      this.structure || (sim.hull.beams[k]!.skin && this.#hurt.has(this.#part[k]!)) ? [this.structure ? 0.05 : 0.04, 0x4d5358] : null);
    this.#rubble.update(sim);
    this.#dust.update(camera, dt);
  }

  dispose(): void {
    disposeGroup(this.group);
  }
}
