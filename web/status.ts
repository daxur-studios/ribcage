/**
 * Purpose: plan 011, phase 11.4. What the editor, terrain and craft pages share for their status:
 * the "details" toggle that holds the engine numbers (remembered per page), and the quiet note for
 * a pool that did not start.
 * Value: the first screen says what is happening in plain words; substeps, ms per step, hash, GPU
 * backend and pool state stay one click away, and a person who opened them once keeps them open.
 * Notes: the details element and the plain line are in each page's HTML (`#details`, `#plain`); the
 * engine line stays in `#status` inside the details, with the same text as before.
 */

const KEY = 'ribcage.details.';

/** Opens `#details` if this page's toggle was left open, and remembers each change. Storage may be missing or blocked: the page works without it. */
export function rememberDetails(page: string): void {
  const el = document.getElementById('details');
  if (!(el instanceof HTMLDetailsElement)) return;
  try {
    if (localStorage.getItem(KEY + page) === 'open') el.open = true;
  } catch {
    // no storage: closed by default
  }
  el.addEventListener('toggle', () => {
    try {
      localStorage.setItem(KEY + page, el.open ? 'open' : 'closed');
    } catch {
      // no storage: not remembered
    }
  });
}

/**
 * The quiet note for the plain line. `where` is `PageSim.where`: it carries a reason after ` · ` when
 * the simulation is not running the way the page asked for (a pool that did not start, a worker that
 * fell back to the page's thread). Empty when everything started as asked, so a pool that was
 * chosen to be off (`?main=1`, `?pool=0`) says nothing.
 */
export function poolNote(where: string): string {
  return where.includes(' · ') ? 'running on one thread' : '';
}

/** Escapes text for the plain line (messages can carry anything). */
export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
