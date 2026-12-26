/**
 * Plan 034, 34.7: a deck hung from six gas cells, built to be broken.
 * Every cell is a closed net of fabric beams round its own gas. A broken edge opens the faces beside
 * it, gas leaves through that opening, and the lift goes with it. Each cell hangs its share of the
 * deck from one mount.
 */
import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { BEAM_BROKEN } from './core.ts';
import { collideFrom } from './collision-scenes.ts';
import { GRAVITY, preparePlaneFlight } from './plane-flight.ts';
import { compileCollide } from './parts/assemble.ts';
import { World } from './world.ts';

type Vec = [number, number, number];
const DT = 1 / 60;
const MOLAR = 8.314;

/** Molar mass, kg/mol. */
export const GASES = { helium: 0.004, hydrogen: 0.002, air: 0.029 } as const;
export type LiftGas = keyof typeof GASES;

/** The air outside: pressure, temperature, molar mass and its share of oxygen. */
export interface Outside { pressurePa: number; kelvin: number; molar: number; oxygen: number }
export const PLACES = {
  /** Carbon dioxide at one bar and 75 °C, about 50 km up. */
  venus: { pressurePa: 1e5, kelvin: 348, molar: 0.0434, oxygen: 0 },
  earth: { pressurePa: 101325, kelvin: 288, molar: 0.029, oxygen: 0.21 },
} as const satisfies Record<string, Outside>;
export type Place = keyof typeof PLACES;

export const densityOf = (o: Outside): number => o.pressurePa * o.molar / (MOLAR * o.kelvin);
/** Upward force of one cubic metre of a gas in that air, N. */
export const liftPerM3 = (gas: LiftGas, o: Outside): number =>
  (o.molar - GASES[gas]) * o.pressurePa / (MOLAR * o.kelvin) * GRAVITY;
/** Fire needs a gas that burns and enough oxygen around it. */
export const burns = (gas: LiftGas, o: Outside): boolean => gas === 'hydrogen' && o.oxygen >= 0.05;
/** Fabric edges a fire eats through each second, once alight. */
const FIRE_EDGES = 40;

export const CELL = {
  radius: 9,
  /** Pressure above the outside when full, Pa. */
  gaugePa: 500,
  /** A valve opens above this, and limp fabric holds no more suction than this, Pa. */
  reliefPa: 1500, suctionPa: 60,
  fabricKgM2: 0.35,
  /** Pull that stretches one fabric edge by its own length, N, and the stretch that tears it. */
  stiffnessN: 1.5e6, tear: 0.05,
  /** Outside air a moving cell drags along, as a share of the air it displaces. A ball's is a half. */
  dragged: 0.5,
  /** Share of an opening the flow really uses. */
  throat: 0.6,
  dragArea: 120,
} as const;
const STEP = 9.5, COLUMNS = 7, ROWS = 3, DEPTH = 2.5, HUB = 2.5;
const POST = { stiffnessN: 6e6, yield: 0.012, break: 0.025 };
const FRAME = { stiffnessN: 2e7, yield: 0.005, break: 0.015 };
const LINE = { stiffnessN: 3e6, break: 0.05 };

export interface CellParts {
  nodes: number[];
  tris: [number, number, number][];
  /** Beam under each face edge, three to a face. */
  triBeams: [number, number, number][];
  fabric: number[];
  lines: number[];
  hub: number;
  mount: number[];
  compartment: number;
  /** Gas inside: moles and kilograms. Air that gets in counts too. */
  moles: number;
  kg: number;
  volume: number;
  opening: number;
  liftN: number;
  /** Mass on each net point now, kg: fabric, gas and dragged air. */
  nodeKg: number;
  /** A small hole that breaks no beam, m². */
  puncture: number;
  /** Alight, and how much of it has burnt through, in edges. */
  burning: boolean;
  burnt: number;
  /** False once the net no longer encloses anything. */
  holds: boolean;
}

/** A ball of triangles: 42 points at one split, 162 at two. */
export function ball(splits: number): { points: Vec[]; faces: [number, number, number][] } {
  const t = (1 + Math.sqrt(5)) / 2;
  const unit = (v: Vec): Vec => { const l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
  const points = ([[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]] as Vec[]).map(unit);
  let faces: [number, number, number][] = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < splits; s++) {
    const middle = new Map<number, number>();
    const mid = (a: number, b: number): number => {
      const key = Math.min(a, b) * 65536 + Math.max(a, b);
      let m = middle.get(key);
      if (m === undefined) {
        m = points.length;
        points.push(unit([0, 1, 2].map((k) => points[a]![k]! + points[b]![k]!) as Vec));
        middle.set(key, m);
      }
      return m;
    };
    faces = faces.flatMap(([a, b, c]) => {
      const x = mid(a, b), y = mid(b, c), z = mid(c, a);
      return [[a, x, z], [b, y, x], [c, z, y], [x, y, z]] as [number, number, number][];
    });
  }
  return { points, faces };
}

/**
 * Once two things touch, both are solved at the rate of the stiffer one. This lets a craft's
 * stiffest beams stretch further, so `rate` substeps are enough. They still give way at the same force.
 */
export function soften(bytes: Uint8Array, rate: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), inverse: number[] = [];
  const most = (rate / DT) ** 2;
  let changed = 0;
  for (let o = 0; o < bytes.byteLength; o += 64) {
    const kind = view.getUint32(o, true);
    if (kind === 1) inverse.push(view.getFloat64(o + 40, true));
    if (kind !== 2) continue;
    const weight = inverse[view.getUint32(o + 4, true)]! + inverse[view.getUint32(o + 8, true)]!;
    const compliance = view.getFloat64(o + 24, true), least = weight / most;
    if (compliance >= least) continue;
    view.setFloat64(o + 24, least, true);
    for (const at of [40, 48]) view.setFloat64(o + at, view.getFloat64(o + at, true) * least / compliance, true);
    changed++;
  }
  return changed;
}

export interface BalloonOptions {
  gas?: LiftGas;
  splits?: number;
  place?: Place;
  /** Height of a cell over its width. */
  tall?: number;
  /** A plane's craft file, and the point it is aimed at. It arrives along +z. */
  plane?: { text: string; at: readonly [number, number]; speed?: number; range?: number; rate?: number };
}

export class BalloonBase {
  readonly world: World;
  readonly cells: CellParts[] = [];
  readonly deck: number[] = [];
  readonly deckBeams: [number, number][] = [];
  /** Nodes of the plane come first. */
  readonly planeNodes: number;
  readonly planeBeams: [number, number][];
  readonly beams: [number, number][] = [];
  readonly massKg: number;
  readonly fullLiftN: number;
  readonly outside: Outside;
  readonly density: number;
  readonly flammable: boolean;
  tick = 0;
  p: Float64Array;
  flags: Uint8Array | Uint32Array | number[] = [];
  private previous: Float64Array;
  private readonly batch = new CommandBatch();
  private readonly fabricKg: number;

  constructor(core: Core, { gas = 'helium', splits = 1, place = 'venus', tall = 1, plane }: BalloonOptions = {}) {
    this.outside = PLACES[place];
    this.density = densityOf(this.outside);
    this.flammable = burns(gas, this.outside);
    this.world = new World(core);
    const b = this.batch;
    if (plane) {
      const speed = plane.speed ?? 60;
      const flight = preparePlaneFlight(plane.text, { speed, height: plane.at[1], sleeping: false });
      // The plane's own commands place it at the origin. Move the whole plane by its add-node records.
      const bytes = flight.setup.bytes.slice(), view = new DataView(bytes.buffer);
      for (let o = 0; o < bytes.byteLength; o += 64) if (view.getUint32(o, true) === 1) {
        view.setFloat64(o + 16, view.getFloat64(o + 16, true) + plane.at[0], true);
        view.setFloat64(o + 32, view.getFloat64(o + 32, true) - (plane.range ?? 45), true);
      }
      if (plane.rate) soften(bytes, plane.rate);
      b.append(bytes);
      compileCollide(b, flight.craft);
      this.planeNodes = flight.craft.nodes.length;
      this.planeBeams = flight.craft.beams.map((e) => [e.a, e.b]);
    } else {
      this.planeNodes = 0;
      this.planeBeams = [];
    }
    let nodes = this.planeNodes, beams = this.planeBeams.length;
    const nodes0 = nodes, beams0 = beams, at: Vec[] = [];
    b.setAir(this.density, 1e6, [0, 0, 0], 270);
    const node = (x: number, y: number, z: number, kg: number, radius: number): number => {
      b.addNode(x, y, z, 1 / kg, radius);
      at.push([x, y, z]);
      return nodes++;
    };
    const beam = (a: number, c: number, m: { stiffnessN: number; yield?: number; break: number }, rope = false): number => {
      const u = at[a - nodes0]!, v = at[c - nodes0]!;
      const rest = Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
      b.addBeam(a, c, { rest, compliance: rest / m.stiffnessN, damping: 300, yieldStrain: m.yield ?? m.break, breakStrain: m.break });
      if (rope) b.setBeamRope(beams, true);
      this.beams.push([a, c]);
      return beams++;
    };

    // The base weighs what the cells lift, so it starts at its floating height.
    const { points: round, faces } = ball(splits), points = round.map(([x, y, z]) => [x, y * tall, z] as Vec);
    const area = 4 * Math.PI * CELL.radius ** 2;
    let shape = 0;
    for (const [i, j, k] of faces) {
      const [p, q, r] = [points[i]!, points[j]!, points[k]!];
      shape += (p[0] * (q[1] * r[2] - q[2] * r[1]) + p[1] * (q[2] * r[0] - q[0] * r[2]) + p[2] * (q[0] * r[1] - q[1] * r[0])) / 6;
    }
    const volume = shape * CELL.radius ** 3;
    const full = (this.outside.pressurePa + CELL.gaugePa) * volume / (MOLAR * this.outside.kelvin);
    const oneLift = (this.density * volume - full * GASES[gas]) * GRAVITY;
    this.fullLiftN = 6 * oneLift;
    this.massKg = this.fullLiftN / GRAVITY;
    const fabricKg = area * CELL.fabricKgM2 / points.length, hubKg = 60;
    this.fabricKg = fabricKg;
    const nodeKg = fabricKg + (full * GASES[gas] + CELL.dragged * this.density * volume) / points.length;
    const deckKg = (this.massKg - 6 * (area * CELL.fabricKgM2 + hubKg)) / (2 * COLUMNS * ROWS);

    const top = (i: number, j: number): number => this.deck[2 * (i * ROWS + j)]!;
    const low = (i: number, j: number): number => this.deck[2 * (i * ROWS + j) + 1]!;
    for (let i = 0; i < COLUMNS; i++) for (let j = 0; j < ROWS; j++) for (const y of [0, -DEPTH])
      this.deck.push(node((i - 3) * STEP, y, (j - 1) * STEP, deckKg, 0.3));
    const frame = (a: number, c: number): void => { beam(a, c, FRAME); this.deckBeams.push([a, c]); };
    for (let i = 0; i < COLUMNS; i++) for (let j = 0; j < ROWS; j++) {
      frame(top(i, j), low(i, j));
      if (i + 1 < COLUMNS) { frame(top(i, j), top(i + 1, j)); frame(low(i, j), low(i + 1, j)); frame(top(i, j), low(i + 1, j)); frame(low(i, j), top(i + 1, j)); }
      if (j + 1 < ROWS) { frame(top(i, j), top(i, j + 1)); frame(low(i, j), low(i, j + 1)); frame(top(i, j), low(i, j + 1)); frame(low(i, j), top(i, j + 1)); }
      if (i + 1 < COLUMNS && j + 1 < ROWS) { frame(top(i, j), top(i + 1, j + 1)); frame(top(i + 1, j), top(i, j + 1)); frame(low(i, j), low(i + 1, j + 1)); }
    }

    for (const i of [1, 3, 5]) for (const j of [0, 2]) {
      const x = (i - 3) * STEP, z = (j - 1) * STEP;
      const hub = node(x, HUB, z, hubKg, 0.3);
      const mount = [beam(hub, top(i, j), POST), beam(hub, top(i - 1, j), POST), beam(hub, top(i + 1, j), POST), beam(hub, top(i, 1), POST)];
      const middleY = HUB + 6 + CELL.radius * tall;
      const own = points.map(([px, py, pz]) => node(x + px * CELL.radius, middleY + py * CELL.radius, z + pz * CELL.radius, nodeKg, 0.2));
      const edges = new Map<number, number>();
      const edge = (a: number, c: number): number => {
        const key = Math.min(a, c) * 65536 + Math.max(a, c);
        let e = edges.get(key);
        if (e === undefined) {
          e = beam(own[a]!, own[c]!, { stiffnessN: CELL.stiffnessN / (splits > 1 ? 2 : 1), break: CELL.tear }, true);
          edges.set(key, e);
        }
        return e;
      };
      const triBeams = faces.map(([a, c, d]) => [edge(a, c), edge(c, d), edge(d, a)] as [number, number, number]);
      // Lines from a ring round the lower half, so no single point carries the pull.
      const anchors = points.map((q, n) => ({ n, y: q[1] })).filter((q) => q.y < -0.3 * tall && q.y > -0.9 * tall).map((q) => own[q.n]!);
      const lines = anchors.map((n) => beam(n, hub, LINE, true));
      const compartment = this.cells.length;
      b.addCompartment(volume);
      const tris = faces.map((f) => f.map((n) => own[n]!) as [number, number, number]);
      tris.forEach(([a, c, d], n) => b.addHullTri(a, c, d, compartment, triBeams[n]!));
      this.cells.push({ nodes: own, tris, triBeams, fabric: [...edges.values()], lines, hub, mount, compartment,
        moles: full, kg: full * GASES[gas], volume, opening: 0, liftN: oneLift, nodeKg, puncture: 0, burning: false, burnt: 0, holds: true });
    }
    // Outlines, one for each cell and each pair of deck bays: whole parts are ruled out by them
    // before any single beam is looked at.
    const outline = (a: number, c: number, over: number[], part: number): void => {
      const u = at[a - nodes0]!, v = at[c - nodes0]!, axis = v.map((x, k) => x - u[k]!), long = axis.reduce((s, x) => s + x * x, 0);
      const reach = Math.max(...over.map((n) => {
        const q = at[n - nodes0]!, t = Math.max(0, Math.min(1, axis.reduce((s, x, k) => s + x * (q[k]! - u[k]!), 0) / long));
        return Math.hypot(...q.map((x, k) => x - u[k]! - t * axis[k]!));
      }));
      b.addCoarseShape(a, c, reach + 0.8, part);
    };
    const part = plane ? 200 : 0;
    this.cells.forEach((cell, i) => {
      const highest = cell.nodes.reduce((m, n) => at[n - nodes0]![1]! > at[m - nodes0]![1]! ? n : m);
      outline(highest, cell.hub, cell.nodes, part + i);
    });
    for (const i of [1, 3, 5]) outline(low(i, 0), low(i, ROWS - 1), this.deck.filter((_, n) => Math.abs(Math.floor(n / (2 * ROWS)) - i) <= 1), part + 6 + i);
    collideFrom(b, 'nodes', nodes0, nodes - nodes0);
    collideFrom(b, 'beams', beams0, beams - beams0);
    if (this.world.apply(b).rejected) throw Error('Balloon base refused');
    this.previous = this.p = this.world.positions().slice();
    this.read();
  }

  /** Mean height of the deck, m. */
  get height(): number { return this.deck.reduce((s, n) => s + this.p[3 * n + 1]!, 0) / this.deck.length; }
  /** Sinking speed, m/s, positive down. */
  get sinking(): number { return this.deck.reduce((s, n) => s + 60 * (this.previous[3 * n + 1]! - this.p[3 * n + 1]!), 0) / this.deck.length; }
  /** Tilt from level, degrees, from the deck's four corners. */
  get tilt(): number {
    const c = (i: number, j: number): Vec => { const n = 3 * this.deck[2 * (i * ROWS + j)]!; return [this.p[n]!, this.p[n + 1]!, this.p[n + 2]!]; };
    const a = c(0, 0), b = c(COLUMNS - 1, ROWS - 1), d = c(0, ROWS - 1), e = c(COLUMNS - 1, 0);
    const u = a.map((v, k) => b[k]! - v), w = d.map((v, k) => e[k]! - v);
    const n = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!];
    const up = Math.abs(n[1]!) / Math.hypot(...n);
    return Math.acos(Math.min(1, up)) * 180 / Math.PI;
  }
  /** Cells still pulling on the deck: gas inside, lines and mount in place. */
  attached(cell: CellParts): boolean {
    const whole = (n: number): boolean => !(this.flags[n]! & BEAM_BROKEN);
    return cell.lines.some(whole) && cell.mount.some(whole);
  }
  broken(list: readonly number[]): number { return list.filter((n) => this.flags[n]! & BEAM_BROKEN).length; }

  /** One 60 Hz step. */
  step(): void {
    const { batch: b, p, previous } = this;
    b.clear();
    for (const cell of this.cells) this.lift(cell);
    if (b.bytes.byteLength && this.world.apply(b).rejected) throw Error('Balloon forces refused');
    for (const cell of this.cells) if (cell.holds) {
      const gauge = cell.moles * MOLAR * this.outside.kelvin / cell.volume - this.outside.pressurePa;
      const inside = this.outside.pressurePa + Math.min(CELL.reliefPa, Math.max(-CELL.suctionPa, gauge));
      if (!this.world.core.pressureLoad(this.world.host, cell.compartment, inside, this.outside.pressurePa)) cell.holds = false;
    }
    this.previous = p;
    void previous;
    this.world.step();
    this.p = this.world.positions().slice();
    this.tick++;
    this.read();
  }

  free(): void { this.world.free(); }

  private read(): void {
    this.flags = this.world.snapshot().beams.flags;
  }

  /** Gas in and out for one step, then its lift and the air's drag as forces on the net. */
  private lift(cell: CellParts): void {
    const { p, previous, batch: b } = this;
    const ys = cell.nodes.map((n) => p[3 * n + 1]!);
    const bottom = Math.min(...ys), top = Math.max(...ys), middle = (bottom + top) / 2;
    if (cell.holds) {
      const surface = this.world.core.pressureSurface(this.world.host, cell.compartment);
      if (!surface) {
        // Torn wide open. Whatever was inside is gone.
        cell.holds = false;
        cell.opening = NaN;
        cell.moles = cell.kg = 0;
      } else {
        cell.volume = surface[0];
        cell.opening = surface[1] + cell.puncture;
        let height = cell.puncture * top, sum = cell.puncture;
        if (surface[1] > 0) {
          cell.tris.forEach((t, i) => {
            if (!cell.triBeams[i]!.some((e) => this.flags[e]! & BEAM_BROKEN)) return;
            height += (p[3 * t[0] + 1]! + p[3 * t[1] + 1]! + p[3 * t[2] + 1]!) / 3;
            sum++;
          });
        }
        if (cell.opening > 0 && sum > 0) this.leak(cell, height / sum - middle);
        const most = (this.outside.pressurePa + CELL.reliefPa) * cell.volume / (MOLAR * this.outside.kelvin);
        if (cell.moles > most) { cell.kg *= most / cell.moles; cell.moles = most; }
      }
    }
    if (cell.opening > 0 && this.flammable && cell.burnt === 0) cell.burning = true;
    if (cell.burning) this.burn(cell);
    cell.liftN = cell.holds ? (this.density * Math.min(cell.volume, cell.moles * MOLAR * this.outside.kelvin / this.outside.pressurePa) - cell.kg) * GRAVITY : 0;
    const up = ys.map((y) => Math.max(0, y - middle)), share = up.reduce((s, v) => s + v, 0) || 1;
    const count = cell.nodes.length;
    // The gas and the air dragged along have inertia but no weight here: the lift already counts them.
    const kg = this.fabricKg + (cell.holds ? (cell.kg + CELL.dragged * this.density * cell.volume) / count : 0);
    if (Math.abs(kg - cell.nodeKg) > 0.02 * cell.nodeKg) {
      cell.nodeKg = kg;
      for (const n of cell.nodes) b.setInvMass(n, 1 / kg);
    }
    const carried = (cell.nodeKg - this.fabricKg) * GRAVITY;
    cell.nodes.forEach((n, i) => {
      const v = [0, 1, 2].map((k) => 60 * (p[3 * n + k]! - previous[3 * n + k]!)) as Vec;
      const drag = 0.5 * this.density * CELL.dragArea / count * Math.min(60, Math.hypot(...v));
      b.addForce(n, -drag * v[0], -drag * v[1] + carried + cell.liftN * up[i]! / share, -drag * v[2]);
    });
  }

  /** Fire eats outwards from the tear, so the hole and the flow through it keep growing. */
  private burn(cell: CellParts): void {
    const whole = cell.fabric.filter((e) => !(this.flags[e]! & BEAM_BROKEN));
    if (whole.length < 0.3 * cell.fabric.length) { cell.burning = false; return; }
    cell.burnt += FIRE_EDGES * DT;
    if (cell.burnt < 1) return;
    cell.burnt -= 1;
    const scorched = new Set<number>();
    cell.triBeams.forEach((t, i) => { if (t.some((e) => this.flags[e]! & BEAM_BROKEN)) for (const n of cell.tris[i]!) scorched.add(n); });
    const next = whole.find((e) => { const [a, c] = this.ends(e); return scorched.has(a) || scorched.has(c); });
    if (next === undefined) return;
    this.batch.breakBeam(next);
  }

  /** The two nodes of one of the base's own beams. */
  ends(beam: number): [number, number] { return this.beams[beam - this.planeBeams.length]!; }

  /** `above`: how far the hole is over the cell's middle. Light gas presses harder there. */
  private leak(cell: CellParts, above: number): void {
    const gasDensity = cell.kg / cell.volume;
    const inside = cell.moles * MOLAR * this.outside.kelvin / cell.volume;
    const push = inside - this.outside.pressurePa + (this.density - gasDensity) * GRAVITY * above;
    const density = push > 0 ? Math.max(0.05, gasDensity) : this.density;
    const flow = CELL.throat * cell.opening * Math.sqrt(2 * Math.abs(push) / density) * DT;
    if (push > 0) {
      const share = Math.min(0.2, flow / cell.volume);
      cell.moles *= 1 - share;
      cell.kg *= 1 - share;
    } else {
      // Outside air comes in until the pressures match at the hole.
      const kg = Math.min(flow * this.density, -push * cell.volume * this.outside.molar / (MOLAR * this.outside.kelvin));
      cell.kg += kg;
      cell.moles += kg / this.outside.molar;
    }
  }
}
