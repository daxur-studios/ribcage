/** Purpose: turns uneven frame times into whole physics steps. Value: the same steps on any screen, with a cap so a slow frame cannot snowball. */
export const MAX_STEPS_PER_FRAME = 4;

export class StepClock {
  #left = 0;

  constructor(readonly stepSeconds: number) {}

  /** How far the picture is between the last two steps, 0 to 1. */
  get blend(): number {
    return Math.min(1, this.#left / this.stepSeconds);
  }

  /** Adds frame time and returns the steps now due. */
  advance(seconds: number): number {
    this.#left = Math.min(this.#left + Math.max(0, seconds), MAX_STEPS_PER_FRAME * this.stepSeconds);
    // A hair of tolerance, so a 60 Hz screen gets one step a frame instead of none and then two.
    const due = Math.floor(this.#left / this.stepSeconds + 1e-6);
    this.#left = Math.max(0, this.#left - due * this.stepSeconds);
    return due;
  }

  reset(): void {
    this.#left = 0;
  }
}
