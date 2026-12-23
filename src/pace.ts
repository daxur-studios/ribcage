/**
 * Purpose: decides when a page asks for physics steps and how far through them it draws, so a moment
 * that costs too much plays as smooth slow motion and not as a stutter.
 * Value: every step stays 1/60 s and none is skipped, so the world ends the same however slowly it was
 * shown. It is plain arithmetic on the times it is told: no clock, no rendering, testable in Node.
 */

const STEP = 1 / 60;
/** Steps kept finished ahead of the picture, so one late step is not seen. Each adds 1/60 s of delay. */
const LEAD = 3;
/** Below this many steps ahead the picture slows further. */
const LOW = 1.5;
/** The share of the machine's measured pace the picture uses; the rest refills the lead. */
const ROOM = 0.9;
/** Seconds the speed takes to ease down, and back up. */
const DOWN = 0.05;
const UP = 0.2;
/** How much of the way to a cheaper step's cost the estimate moves, per step. */
const FORGET = 0.3;
/** Without slow motion: the most steps the picture may fall behind before the time is dropped. */
const DROP = 4;

export class Pace {
  /** Ease into slow motion when steps are late. Off: run when due, freeze while late, then catch up. */
  readonly slowMo: boolean;
  /** Steps finished, and steps drawn (with the part of the one being drawn). */
  ready: number;
  shown: number;
  /** The world's drawn speed over the last moments: 1 is real time. */
  speed = 1;
  #rate = 1;
  #cost = 0;
  #asked = 0;
  /** Seconds the call has been out, counted from the second frame that found it so: the first may only be a slow frame. */
  #running = -1;
  /** Steps a frame of the page covers in real time. */
  #frame = 1;
  #owed = 0;
  /** Where the picture was at the last tick. */
  #last: number;

  constructor(slowMo: boolean, steps = 0) {
    this.slowMo = slowMo;
    this.ready = this.shown = this.#last = steps;
  }

  /** Moves the picture on by `dt` seconds. Returns how many steps to start now, 0 for none. */
  tick(dt: number): number {
    if (dt <= 0) return this.#ask();
    const t = Math.min(dt, 0.1);
    this.#frame += (t / STEP - this.#frame) * 0.2;
    if (this.#asked > 0) {
      this.#running = this.#running < 0 ? 0 : this.#running + t;
      // The step being waited for already shows it is dear.
      this.#cost = Math.max(this.#cost, this.#running / this.#asked);
    }
    if (this.slowMo) {
      let want = Math.min(1, (ROOM * STEP) / Math.max(1e-6, this.#cost));
      // Slower still as the lead runs out, so the picture brakes and does not hit the last step.
      if (want < 1) want *= Math.min(1, (this.ready - this.shown) / LOW);
      this.#rate += (want - this.#rate) * (1 - Math.exp(-t / (want < this.#rate ? DOWN : UP)));
      if (this.#rate > 0.995) this.#rate = 1;
    } else {
      this.#owed = Math.min(this.#owed + dt / STEP, DROP);
    }
    this.shown = Math.min(this.ready, this.shown + (this.#rate * t) / STEP);
    this.speed += (((this.shown - this.#last) * STEP) / t - this.speed) * (1 - Math.exp(-t / 0.25));
    this.#last = this.shown;
    return this.#ask();
  }

  /**
   * The steps asked for have finished and took `seconds` of physics together: the time the core gives,
   * not how long the page waited, or a page that draws slowly would slow the world too. Returns how
   * many to start next.
   */
  done(seconds: number): number {
    const each = seconds / Math.max(1, this.#asked);
    this.#cost = each > this.#cost ? each : this.#cost + (each - this.#cost) * FORGET;
    if (!this.slowMo) this.shown = this.ready;
    this.ready += this.#asked;
    this.#asked = 0;
    this.#running = -1;
    return this.slowMo ? this.#ask() : 0;
  }

  #ask(): number {
    if (this.#asked > 0) return 0;
    let n = Math.min(2, Math.floor(this.#owed + 1e-9));
    if (this.slowMo) {
      // A page drawing fewer frames needs more steps ahead. Dear steps go one at a time: a pair would
      // keep the picture waiting twice as long.
      const frame = Math.max(1, this.#frame);
      const room = Math.floor(this.shown + LEAD - 1 + frame - this.ready + 1e-9);
      n = Math.min(room, Math.max(1, Math.floor((0.5 * STEP * frame) / Math.max(1e-6, this.#cost))), 8);
    }
    if (n <= 0) return 0;
    if (!this.slowMo) this.#owed -= n;
    this.#asked = n;
    return n;
  }
}
