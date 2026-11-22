/**
 * Purpose: a pool worker as a `Lane` (plan 008, phase 8.11): task packets go out as transferred
 * ArrayBuffers in one message per step, replies come back the same way.
 * Value: every way a pool worker can fail ends the step loudly: a reported exception, an uncaught
 * one (`error`), a message that cannot be read (`messageerror`), and silence (a worker that died
 * or hangs) after `timeoutMs`.
 */

import { PoolFailure, type Lane } from './sim-host.ts';

/** How long a pool worker may take to answer one step's islands before the step fails. Far above
 * any island solve (a B3 island takes milliseconds), so only a dead or hung worker reaches it. */
export const POOL_REPLY_TIMEOUT_MS = 5000;

/** Messages between a lane and its pool worker. */
export type ToPool = { kind: 'init'; module: WebAssembly.Module } | { kind: 'tasks'; id: number; tasks: ArrayBuffer[] } | { kind: 'crash' };
export type FromPool = { kind: 'ready' } | { kind: 'replies'; id: number; replies: ArrayBuffer[] } | { kind: 'failed'; id: number; error: string };

interface Pending {
  id: number;
  ok: (replies: Uint8Array[]) => void;
  fail: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class WorkerLane implements Lane {
  readonly #worker: Worker;
  readonly #name: string;
  readonly #timeoutMs: number;
  #pending: Pending | null = null;
  #dead: string | null = null;
  #next = 1;

  private constructor(worker: Worker, name: string, timeoutMs: number) {
    this.#worker = worker;
    this.#name = name;
    this.#timeoutMs = timeoutMs;
    worker.onmessage = (e: MessageEvent<FromPool>) => this.#message(e.data);
    worker.onerror = (e: ErrorEvent) => {
      e.preventDefault();
      this.#die(`${name} threw: ${e.message || 'an uncaught error'}`);
    };
    worker.onmessageerror = () => this.#die(`${name} sent a message that could not be read`);
  }

  /** Starts the lane once its worker has the core; rejects if it does not say ready in time. */
  static start(worker: Worker, module: WebAssembly.Module, name: string, timeoutMs = POOL_REPLY_TIMEOUT_MS): Promise<WorkerLane> {
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        worker.terminate();
        fail(new Error(`${name} did not start in ${timeoutMs} ms`));
      }, timeoutMs);
      worker.onmessage = (e: MessageEvent<FromPool>) => {
        clearTimeout(timer);
        if (e.data.kind === 'ready') ok(new WorkerLane(worker, name, timeoutMs));
        else {
          worker.terminate();
          fail(new Error(`${name} could not start: ${e.data.kind === 'failed' ? e.data.error : e.data.kind}`));
        }
      };
      worker.onerror = (e: ErrorEvent) => {
        e.preventDefault();
        clearTimeout(timer);
        worker.terminate();
        fail(new Error(`${name} could not start: ${e.message || 'an error'}`));
      };
      worker.postMessage({ kind: 'init', module } satisfies ToPool);
    });
  }

  solve(tasks: Uint8Array[]): Promise<Uint8Array[]> {
    if (this.#dead !== null) return Promise.reject(new PoolFailure(this.#dead));
    if (this.#pending !== null) return Promise.reject(new PoolFailure(`${this.#name} was asked twice in one step`));
    const id = this.#next++;
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => this.#die(`${this.#name} did not answer within ${this.#timeoutMs} ms`), this.#timeoutMs);
      this.#pending = { id, ok, fail, timer };
      // Each packet is its own buffer (`Core.islandPack` slices), so it moves without a copy.
      const buffers = tasks.map((t) => t.buffer as ArrayBuffer);
      this.#worker.postMessage({ kind: 'tasks', id, tasks: buffers } satisfies ToPool, buffers);
    });
  }

  /** Test hook: makes the worker throw on its next task, uncaught. */
  crash(): void {
    this.#worker.postMessage({ kind: 'crash' } satisfies ToPool);
  }

  /** Test hook: ends the worker without telling the lane, as a crashed tab process would. */
  killBehindBack(): void {
    this.#worker.terminate();
  }

  close(): void {
    this.#die(`${this.#name} was closed`);
  }

  #message(m: FromPool): void {
    const p = this.#pending;
    if (m.kind === 'ready') return;
    if (p === null || m.id !== p.id) {
      this.#die(`${this.#name} answered a step it was not asked`);
      return;
    }
    clearTimeout(p.timer);
    this.#pending = null;
    if (m.kind === 'replies') p.ok(m.replies.map((b) => new Uint8Array(b)));
    else this.#die(`${this.#name} failed: ${m.error}`, p);
  }

  #die(reason: string, p: Pending | null = this.#pending): void {
    if (this.#dead === null) this.#dead = reason;
    this.#pending = null;
    if (p) {
      clearTimeout(p.timer);
      p.fail(new PoolFailure(reason));
    }
    this.#worker.terminate();
  }
}
