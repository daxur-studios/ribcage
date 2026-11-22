/**
 * Purpose: what every page does to start its simulation (plan 008, phase 8.11a): read `?pool=`,
 * start the `SimClient` with the built workers, and say in words where it runs.
 * Value: one place decides the default pool size and the status text, so the pages agree.
 */

import { SimClient } from './sim-client.ts';

/** `?pool=`: a whole number of pool workers, 0 allowed; the default is `min(4, hardwareConcurrency - 2)`, never below 0. */
export function poolFromQuery(params: URLSearchParams, hardware: number): number {
  const asked = params.get('pool');
  if (asked !== null && /^\d+$/.test(asked)) return Math.min(64, Number(asked));
  return Math.max(0, Math.min(4, (Number.isFinite(hardware) ? hardware : 1) - 2));
}

/** A started simulation and how it was asked for. */
export interface PageSim {
  sim: SimClient;
  /** The pool asked for, and the pool workers actually running. */
  pool: number;
  running: number;
  /** Where it runs, for the status line: `worker + 2 pool`, `main thread`, with the reason when it is not as asked. */
  where: string;
}

/**
 * Starts the simulation from the page's wasm bytes. `urls` are the built workers next to the page
 * (`new URL('../src/sim-worker.js', import.meta.url)`). A worker that does not start falls back to
 * this thread (the `SimClient` says why).
 */
export async function startPageSim(wasm: BufferSource | WebAssembly.Module, params: URLSearchParams, urls: { sim: URL; pool: URL }): Promise<PageSim> {
  const pool = poolFromQuery(params, navigator.hardwareConcurrency);
  const sim = await SimClient.start({ wasm, pool, simUrl: urls.sim, poolUrl: urls.pool, mainThread: params.get('main') === '1' || (params.get('jump') === '1' && params.get('main') !== '0'), startMs: Number(params.get('startms') ?? '') || undefined });
  const st = await sim.stats();
  const note = [...new Set([sim.note, st.note].filter((s) => s !== ''))].join('; ');
  const where = sim.mode === 'worker' ? `simulation in a worker + ${st.running} pool (asked ${pool})` : 'simulation on the main thread (pool 0)';
  return { sim, pool, running: sim.mode === 'worker' ? st.running : 0, where: note === '' ? where : `${where} · ${note}` };
}
