/**
 * Progress for `daxur queue run`: one JSON object per line on stdout. Printing is the only effect;
 * results never depend on it.
 *
 * Two kinds:
 * - checkpoint: a milestone the test reaches from a known list (a spot, a scene, a speed, a phase).
 *   `done` of `total` gives a percentage on the ticket.
 * - heartbeat: "still running" with the simulated time, at most one line per 10 s of wall clock, so a
 *   stuck test stops emitting and shows as silent on the ticket.
 */

const HEARTBEAT_MS = 10_000;
let lastHeartbeat = 0;

function print(line: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

/** Marks checkpoint `done` of `total`, with a short label such as the spot or scene just finished. */
export function checkpoint(done: number, total: number, label: string): void {
  print({ type: "progress", done, total, unit: "checkpoints", message: label });
}

/** Liveness: emits at most one heartbeat per 10 s of wall clock. `simSeconds` is the simulated time reached. */
export function heartbeat(simSeconds?: number): void {
  const now = Date.now();
  if (now - lastHeartbeat < HEARTBEAT_MS) return;
  lastHeartbeat = now;
  const line: Record<string, unknown> = { type: "heartbeat" };
  if (simSeconds !== undefined) line["sim"] = Number(simSeconds.toFixed(2));
  print(line);
}

/** Counts through a known list: `const cp = checkpoints(spots.length, "spots"); cp.next(spot.name);` */
export class Checkpoints {
  private doneCount = 0;
  private readonly total: number;
  private readonly unit: string;
  constructor(total: number, unit = "checkpoints") {
    this.total = total;
    this.unit = unit;
  }
  next(label: string): void {
    this.doneCount++;
    checkpoint(this.doneCount, this.total, `${this.unit}: ${label}`);
  }
}
