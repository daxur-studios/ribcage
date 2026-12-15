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
