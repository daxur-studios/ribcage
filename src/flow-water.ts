/**
 * Purpose: flowing water for one 128 m square of ground: rivers that run downhill, pool, flood and
 * drain into a sea held at a fixed level. The solver is ER 033's virtual pipes, the same source the
 * valley page uses, in its own small wasm (`flow_water.wasm`).
 * Value: a consuming game gets the river without copying the experiment. It never touches the node-beam
 * world: the host reads `sample` and applies whatever push it wants, so worlds without it are unchanged.
 */

/** Cells along each side. A cell is one square metre. */
export const FLOW_CELLS = 128;
/** Water ticks per second: one for every two 60 Hz physics steps. */
export const FLOW_HZ = 30;

const N = FLOW_CELLS;
const PIPES = 1;

interface FlowExports {
  memory: WebAssembly.Memory;
  buffer(index: number): number;
  advance(model: number, wall: number, start: number, end: number): void;
  advance_lava(wall: number, start: number, end: number, dt: number, density: number, viscosity: number, strength: number): void;
}

/** What makes a liquid thick: it drags on itself, and holds still until the push beats its strength. */
export interface FlowLava {
  /** kg/m³. */
  density: number;
  /** Pa·s. */
  viscosity: number;
  /** Yield strength, Pa: a thin enough layer on a gentle enough slope stops. */
  strength: number;
}

/** The two presets compared in ER 036. Gameplay settings, not measured rock. */
export const RUNNY_LAVA: Readonly<FlowLava> = { density: 2700, viscosity: 9000, strength: 1100 };
export const THICK_LAVA: Readonly<FlowLava> = { density: 2700, viscosity: 45000, strength: 3200 };

export interface FlowSample {
  /** Metres of water above the bed; 0 when dry or outside the square. */
  depth: number;
  /** Height of the water's surface, or of the bed when dry, in the bed's own metres. */
  surface: number;
  /** Current along x and z, m/s. */
  vx: number;
  vz: number;
}

export interface FlowOptions {
  /** Border cells whose bed is below this level are held at it, so a river can run into a sea. */
  seaLevel?: number;
  /**
   * Flows as lava instead of water. It only flows: no heat, cooling or mixing, and each instance is one
   * liquid. A source is a vent; `setSource(index, 0)` shuts it off.
   */
  lava?: Readonly<FlowLava>;
}

export class FlowWater {
  /** Bed height at each cell's centre, `x + z * FLOW_CELLS`. Change it to dig or dam. */
  readonly bed: Float32Array;
  readonly depth: Float32Array;
  readonly #x: Float32Array;
  readonly #z: Float32Array;
  readonly #wasm: FlowExports;
  readonly #sea: { cell: number; level: number }[] = [];
  readonly #lava: Readonly<FlowLava> | null;
  readonly #sources: { cells: readonly number[]; rate: number }[] = [];
  /** Cubic metres added by sources, and exchanged with the sea (positive when it flows in here). */
  supplied = 0;
  fromSea = 0;

  /** Each instance has its own memory. `bed` holds `FLOW_CELLS` squared heights in metres. */
  constructor(module: WebAssembly.Module, bed: ArrayLike<number>, options: FlowOptions = {}) {
    if (bed.length !== N * N) throw new RangeError(`flow water needs ${N * N} bed heights`);
    this.#wasm = new WebAssembly.Instance(module).exports as unknown as FlowExports;
    // Ask for every buffer before viewing one: the first call allocates and may grow the memory.
    const at = [0, 1, 2, 3].map((i) => this.#wasm.buffer(i));
    const view = (i: number): Float32Array => new Float32Array(this.#wasm.memory.buffer, at[i]!, N * N);
    this.bed = view(0);
    this.depth = view(1);
    this.#x = view(2);
    this.#z = view(3);
    this.bed.set(bed);
    const lava = options.lava;
    if (lava && !(lava.density > 0 && lava.viscosity >= 0 && lava.strength >= 0)) throw new RangeError('invalid lava');
    this.#lava = lava ? { ...lava } : null;
    const level = options.seaLevel;
    if (level === undefined) return;
    for (let i = 0; i < N * N; i++) {
      const x = i % N;
      const z = Math.floor(i / N);
      if (x !== 0 && z !== 0 && x !== N - 1 && z !== N - 1) continue;
      if (this.bed[i]! < level) this.#sea.push({ cell: i, level });
    }
  }

  /** Fills every cell whose bed is below `level` up to it. */
  fill(level: number): void {
    for (let i = 0; i < N * N; i++) this.depth[i] = Math.max(this.depth[i]!, level - this.bed[i]!);
  }

  /** Adds a spring over `cells`, sharing `rate` cubic metres a second. Returns its index for `setSource`. */
  addSource(cells: readonly number[], rate: number): number {
    if (cells.length === 0 || cells.some((c) => !Number.isInteger(c) || c < 0 || c >= N * N)) {
      throw new RangeError('a source needs cells inside the square');
    }
    this.#sources.push({ cells: [...cells], rate: 0 });
    this.setSource(this.#sources.length - 1, rate);
    return this.#sources.length - 1;
  }

  setSource(index: number, rate: number): void {
    const source = this.#sources[index];
    if (!source || !(rate >= 0) || !Number.isFinite(rate)) throw new RangeError('invalid flow source');
    source.rate = rate;
  }

  /** One 1/30 s tick. */
  tick(): void {
    for (const s of this.#sources) {
      const each = s.rate / FLOW_HZ / s.cells.length;
      for (const c of s.cells) this.depth[c] = this.depth[c]! + each;
      this.supplied += s.rate / FLOW_HZ;
    }
    // Both with the lab's gate wide open.
    const lava = this.#lava;
    if (lava) this.#wasm.advance_lava(0, 0, N, 1 / FLOW_HZ, lava.density, lava.viscosity, lava.strength);
    else this.#wasm.advance(PIPES, 0, 0, N);
    for (const { cell, level } of this.#sea) {
      const held = Math.max(0, level - this.bed[cell]!);
      this.fromSea += held - this.depth[cell]!;
      this.depth[cell] = held;
    }
  }

  /** The water at `x`, `z` metres from the square's corner. */
  sample(x: number, z: number): FlowSample {
    const i = Math.floor(x);
    const j = Math.floor(z);
    if (!(i >= 0 && j >= 0 && i < N && j < N)) return { depth: 0, surface: 0, vx: 0, vz: 0 };
    const c = i + j * N;
    const depth = this.depth[c]!;
    const surface = this.bed[c]! + depth;
    if (depth < 0.02) return { depth, surface, vx: 0, vz: 0 };
    // Each cell owns the discharge through its east and south faces.
    const k = 0.5 / depth;
    return {
      depth,
      surface,
      vx: (this.#x[c]! + (i ? this.#x[c - 1]! : 0)) * k,
      vz: (this.#z[c]! + (j ? this.#z[c - N]! : 0)) * k,
    };
  }

  /** Cubic metres of water in the square. */
  volume(): number {
    let sum = 0;
    for (const h of this.depth) sum += h;
    return sum;
  }
}

/** Something standing in the water: an upright cylinder, in metres from the square's corner. */
export interface FlowObstacle {
  x: number;
  z: number;
  radius: number;
  /** Height of its top, in the bed's own metres. */
  top: number;
}

/**
 * Lets solid things hold flowing water back. Each update, say what stands in the water: the bed under
 * it rises to its top, and sinks back once it has gone. Things narrower than a cell can let water past.
 * It works one way: the water is held, but this does not push the things holding it.
 */
export class FlowObstacles {
  readonly #flow: FlowWater;
  readonly #ground: Float32Array;
  readonly #top = new Float32Array(N * N);
  readonly #rate: number;
  #raised = new Set<number>();

  /** `rate` is how fast the bed may move, m/s: slow enough that a thing arriving makes no wall of water. */
  constructor(flow: FlowWater, rate = 2) {
    if (!(rate > 0)) throw new RangeError('invalid rate');
    this.#flow = flow;
    this.#ground = flow.bed.slice();
    this.#rate = rate;
  }

  /** Call before each `FlowWater.tick`, or less often with the `seconds` since the last call. */
  update(things: Iterable<FlowObstacle>, seconds = 1 / FLOW_HZ): void {
    const { bed } = this.#flow;
    const covered = new Set<number>();
    for (const { x, z, radius, top } of things) {
      const first = (v: number): number => Math.max(0, Math.ceil(v - radius - 0.5));
      const last = (v: number): number => Math.min(N - 1, Math.floor(v + radius - 0.5));
      for (let j = first(z); j <= last(z); j++) {
        for (let i = first(x); i <= last(x); i++) {
          const [dx, dz] = [i + 0.5 - x, j + 0.5 - z];
          const c = i + j * N;
          if (dx * dx + dz * dz > radius * radius || !(top > this.#ground[c]!)) continue;
          this.#top[c] = covered.has(c) ? Math.max(this.#top[c]!, top) : top;
          covered.add(c);
        }
      }
    }
    const most = this.#rate * seconds;
    const raised = new Set(covered);
    for (const c of new Set([...this.#raised, ...covered])) {
      const goal = covered.has(c) ? this.#top[c]! : this.#ground[c]!;
      const gap = goal - bed[c]!;
      bed[c] = Math.abs(gap) <= most ? goal : bed[c]! + Math.sign(gap) * most;
      if (bed[c] !== this.#ground[c]) raised.add(c);
    }
    this.#raised = raised;
  }
}
