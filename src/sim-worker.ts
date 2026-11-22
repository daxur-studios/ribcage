/**
 * Purpose: the simulation worker (plan 008, phase 8.11): it owns the world and its pool workers,
 * and answers the page's calls (`SimHost`) one at a time.
 * Value: the page's thread only draws; the step, and the merge in island order, run here. If pool
 * workers cannot start (no nested workers), it runs with a pool of zero and says why.
 */

import { Core } from './core.ts';
import { PoolFailure, SimHost, transferables, type HostHooks } from './sim-host.ts';
import { POOL_REPLY_TIMEOUT_MS, WorkerLane } from './worker-lane.ts';

/** Messages between the page (`SimClient`) and this worker. */
export type ToSim =
  | { kind: 'init'; module: WebAssembly.Module; pool: number; timeoutMs?: number; poolUrl: string }
  | { kind: 'call'; id: number; method: string; args: unknown[] };
export type FromSim =
  | { kind: 'ready'; running: number; note: string }
  | { kind: 'result'; id: number; ok: true; value: unknown }
  | { kind: 'result'; id: number; ok: false; error: string; name: string };

interface Scope {
  onmessage: ((e: MessageEvent<ToSim>) => void) | null;
  postMessage(m: FromSim, transfer?: Transferable[]): void;
}
const scope = globalThis as unknown as Scope;

let host: SimHost | null = null;

async function init(m: Extract<ToSim, { kind: 'init' }>): Promise<void> {
  const core = await Core.instantiate(m.module);
  const lanes: WorkerLane[] = [];
  let note = '';
  if (m.pool > 0 && typeof Worker === 'undefined') note = 'workers cannot start workers here: pool of zero';
  else {
    const started = await Promise.allSettled(
      Array.from({ length: m.pool }, (_, k) => WorkerLane.start(new Worker(m.poolUrl, { type: 'module', name: `pool ${k + 1}` }), m.module, `pool worker ${k + 1}`, m.timeoutMs ?? POOL_REPLY_TIMEOUT_MS)),
    );
    for (const r of started) if (r.status === 'fulfilled') lanes.push(r.value);
    const failed = started.find((r) => r.status === 'rejected');
    if (failed) {
      // A partial pool would give the same hashes, but a pool that half started is a sign of
      // trouble: run on this worker alone and say so.
      for (const lane of lanes) lane.close();
      lanes.length = 0;
      note = `pool workers could not start (${String((failed as PromiseRejectedResult).reason)}): pool of zero`;
    }
  }
  const hooks: HostHooks = {
    killPool: (k) => lanes[k]?.killBehindBack(),
    crashPool: (k) => lanes[k]?.crash(),
    poolInfo: () => ({ running: lanes.length, note }),
  };
  host = new SimHost(core, lanes, hooks);
  scope.postMessage({ kind: 'ready', running: lanes.length, note });
}

scope.onmessage = (e) => {
  const m = e.data;
  if (m.kind === 'init') {
    init(m).catch((err: unknown) => {
      // No core: thrown uncaught, so the page sees an `error` at once and falls back to its thread.
      setTimeout(() => {
        throw err;
      });
    });
    return;
  }
  if (host === null) {
    scope.postMessage({ kind: 'result', id: m.id, ok: false, error: 'the simulation worker has not started', name: 'Error' });
    return;
  }
  host.call(m.method, m.args).then(
    (value) => scope.postMessage({ kind: 'result', id: m.id, ok: true, value }, transferables(value)),
    (err: unknown) =>
      scope.postMessage({
        kind: 'result',
        id: m.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        name: err instanceof PoolFailure ? 'PoolFailure' : err instanceof Error ? err.name : 'Error',
      }),
  );
};
