/**
 * Purpose: physics warp's arithmetic (Plan 029): how many 1/60 s steps a page frame runs to catch up
 * with the clock at a warp rate, and how many fit in the frame's time budget.
 * Value: one place the craft page and the 29.1 hash test share, so the test drives the page's own
 * catch-up path. Pure numbers: no core, no DOM.
 */

/** Milliseconds of a 16.7 ms frame the simulation may spend, leaving the rest to drawing (Plan 029). */
export const FRAME_BUDGET_MS = 12;

/** One frame's catch-up: the steps to run now, what stays owed, and whether the cap cut the frame. */
export interface CatchUp {
  n: number;
  owed: number;
  capped: boolean;
}

/**
 * Adds `add` steps to `owed` and takes the whole steps due, at most `max`. While a frame call is
 * still `pending` nothing is taken and the debt is held at `max`. A capped frame drops the rest of
 * the debt, so a slow machine runs slower instead of piling up steps it can never repay.
 */
export function catchUp(owed: number, add: number, max: number, pending: boolean): CatchUp {
  const due = owed + add;
  if (pending) return { n: 0, owed: Math.min(due, max), capped: false };
  const n = Math.min(max, Math.floor(due));
  const capped = n === max;
  return { n, owed: capped ? 0 : due - n, capped };
}

/** Steps a frame budget holds at `msPerStep` each: the warp ceiling at 60 frames a second. */
export function stepsInBudget(msPerStep: number, budgetMs = FRAME_BUDGET_MS): number {
  return msPerStep > 0 ? Math.floor(budgetMs / msPerStep) : Infinity;
}

// ---- the cap from measured cost (Plan 029, 29.2) -------------------------------------------

/** The cap on steps per frame before any step has been timed (the page's old fixed cap). */
export const START_CAP = 8;
/** The cap never falls below this (a frame that owes two steps still runs both) and never rises above `MAX_CAP`. */
export const MIN_CAP = 2;
export const MAX_CAP = 1000;

/** The steps-per-frame cap for a measured cost of `msPerStep` (`stepsInBudget`, kept within `MIN_CAP`..`MAX_CAP`). */
export function capFromCost(msPerStep: number, budgetMs = FRAME_BUDGET_MS): number {
  return Math.max(MIN_CAP, Math.min(MAX_CAP, stepsInBudget(msPerStep, budgetMs)));
}

/**
 * Times the steps taken in the last window and gives the cap each time it is read: the page calls
 * `add` after each frame call and `cap()` once a second, so "Max" is as fast as the frame allows on
 * the scene being run. The cap stays at its last value for a window that took no steps.
 */
export class CostWindow {
  private ms = 0;
  private steps = 0;
  private current = START_CAP;
  /** Records one frame call of `steps` steps that took `ms` milliseconds. */
  add(ms: number, steps: number): void {
    if (steps > 0) {
      this.ms += ms;
      this.steps += steps;
    }
  }
  /** Closes the window: sets the cap from its cost and starts a new one. */
  close(): number {
    if (this.steps > 0) this.current = capFromCost(this.ms / this.steps);
    this.ms = 0;
    this.steps = 0;
    return this.current;
  }
  get cap(): number {
    return this.current;
  }
}

// ---- the host policy (Plan 029, 29.2) ------------------------------------------------------

/** What a warp policy may look at: facts about the craft the page already reads each frame. */
export interface WarpRead {
  /** A part is touching the ground or the water (its lowest point is within `TOUCH_CLEARANCE`). */
  touching: boolean;
  /** Dynamic pressure, pascals (0 where the scene has no air). */
  q: number;
  /** Height of the lowest point above the ground or water, metres. */
  altitude: number;
  /** Downward speed, metres per second (negative when climbing). */
  descent: number;
}

/** A host warp policy: the highest warp rate allowed now (`Infinity` for no cap). Warp changes only how soon, never what, so it only shapes play. */
export type WarpPolicy = (read: WarpRead) => number;

/** The rate the default policy allows near the ground, in water and in thick or fast air. */
export const POLICY_CAP = 4;
/**
 * Dynamic pressure above which the default policy caps warp, pascals: 1 kPa is 40 m/s at sea level,
 * about a light plane's slowest flying speed. Above it the air loads the craft fast enough that a
 * stall or a break needs a hand, and the 29.1 table has the craft in air (plane, rocket) fitting 4 to 6
 * steps a frame, so 4x costs them at most a third of their ceiling.
 */
export const POLICY_Q = 1000;
/** A craft falling to the ground in under this many seconds is capped too: 100 steps a frame at 100x skip 1.7 s per frame. */
export const POLICY_GROUND_SECONDS = 10;

/**
 * The default policy:
 * - 4x while a part touches the ground or the water;
 * - 4x above `POLICY_Q` of dynamic pressure;
 * - 4x while falling to the ground in under `POLICY_GROUND_SECONDS`;
 * - no cap otherwise (a rocket in vacuum, a craft high and slow).
 * A consuming game replaces it by passing its own `WarpPolicy`.
 */
export const defaultWarpPolicy: WarpPolicy = (read) => {
  if (read.touching || read.q > POLICY_Q) return POLICY_CAP;
  if (read.descent > 0 && read.altitude / read.descent < POLICY_GROUND_SECONDS) return POLICY_CAP;
  return Infinity;
};

/** Why a pace is below what was asked. */
export type WarpLimit = 'none' | 'policy' | 'slow-mo';

/** The pace a frame asks of the clock, and what held it below the rate asked. */
export interface Pace {
  /** The multiple of real time the clock is asked for (before the CPU cap, which limits steps per frame). */
  rate: number;
  limit: WarpLimit;
  /** The policy's cap this frame (`Infinity` for none). */
  policyMax: number;
}

/**
 * The pace for the asked `rate`: the policy's cap if it is lower, and slow motion at touchdown wins over
 * warp (`slow` below 1 holds the pace to `slow` times at most 1x; a rate under 1x is slowed as before).
 */
export function warpPace(asked: number, slow: number, policyMax: number): Pace {
  if (slow < 1) return { rate: Math.min(asked, 1) * slow, limit: asked > 1 ? 'slow-mo' : 'none', policyMax };
  if (asked > policyMax) return { rate: policyMax, limit: 'policy', policyMax };
  return { rate: asked, limit: 'none', policyMax };
}

/** The rate a menu value stands for: a number, or `max` for as fast as the frame allows. */
export function askedRate(value: string): number {
  return value === 'max' ? Infinity : Number(value);
}

/** A rate as the status line writes it. */
export function rateText(rate: number): string {
  return rate === Infinity ? 'Max' : rate >= 10 ? `${rate.toFixed(0)}×` : `${Number(rate.toFixed(1))}×`;
}

/**
 * The status line's warp part for a run at `asked`: the real rate (`stepsPerSecond` over 60), and why it is
 * below the rate asked, if it is. `cpuBound` is true when frames hit the CPU cap in the last second;
 * `cap` is that cap. Empty at or below 1x, where there is nothing to explain.
 */
export function warpLine(asked: number, p: Pace, stepsPerSecond: number, cpuBound: boolean, cap: number): string {
  if (asked <= 1 && p.limit === 'none') return '';
  const real = stepsPerSecond / 60;
  const head = `warp ${rateText(asked)} asked, ${rateText(real)} real`;
  if (p.limit === 'slow-mo') return `${head} · limited by slow motion at touchdown`;
  if (p.limit === 'policy') return `${head} · limited by policy to ${rateText(p.policyMax)}`;
  if (cpuBound) return `${head} · limited by CPU (${cap} steps a frame)`;
  return head;
}
