/**
 * Purpose: the page's handle on the simulation (plan 008, phase 8.11): it starts the simulation
 * worker with a pool, or falls back to running the same `SimHost` on the page's own thread, and
 * turns calls into messages.
 * Value: the page writes one kind of code for every place the simulation can run; all of them give
 * the same hashes. A failure in the simulation or its pool rejects the call that met it, and every
 * later one, with a `PoolFailure`.
 */

import type { ApplyResult, CoreEvent } from './core.ts';
import type { CommandBatch } from './commands.ts';
import { Core } from './core.ts';
import { PoolFailure, SimHost, type FrameArgs, type FrameResult, type LaneStats, type ReadSpec } from './sim-host.ts';
import type { FromSim, ToSim } from './sim-worker.ts';

export interface SimOptions {
  /** The core: `beam_core.wasm`'s bytes or its compiled module. */
  wasm: BufferSource | WebAssembly.Module;
  /** Pool workers beside the simulation worker (0: the simulation worker solves every island). */
  pool: number;
  /** URLs of the built `sim-worker.js` and `pool-worker.js`. */
  simUrl: string | URL;
  poolUrl: string | URL;
  /** How long a pool worker may take to answer one step (default `POOL_REPLY_TIMEOUT_MS`). */
  timeoutMs?: number;
  /** Run on the page's thread, no workers (the fallback, forced). */
  mainThread?: boolean;
  /** How long the simulation worker may take to start before the page falls back (default 10 s). */
  startMs?: number;
}

/** Lane counters and the pool as it started. */
export interface SimStats extends LaneStats {
  lanes: number;
  running: number;
  note: string;
}

interface Pending {
  ok: (v: unknown) => void;
  fail: (e: Error) => void;
}

export class SimClient {
  /** Where the simulation runs, and why when it is not where it was asked to. */
  readonly mode: 'worker' | 'main';
  readonly note: string;
  readonly #worker: Worker | null;
  readonly #host: SimHost | null;
  readonly #pending = new Map<number, Pending>();
  #next = 1;
  #dead: string | null = null;

  private constructor(mode: 'worker' | 'main', note: string, worker: Worker | null, host: SimHost | null) {
    this.mode = mode;
    this.note = note;
    this.#worker = worker;
    this.#host = host;
    if (worker) {
      worker.onmessage = (e: MessageEvent<FromSim>) => {
        const m = e.data;
        if (m.kind !== 'result') return;
        const p = this.#pending.get(m.id);
        if (!p) return;
        this.#pending.delete(m.id);
        if (m.ok) p.ok(m.value);
        else p.fail(m.name === 'PoolFailure' ? new PoolFailure(m.error) : Object.assign(new Error(m.error), { name: m.name }));
      };
      worker.onerror = (e: ErrorEvent) => {
        e.preventDefault();
        this.#die(`the simulation worker failed: ${e.message || 'an uncaught error'}`);
      };
      worker.onmessageerror = () => this.#die('the simulation worker sent a message that could not be read');
    }
  }

  /** Starts the simulation: in a worker with its pool, else (no workers, or the worker did not
   * start) on this thread. */
  static async start(o: SimOptions): Promise<SimClient> {
    const module = o.wasm instanceof WebAssembly.Module ? o.wasm : await WebAssembly.compile(o.wasm);
    let note = o.mainThread ? 'main thread (asked)' : '';
    if (!o.mainThread) {
      if (typeof Worker === 'undefined') note = 'no workers here: main thread';
      else {
        try {
          const worker = new Worker(o.simUrl, { type: 'module', name: 'simulation' });
          const ready = await SimClient.#ready(worker, module, o);
          return new SimClient('worker', ready.note, worker, null);
        } catch (e) {
          note = `the simulation worker did not start (${e instanceof Error ? e.message : String(e)}): main thread`;
        }
      }
    }
    return new SimClient('main', note, null, new SimHost(await Core.instantiate(module)));
  }

  static #ready(worker: Worker, module: WebAssembly.Module, o: SimOptions): Promise<{ running: number; note: string }> {
    const startMs = o.startMs ?? 10_000;
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        worker.terminate();
        fail(new Error(`no answer in ${startMs} ms`));
      }, startMs);
      worker.onmessage = (e: MessageEvent<FromSim>) => {
        if (e.data.kind !== 'ready') return;
        clearTimeout(timer);
        ok(e.data);
      };
      worker.onerror = (e: ErrorEvent) => {
        e.preventDefault();
        clearTimeout(timer);
        worker.terminate();
        fail(new Error(e.message || 'it threw'));
      };
      worker.postMessage({ kind: 'init', module, pool: o.pool, timeoutMs: o.timeoutMs, poolUrl: String(o.poolUrl) } satisfies ToSim);
    });
  }

  /** One call to the `SimHost` (see its methods). */
  call<T>(method: string, ...args: unknown[]): Promise<T> {
    if (this.#dead !== null) return Promise.reject(new PoolFailure(this.#dead));
    if (this.#host) return this.#host.call(method, args) as Promise<T>;
    const id = this.#next++;
    return new Promise<T>((ok, fail) => {
      this.#pending.set(id, { ok: ok as (v: unknown) => void, fail });
      this.#worker!.postMessage({ kind: 'call', id, method, args } satisfies ToSim);
    });
  }

  reset(): Promise<null> {
    return this.call('reset');
  }

  apply(batch: CommandBatch | Uint8Array): Promise<ApplyResult> {
    return this.call('apply', batch instanceof Uint8Array ? batch : batch.bytes);
  }

  step(): Promise<number> {
    return this.call('step');
  }

  /** Steps once per list, applying each list first; returns the last step's substeps. */
  steps(lists: Uint8Array[]): Promise<number> {
    return this.call('steps', lists);
  }

  read<T>(name: string, ...args: unknown[]): Promise<T> {
    return this.call('read', name, ...args);
  }

  /** Several world reads in one call, answered in order. */
  reads(specs: ReadSpec[]): Promise<unknown[]> {
    return this.call('reads', specs);
  }

  /** One page frame: the steps and the reads around them in one call (see `FrameArgs`). */
  frame(args: FrameArgs): Promise<FrameResult> {
    return this.call('frame', args);
  }

  /** The whole world as a save (ABI 41; see `World.save`). */
  saveWorld(): Promise<Uint8Array> {
    return this.call('saveWorld');
  }

  /** Replaces the world with a save; rejects with the core's reason if it is refused. */
  loadWorld(bytes: Uint8Array): Promise<null> {
    return this.call('loadWorld', bytes);
  }

  stateHash(): Promise<bigint> {
    return this.read('stateHash');
  }

  events(): Promise<CoreEvent[]> {
    return this.read('events');
  }

  stats(): Promise<SimStats> {
    return this.call('stats');
  }

  /** Ends the simulation and its pool; later calls reject. */
  close(): void {
    this.#die('the simulation was closed');
  }

  #die(reason: string): void {
    if (this.#dead === null) this.#dead = reason;
    for (const p of this.#pending.values()) p.fail(new PoolFailure(reason));
    this.#pending.clear();
    this.#worker?.terminate();
  }
}
