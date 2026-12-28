/**
 * Purpose: draws the cargo plane of a megastructure page from its joints: fuselage, wings, tail, engines and wheels.
 * Value: every corner of the skin is a fixed mix of a few joints, so the plane bends, crumples and comes apart with its beams, with no pose of its own.
 */
import * as T from 'three/webgpu';
import type { PlaneShape } from '../src/plane-crash.ts';
import { disposeGroup } from './wreck-view.ts';

/** A corner of the skin: joints and their shares, which add up to 1. */
type Mix = (readonly [number, number])[];
type Colour = readonly [number, number, number];

const WHITE: Colour = [0.93, 0.93, 0.9], ORANGE: Colour = [0.85, 0.3, 0.07], BLUE: Colour = [0.04, 0.13, 0.28], GLASS: Colour = [0.02, 0.05, 0.09], GREY: Colour = [0.55, 0.57, 0.6];
const AROUND = 20;
/** A piece of skin pulled this much longer than built has torn off. */
const TORN = 1.35;

const mix = (...parts: [Mix, number][]): Mix => {
  const sum = new Map<number, number>();
  for (const [m, w] of parts) for (const [n, k] of m) sum.set(n, (sum.get(n) ?? 0) + k * w);
  return [...sum];
};
const one = (n: number): Mix => [[n, 1]];
const mean = (...ns: number[]): Mix => ns.map(n => [n, 1 / ns.length] as const);

export class PlaneView {
  readonly group = new T.Group();
  readonly #unit: number;
  readonly #first: number;
  readonly #shape: PlaneShape;
  readonly #corners: Mix[] = [];
  readonly #tint: number[] = [];
  readonly #tris: [number, number, number][] = [];
  readonly #long: [number, number, number][];
  readonly #skin: T.Mesh;
  readonly #engines: T.Group[];
  readonly #blades: T.Mesh[] = [];
  readonly #wheels: T.InstancedMesh;
  readonly #gone: Uint8Array;
  #turn = 0;

  /** `first` is the plane's first joint in the whole structure, `unit` page units per metre. */
  constructor(shape: PlaneShape, first: number, unit: number) {
    this.#unit = unit;
    this.#first = first;
    this.#shape = shape;
    this.#body();
    this.#surfaces();
    const at = (c: Mix, k: number): number => c.reduce((s, [n, w]) => s + w * shape.nodes[n * 3 + k]!, 0);
    const far = (a: number, b: number): number => Math.hypot(...[0, 1, 2].map(k => at(this.#corners[a]!, k) - at(this.#corners[b]!, k)));
    this.#long = this.#tris.map(([a, b, c]) => [far(a, b), far(b, c), far(c, a)]);
    this.#gone = new Uint8Array(this.#tris.length);
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(new Float32Array(this.#corners.length * 3), 3).setUsage(T.DynamicDrawUsage));
    g.setAttribute('color', new T.BufferAttribute(new Float32Array(this.#tint), 3));
    g.setIndex(this.#tris.flat());
    this.#skin = new T.Mesh(g, new T.MeshStandardMaterial({ vertexColors: true, side: T.DoubleSide, roughness: 0.4, metalness: 0.1 }));
    const metal = new T.MeshStandardMaterial({ color: 0xe8a23c, roughness: 0.4 }), blade = new T.MeshBasicMaterial({ color: 0x20242a, transparent: true, opacity: 0.35, side: T.DoubleSide });
    this.#engines = shape.engines.map(() => {
      const engine = new T.Group(), pod = new T.Mesh(new T.CapsuleGeometry(1.1, 4.6, 6, 14).rotateZ(Math.PI / 2).translate(-1.8, 0, 0), metal), disc = new T.Mesh(new T.CircleGeometry(2.7, 24).rotateY(Math.PI / 2).translate(1.9, 0, 0), blade);
      const spin = new T.Mesh(new T.BoxGeometry(0.12, 5.2, 0.4).translate(1.92, 0, 0), new T.MeshStandardMaterial({ color: 0x20242a }));
      this.#blades.push(spin);
      engine.add(pod, disc, spin);
      engine.scale.setScalar(unit);
      return engine;
    });
    this.#wheels = new T.InstancedMesh(new T.CylinderGeometry(1.05, 1.05, 0.9, 18).rotateX(Math.PI / 2), new T.MeshStandardMaterial({ color: 0x17191c, roughness: 0.9 }), 3);
    for (const m of [this.#skin, this.#wheels]) { m.frustumCulled = false; m.castShadow = true; }
    for (const e of this.#engines) e.traverse(m => { m.castShadow = m !== e.children[1]; });
    this.group.add(this.#skin, this.#wheels, ...this.#engines);
    this.group.visible = false;
  }

  #corner(m: Mix, [r, g, b]: Colour): number { this.#tint.push(r, g, b); return this.#corners.push(m) - 1; }
  #quad(a: number, b: number, c: number, d: number): void { this.#tris.push([a, b, c], [a, c, d]); }

  /** Rings through the sections, closed by a rounded nose and a tail cone. */
  #body(): void {
    const { sections, nose } = this.#shape;
    /** A point round section `i`, `wide` times its built size, `turn` radians from the right. */
    const round = (i: number, turn: number, wide: number): Mix => {
      const [a, b, c, d] = sections[i]!, x = 1.22 * wide * Math.cos(turn), y = 1.22 * wide * Math.sin(turn);
      return [[a, (1 - x) * (1 - y) / 4], [b, (1 - x) * (1 + y) / 4], [c, (1 + x) * (1 + y) / 4], [d, (1 + x) * (1 - y) / 4]];
    };
    type Ring = { at: (turn: number) => Mix; colour: (turn: number) => Colour };
    const plain = (turn: number): Colour => Math.sin(turn) < -0.55 ? GREY : Math.abs(Math.sin(turn) + 0.15) < 0.17 ? ORANGE : WHITE;
    const rings: Ring[] = [];
    for (const [t, wide] of [[0.98, 0.12], [0.8, 0.45], [0.5, 0.72], [0.22, 0.9]] as const) rings.push({
      at: turn => mix([one(nose), t], [round(0, turn, wide / (1 - t)), 1 - t]),
      colour: plain,
    });
    for (let i = 0; i < sections.length; i++) for (let q = 0; q < (i + 1 < sections.length ? 3 : 1); q++) rings.push({
      at: turn => q ? mix([round(i, turn, 1), 1 - q / 3], [round(i + 1, turn, 1), q / 3]) : round(i, turn, 1),
      colour: turn => i > 4 ? (Math.sin(turn) > -0.3 ? ORANGE : WHITE) : plain(turn),
    });
    const loops = rings.map(({ at, colour }) => Array.from({ length: AROUND }, (_, k) => { const turn = (k + 0.5) / AROUND * 2 * Math.PI; return this.#corner(at(turn), colour(turn)); }));
    for (let r = 0; r + 1 < loops.length; r++) for (let k = 0; k < AROUND; k++) { const l = (k + 1) % AROUND; this.#quad(loops[r]![k]!, loops[r + 1]![k]!, loops[r + 1]![l]!, loops[r]![l]!); }
    // Windows lie just proud of the skin: a row along each side, and the cockpit's.
    const pane = (at: (turn: number, along: number) => Mix, a: number, b: number, from: number, to: number): void => { this.#quad(...([[a, from], [b, from], [b, to], [a, to]] as const).map(([k, turn]) => this.#corner(at(turn, k), GLASS)) as [number, number, number, number]); };
    for (let i = 0; i < 5; i++) for (let k = 0; k < 4; k++) for (const side of [0, 1]) pane((turn, t) => mix([round(i, turn, 1.02), 1 - t], [round(i + 1, turn, 1.02), t]), 0.08 + k / 4, 0.2 + k / 4, side ? Math.PI - 0.2 : 0.2, side ? Math.PI - 0.5 : 0.5);
    for (let k = 0; k < 4; k++) { const from = 0.5 + k * 0.55; pane((turn, t) => { const w = 0.92 - 0.34 * t; return mix([one(nose), 0.18 + 0.32 * t], [round(0, turn, 1.03 * w / (0.82 - 0.32 * t)), 0.82 - 0.32 * t]); }, 0, 1, from, from + 0.47); }
    const front = this.#corner(one(nose), WHITE), back = this.#corner(mean(...sections.at(-1)!), ORANGE);
    for (let k = 0; k < AROUND; k++) { const l = (k + 1) % AROUND; this.#tris.push([front, loops[0]![k]!, loops[0]![l]!], [back, loops.at(-1)![k]!, loops.at(-1)![l]!]); }
  }

  /** Wings and tail: a leading and trailing edge ahead of and behind the joints that carry them. */
  #surfaces(): void {
    const { sections, spars, tail, fin } = this.#shape;
    /** A slice across a wing: leading edge, over the front and rear joints, trailing edge, and back underneath. */
    const slice = (uf: Mix, lf: Mix, ur: Mix, lr: Mix, ahead: number, behind: number): Mix[] => {
      const f = mix([uf, 0.5], [lf, 0.5]), r = mix([ur, 0.5], [lr, 0.5]);
      return [mix([f, 1 + ahead], [r, -ahead]), uf, ur, mix([r, 1 + behind], [f, -behind]), lr, lf];
    };
    const skin = (slices: Mix[][], colour: (slice: number) => Colour): void => {
      const rows = slices.map((s, i) => s.map(m => this.#corner(m, colour(i))));
      for (let i = 0; i + 1 < rows.length; i++) for (let k = 0; k < 6; k++) { const l = (k + 1) % 6; this.#quad(rows[i]![k]!, rows[i + 1]![k]!, rows[i + 1]![l]!, rows[i]![l]!); }
      const end = rows.at(-1)!;
      for (let k = 1; k < 5; k++) this.#tris.push([end[0]!, end[k]!, end[k + 1]!]);
    };
    const [front, rear] = [sections[2]!, sections[3]!];
    spars.forEach(([uf, lf, ur, lr, tf, tr], side) => {
      const [roofF, floorF, roofR, floorR] = side ? [front[2], front[3], rear[2], rear[3]] : [front[1], front[0], rear[1], rear[0]];
      const low = (roof: number, floor: number): Mix => [[roof, 0.5], [floor, 0.5]], root = slice(one(roofF), low(roofF, floorF), one(roofR), low(roofR, floorR), 0.28, 0.55), half = slice(one(uf), one(lf), one(ur), one(lr), 0.22, 0.5), tip = slice(one(tf), one(tf), one(tr), one(tr), 0.25, 0.4);
      const between = root.map((m, k) => mix([m, 0.5], [half[k]!, 0.5])), outer = half.map((m, k) => mix([m, 0.25], [tip[k]!, 0.75]));
      skin([root, between, half, outer], () => WHITE);
      skin([outer, tip], () => ORANGE);
    });
    const [last, before] = [sections[6]!, sections[5]!], thin = (f: Mix, r: Mix, ahead: number, behind: number): Mix[] => slice(f, f, r, r, ahead, behind);
    skin([thin(one(before[1]), one(last[1]), -0.3, 0.1), thin(one(tail[0]), one(tail[1]), 0, 0.35)], () => ORANGE);
    skin([thin(one(before[2]), one(last[2]), -0.3, 0.1), thin(one(tail[2]), one(tail[3]), 0, 0.35)], () => ORANGE);
    skin([thin(mean(before[1], before[2]), mean(last[1], last[2]), 0.25, 0.1), thin(one(fin[0]), one(fin[1]), 0, 0.2)], i => i ? BLUE : ORANGE);
  }

  /** `power`: how hard the engines run, 0 to 1. `dt`: s since the last call. */
  update(p: Float64Array, visible: boolean, power: number, dt: number): void {
    this.group.visible = visible;
    if (!visible) return;
    const g = this.#skin.geometry, at = g.getAttribute('position') as T.BufferAttribute, out = at.array as Float32Array, f = this.#first, u = this.#unit;
    this.#corners.forEach((m, i) => {
      let x = 0, y = 0, z = 0;
      for (const [n, w] of m) { const o = (f + n) * 3; x += w * p[o]!; y += w * p[o + 1]!; z += w * p[o + 2]!; }
      out[i * 3] = x * u; out[i * 3 + 1] = y * u; out[i * 3 + 2] = z * u;
    });
    at.needsUpdate = true;
    const far = (a: number, b: number): number => Math.hypot(out[a * 3]! - out[b * 3]!, out[a * 3 + 1]! - out[b * 3 + 1]!, out[a * 3 + 2]! - out[b * 3 + 2]!) / u;
    const index = g.getIndex()!, now = index.array as Uint16Array | Uint32Array;
    this.#tris.forEach(([a, b, c], t) => {
      const [x, y, z] = this.#long[t]!;
      if (this.#gone[t] || (far(a, b) <= TORN * x + 0.5 && far(b, c) <= TORN * y + 0.5 && far(c, a) <= TORN * z + 0.5)) return;
      this.#gone[t] = 1;
      now.fill(0, t * 3, t * 3 + 3);
      index.needsUpdate = true;
    });
    g.computeVertexNormals();
    // Engines and wheels point the way the nearest part of the plane does.
    const v = (n: number): T.Vector3 => new T.Vector3(p[(f + n) * 3]!, p[(f + n) * 3 + 1]!, p[(f + n) * 3 + 2]!), { sections: s, spars, engines, gear } = this.#shape, m = new T.Matrix4();
    const frame = (ahead: T.Vector3, across: T.Vector3): T.Matrix4 => { const x = ahead.normalize(), y = across.clone().cross(x).normalize(), z = x.clone().cross(y); return m.makeBasis(x, y, z); };
    this.#turn += dt * (6 + 30 * power) * (power > 0 ? 1 : 0);
    engines.forEach((n, i) => {
      const [uf, , ur] = spars[i]!, e = this.#engines[i]!;
      e.quaternion.setFromRotationMatrix(frame(v(uf).sub(v(ur)), v(s[2]![2]).sub(v(s[2]![1]))));
      e.position.copy(v(n)).multiplyScalar(u);
      e.children[1]!.visible = power > 0;
      this.#blades[i]!.rotation.x = this.#turn;
    });
    gear.forEach((n, i) => {
      const c = s[i ? 2 : 0]!;
      frame(v(c[0]).sub(v(s[i ? 3 : 1]![0])), v(c[2]).sub(v(c[1])));
      this.#wheels.setMatrixAt(i, m.scale(new T.Vector3(u, u, u)).setPosition(v(n).multiplyScalar(u)));
    });
    this.#wheels.instanceMatrix.needsUpdate = true;
  }

  dispose(): void { disposeGroup(this.group); }
}
