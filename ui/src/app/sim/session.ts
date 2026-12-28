/**
 * Purpose: one running world on the simulation worker, advanced by frame time.
 * Value: pages never touch the worker. A restart drops answers still on their way from the last world.
 */
import { CommandBatch, STEP_SECONDS, type SimClient, type Snapshot } from '@daxur-studios/ribcage';
import { StepClock } from './clock';
import type { Drive, Scene } from './scene';

export interface Picture {
  /** The last two steps, to draw a moment between them. */
  from: Float32Array;
  to: Snapshot;
  /** Milliseconds the last step took. */
  stepMs: number;
  /** Steps since the last restart. */
  steps: number;
}

export class Session {
  readonly #client: SimClient;
  readonly #clock = new StepClock(STEP_SECONDS);
  #run = 0;
  #busy = false;
  #ready = false;
  #steps = 0;
  /** Blend position of the picture now shown. */
  #blend = 0;
  picture: Picture | null = null;

  constructor(client: SimClient) {
    this.#client = client;
  }

  get blend(): number {
    return this.#blend;
  }

  /** Replaces the world and takes its first picture. False when a later restart overtook this one. */
  async restart(scene: Scene): Promise<boolean> {
    const run = ++this.#run;
    this.#ready = false;
    this.#clock.reset();
    // The worker answers in order, so all three can be sent at once.
    const [, applied, first] = await Promise.all([this.#client.reset(), this.#client.apply(scene.setup), this.#client.read<Snapshot>('snapshot')]);
    if (run !== this.#run) return false;
    if (applied.rejected > 0) throw new Error(`The engine refused ${applied.rejected} commands while building the scene.`);
    this.#steps = 0;
    this.#blend = 0;
    this.#busy = false;
    this.#ready = true;
    this.picture = { from: first.positions, to: first, stepMs: 0, steps: 0 };
    return true;
  }

  /** Runs the steps due after `seconds` more. Skips a turn while the worker is still on the last one. */
  async advance(seconds: number, drive?: Drive): Promise<void> {
    if (!this.#ready || this.#busy) return;
    const due = this.#clock.advance(seconds);
    const blend = this.#clock.blend;
    if (due === 0) {
      this.#blend = blend;
      return;
    }
    const run = this.#run;
    this.#busy = true;
    const { from: before, to: now } = this.picture!;
    const seen = { from: before, to: now.positions };
    const lists = Array.from({ length: due }, (_, k) => {
      const batch = new CommandBatch();
      drive?.(batch, this.#steps + k, seen);
      return batch.bytes;
    });
    const result = await this.#client.frame({ lists, before: [['snapshot']], after: [['snapshot']], hash: false });
    if (run !== this.#run) return;
    this.#busy = false;
    this.#steps += due;
    this.#blend = blend;
    const [from] = result.before as [Snapshot];
    const [to] = result.after as [Snapshot];
    this.picture = { from: from.positions, to, stepMs: result.stepMs.at(-1) ?? 0, steps: this.#steps };
  }

  /** Forgets the world. Answers still on their way are dropped. */
  stop(): void {
    this.#run++;
    this.#ready = false;
  }
}
