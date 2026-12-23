/**
 * Purpose: the simulation's side of the browser threads (plan 008, phase 8.11): one `World`, a
 * step that hands islands to pool lanes as byte copies and merges them back in island order, and a
 * dispatcher for the calls the page makes. It runs in the simulation worker, or on the main thread
 * when workers cannot start, and in Node tests with lanes that are other cores in the same thread.
 * Value: the results are bit for bit `World.step`'s on any number of lanes, so the page can move
 * the simulation off its thread without a different hash; a lane that fails stops the simulation
 * loudly instead of stepping on with a hole in it.
 */

import { CommandBatch } from './commands.ts';
import type { Core, CoreEvent } from './core.ts';
import { World } from './world.ts';

/** One pool worker as the step sees it: task packets in, reply packets out, in the same order. */
export interface Lane {
  solve(tasks: Uint8Array[]): Promise<Uint8Array[]>;
  /** Stops the lane for good; a solve in flight rejects. */
  close(): void;
}

/** A lane failed or answered wrongly. The step was abandoned and the world can only be freed. */
export class PoolFailure extends Error {
  override name = 'PoolFailure';
}

/** What the last steps did with their islands, for the test page and the status line. */
export interface LaneStats {
  steps: number;
  /** Islands solved in place (lane 0) and on pool lanes, summed over the steps. */
  local: number;
  pooled: number;
  /** Wall time of each part of the pooled steps, in ms summed over the steps (B3 follow-up). */
  ms?: StepPhases;
}

/** The parts of a pooled step: begin, weigh and pack, solve here, wait for lanes, unpack, finish. */
export interface StepPhases {
  begin: number;
  pack: number;
  local: number;
  wait: number;
  unpack: number;
  finish: number;
}

/**
 * Islands to lanes, longest first (LPT): each island in order of falling weight (ties by index)
 * goes to the pool lane with the least weight so far (ties to the lowest), or to lane 0 when it is
 * strictly lighter still. Lane 0 is the simulation's own thread; an island of weight 0 (needs no
 * solve) always stays there. Which lane
 * solves an island never changes a result, only the time.
 */
export function assignIslands(weights: number[], lanes: number): number[][] {
  const out: number[][] = Array.from({ length: lanes }, () => []);
  const load = new Array<number>(lanes).fill(0);
  const order = weights.map((w, i) => i).sort((a, b) => weights[b]! - weights[a]! || a - b);
  for (const i of order) {
    let best = 0;
    if (weights[i]! > 0 && lanes > 1) {
      // Pool lanes first: lane 0 packs every other lane's islands before it solves its own, so it
      // starts last and takes an island only when it is strictly the lightest.
      best = 1;
      for (let k = 2; k < lanes; k++) if (load[k]! < load[best]!) best = k;
      if (load[0]! < load[best]!) best = 0;
    }
    out[best]!.push(i);
    load[best]! += weights[i]!;
  }
  for (const list of out) list.sort((a, b) => a - b);
  return out;
}

/**
 * One step on `world` with `lanes` pool lanes beside this thread: begin, send each pool lane its
 * islands as one message, solve this thread's islands meanwhile, read the replies back, finish
 * (the merge runs in island order). With no lanes it is the plain step. Any lane failure abandons
 * the step and throws a `PoolFailure`.
 */
export async function stepWithLanes(world: World, lanes: Lane[], stats?: LaneStats): Promise<number> {
  const core = world.core;
  const h = world.host;
  if (lanes.length === 0) {
    if (stats) stats.steps++;
    return core.step(h);
  }
  const ms = stats ? (stats.ms ??= { begin: 0, pack: 0, local: 0, wait: 0, unpack: 0, finish: 0 }) : null;
  let t = performance.now();
  const lap = (k: keyof StepPhases): void => {
    if (!ms) return;
    const now = performance.now();
    ms[k] += now - t;
    t = now;
  };
  const n = core.stepBegin(h);
  lap('begin');
  try {
    const weights: number[] = [];
    for (let i = 0; i < n; i++) weights.push(core.islandWeight(h, i));
    const plan = assignIslands(weights, lanes.length + 1);
    const sent = lanes.map((lane, k) => {
      const islands = plan[k + 1]!;
      if (islands.length === 0) return Promise.resolve({ islands, replies: [] as Uint8Array[] });
      const tasks = islands.map((i) => core.islandPack(h, i));
      return lane.solve(tasks).then((replies) => ({ islands, replies }));
    });
    // Every rejection is handled by the Promise.all below; this stops an unhandled-rejection report
    // for a lane that fails after another already did.
    for (const p of sent) p.catch(() => {});
    lap('pack');
    for (const i of plan[0]!) core.islandSolveLocal(h, i);
    lap('local');
    const back = await Promise.all(sent);
    lap('wait');
    for (const { islands, replies } of back) {
      if (replies.length !== islands.length) throw new PoolFailure(`a pool lane answered ${replies.length} islands of ${islands.length}`);
      islands.forEach((i, j) => {
        if (!core.islandUnpack(h, i, replies[j]!)) throw new PoolFailure(`the reply for island ${i} could not be read`);
      });
    }
    lap('unpack');
    if (stats) {
      stats.steps++;
      stats.local += plan[0]!.length;
      stats.pooled += n - plan[0]!.length;
    }
  } catch (e) {
    core.stepAbandon(h);
    throw e instanceof PoolFailure ? e : new PoolFailure(e instanceof Error ? e.message : String(e));
  }
  const substeps = core.stepFinish(h);
  lap('finish');
  return substeps;
}

/** How much of a step's island work the copies add, measured on one thread (see `measureCopyShare`). */
export interface CopyShare {
  steps: number;
  islands: number;
  /** Milliseconds summed over the steps: packing tasks, the pool side's run (unpack, solve, pack
   * the reply), solving the same islands in place, reading the replies back. */
  packMs: number;
  runMs: number;
  solveMs: number;
  unpackMs: number;
  /** Copy work over copy plus solve work: (pack + (run − solve) + unpack) / (that + solve). */
  share: number;
  /** Bytes sent and received over the steps. */
  taskBytes: number;
  replyBytes: number;
}

/**
 * Takes `steps` steps of `world` with every solved island also packed, run on a second host of
 * the same core and read back, so the copy protocol's cost is timed against the solve it carries,
 * on one thread with no scheduling noise. Each kind of work is timed as one block over all islands,
 * so a coarse browser clock still adds up. The step's result is unchanged: the reply read back is
 * bit for bit the island solved in place. `before(s)` gives the command bytes for step `s`.
 */
export function measureCopyShare(world: World, steps: number, before: (s: number) => Uint8Array[] = () => []): CopyShare {
  const core = world.core;
  const h = world.host;
  const pool = core.hostNew();
  const out: CopyShare = { steps, islands: 0, packMs: 0, runMs: 0, solveMs: 0, unpackMs: 0, share: 0, taskBytes: 0, replyBytes: 0 };
  try {
    for (let s = 0; s < steps; s++) {
      for (const bytes of before(s)) if (bytes.byteLength > 0) world.apply(CommandBatch.fromBytes(bytes));
      const n = core.stepBegin(h);
      const live: number[] = [];
      for (let i = 0; i < n; i++) if (core.islandWeight(h, i) > 0) live.push(i);
      let t = performance.now();
      const tasks = live.map((i) => core.islandPack(h, i));
      out.packMs += performance.now() - t;
      t = performance.now();
      const replies = tasks.map((task) => core.taskRun(pool, task));
      out.runMs += performance.now() - t;
      t = performance.now();
      for (const i of live) core.islandSolveLocal(h, i);
      out.solveMs += performance.now() - t;
      t = performance.now();
      live.forEach((i, j) => {
        if (!replies[j] || !core.islandUnpack(h, i, replies[j]!)) throw new PoolFailure(`island ${i} did not come back`);
      });
      out.unpackMs += performance.now() - t;
      core.stepFinish(h);
      out.islands += live.length;
      for (const b of tasks) out.taskBytes += b.byteLength;
      for (const b of replies) out.replyBytes += b!.byteLength;
    }
  } finally {
    core.hostFree(pool);
  }
  const copy = out.packMs + Math.max(0, out.runMs - out.solveMs) + out.unpackMs;
  out.share = copy / (copy + out.solveMs);
  return out;
}

/**
 * The world reads the page may ask for: no-argument getters and methods with plain arguments.
 * `['snapshot', origin]` takes the render origin (ABI 31, `src/render-origin.ts`) as three numbers.
 * `blasts` is the last step's blast rows (`Core.blasts`, plan 022, 22.5).
 */
const READS = new Set([
  'events', 'stateHash', 'physicsHash', 'stepCount', 'segments', 'bodies', 'joints', 'aero', 'estimate', 'sleep', 'vessels',
  'windAt', 'temperatures', 'beamStrengths', 'waterSample', 'vesselProps', 'segmentProps', 'nodeCount', 'beamCount', 'compartmentFlooded', 'waterDragCapped', 'positions',
  'snapshot', 'deformGrid', 'craftPairs', 'selfStats', 'tankFuel', 'packed', 'erosion',
]);

/** One world read as the page asks for it: its name, then its arguments. `vesselPropsAll` is every
 * vessel's `vesselProps`, in vessel order; `blasts` the last step's blast rows. */
export type ReadSpec = [name: string, ...args: unknown[]];

/** One frame's work (the page's `frame` call): the steps, and the reads it gathers around them. */
export interface FrameArgs {
  /** One command list per step, applied before it (empty lists are fine). */
  lists: Uint8Array[];
  /** The step number the first list is for, and a hash is taken after every `every`-th step. */
  start?: number;
  every?: number;
  /** Reads taken just before the last list is applied (the picture a frame blends from). */
  before?: ReadSpec[];
  /** Reads taken after the last step. */
  after?: ReadSpec[];
  /** Collect the events of every step. */
  events?: boolean;
  /** `false` leaves out the hash after the last step (`hash` is then 0n), which reads the whole world. */
  hash?: boolean;
}

export interface FrameResult {
  /** The last step's substeps and the commands the core refused over all lists. */
  substeps: number;
  rejected: number;
  /** The state hash after each step whose number (start + i + 1) is a multiple of `every`, then the one after the last step. */
  hashes: bigint[];
  hash: bigint;
  events: CoreEvent[];
  /** What each list and its step took, milliseconds, without the reads and hashes around them. */
  stepMs: number[];
  before: unknown[] | null;
  after: unknown[] | null;
}

/** Test hooks of the place the host runs in (the simulation worker's pool). */
export interface HostHooks {
  killPool?(k: number): void;
  crashPool?(k: number): void;
  /** Pool lanes running, and why there are fewer than asked for (empty when all started). */
  poolInfo?(): { running: number; note: string };
}

/**
 * The dispatcher: `call(method, args)` runs one of the page's calls on the world. Methods:
 * `reset`, `apply(bytes)`, `step()`, `steps(lists)` (one list per step, applied before it),
 * `read(name, ...args)`, `setEstimate(on)`, `stats()`, `copyShare(steps)`, `killPool(k)`,
 * `crashPool(k)`. After a pool failure every call throws.
 */
export class SimHost {
  readonly #core: Core;
  readonly #lanes: Lane[];
  readonly #hooks: HostHooks;
  #world: World;
  #broken: string | null = null;
  /** Calls run one at a time, in arrival order: a read never lands inside a step's await. */
  #queue: Promise<unknown> = Promise.resolve();
  readonly #stats: LaneStats = { steps: 0, local: 0, pooled: 0 };

  constructor(core: Core, lanes: Lane[] = [], hooks: HostHooks = {}) {
    this.#core = core;
    this.#lanes = lanes;
    this.#hooks = hooks;
    this.#world = new World(core);
  }

  get world(): World {
    return this.#world;
  }

  call(method: string, args: unknown[]): Promise<unknown> {
    const next = this.#queue.then(() => this.#run(method, args));
    this.#queue = next.catch(() => {});
    return next;
  }

  async #run(method: string, args: unknown[]): Promise<unknown> {
    if (this.#broken !== null) throw new PoolFailure(`the simulation stopped: ${this.#broken}`);
    try {
      return await this.#dispatch(method, args);
    } catch (e) {
      if (e instanceof PoolFailure) {
        this.#broken = e.message;
        for (const lane of this.#lanes) lane.close();
      }
      throw e;
    }
  }

  #read(name: string, args: unknown[]): unknown {
    const w = this.#world;
    if (name === 'vesselPropsAll') return Array.from({ length: w.vessels().ids }, (_, i) => w.vesselProps(i));
    if (name === 'blasts') return w.core.blasts(w.host);
    if (!READS.has(name)) throw new Error(`no world read named ${name}`);
    const v = (w as unknown as Record<string, unknown>)[name];
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).apply(w, args) : v;
  }

  #reads(specs: ReadSpec[]): unknown[] {
    return specs.map(([name, ...args]) => this.#read(name, args));
  }

  /** The steps of one page frame with the reads it needs, in one call (see `FrameArgs`). */
  async #frame(f: FrameArgs): Promise<FrameResult> {
    const w = this.#world;
    const out: FrameResult = { substeps: 0, rejected: 0, hashes: [], hash: 0n, events: [], stepMs: [], before: null, after: null };
    const start = f.start ?? 0;
    const n = f.lists.length;
    for (let i = 0; i < n; i++) {
      const bytes = f.lists[i]!;
      if (i === n - 1 && f.before) out.before = this.#reads(f.before);
      const t = performance.now();
      if (bytes.byteLength > 0) out.rejected += w.apply(CommandBatch.fromBytes(bytes)).rejected;
      out.substeps = await stepWithLanes(w, this.#lanes, this.#stats);
      out.stepMs.push(performance.now() - t);
      if (f.events) out.events.push(...w.events());
      if (f.every !== undefined && (start + i + 1) % f.every === 0) out.hashes.push(w.stateHash);
    }
    if (f.hash !== false) out.hash = w.stateHash;
    if (f.after) out.after = this.#reads(f.after);
    return out;
  }

  async #dispatch(method: string, args: unknown[]): Promise<unknown> {
    const w = this.#world;
    switch (method) {
      case 'reset':
        w.free();
        this.#world = new World(this.#core);
        return null;
      case 'apply':
        return w.apply(CommandBatch.fromBytes(args[0] as Uint8Array));
      case 'step':
        return stepWithLanes(w, this.#lanes, this.#stats);
      case 'steps': {
        let substeps = 0;
        for (const bytes of args[0] as Uint8Array[]) {
          if (bytes.byteLength > 0) w.apply(CommandBatch.fromBytes(bytes));
          substeps = await stepWithLanes(w, this.#lanes, this.#stats);
        }
        return substeps;
      }
      case 'reads':
        return this.#reads(args[0] as ReadSpec[]);
      case 'frame':
        return this.#frame(args[0] as FrameArgs);
      case 'setEstimate':
        w.setEstimate(args[0] as boolean);
        return null;
      case 'saveWorld':
        return w.save();
      case 'loadWorld':
        w.load(args[0] as Uint8Array);
        return null;
      case 'read':
        return this.#read(args[0] as string, args.slice(1));
      case 'stats':
        return { ...this.#stats, lanes: this.#lanes.length, ...(this.#hooks.poolInfo?.() ?? { running: this.#lanes.length, note: '' }) };
      case 'copyShare':
        return measureCopyShare(w, args[0] as number);
      case 'killPool':
        this.#hooks.killPool?.(args[0] as number);
        return null;
      case 'crashPool':
        this.#hooks.crashPool?.(args[0] as number);
        return null;
      default:
        throw new Error(`no simulation call named ${method}`);
    }
  }
}

/** The ArrayBuffers inside a call's result (typed arrays, nested in plain objects and arrays), to
 * transfer instead of copy: every read is already a copy, so nothing here keeps them. */
export function transferables(v: unknown, out: ArrayBuffer[] = [], seen = new Set<ArrayBuffer>()): ArrayBuffer[] {
  if (ArrayBuffer.isView(v)) {
    const b = v.buffer;
    if (b instanceof ArrayBuffer && !seen.has(b) && v.byteOffset === 0 && v.byteLength === b.byteLength) {
      seen.add(b);
      out.push(b);
    }
  } else if (Array.isArray(v)) {
    for (const x of v) transferables(x, out, seen);
  } else if (v !== null && typeof v === 'object') {
    for (const x of Object.values(v)) transferables(x, out, seen);
  }
  return out;
}
