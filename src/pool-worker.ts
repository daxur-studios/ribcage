/**
 * Purpose: a pool worker (plan 008, phase 8.11): it holds an empty core host and solves island
 * task packets into reply packets, nothing else. It never sees the world, the terrain or a command.
 * Value: islands solve on other threads with plain messages, no shared memory, so the page needs no
 * cross-origin isolation; the packets carry floats as their bits, so a reply is bit for bit the
 * solve the simulation worker would have done.
 */

import { Core, type HostPtr } from './core.ts';
import type { FromPool, ToPool } from './worker-lane.ts';

interface Scope {
  onmessage: ((e: MessageEvent<ToPool>) => void) | null;
  postMessage(m: FromPool, transfer?: Transferable[]): void;
}
const scope = globalThis as unknown as Scope;

let core: Core | null = null;
let host: HostPtr = 0;
let crash = false;

scope.onmessage = (e) => {
  const m = e.data;
  if (m.kind === 'init') {
    Core.instantiate(m.module).then(
      (c) => {
        core = c;
        host = c.hostNew();
        scope.postMessage({ kind: 'ready' });
      },
      (err: unknown) => scope.postMessage({ kind: 'failed', id: 0, error: err instanceof Error ? err.message : String(err) }),
    );
  } else if (m.kind === 'crash') {
    crash = true;
  } else if (m.kind === 'tasks') {
    // The crash hook throws outside any catch: the lane sees the worker's `error` event.
    if (crash) throw new Error('pool worker crash (test hook)');
    try {
      if (core === null) throw new Error('no core yet');
      const replies: ArrayBuffer[] = [];
      for (const buf of m.tasks) {
        const reply = core.taskRun(host, new Uint8Array(buf));
        if (reply === null) throw new Error('a task packet could not be read');
        replies.push(reply.buffer as ArrayBuffer);
      }
      scope.postMessage({ kind: 'replies', id: m.id, replies }, replies);
    } catch (err) {
      scope.postMessage({ kind: 'failed', id: m.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
};
