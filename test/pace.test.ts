// Automatic slow motion (`src/pace.ts`, Plan 038, phase 38.7): a run of dear steps, told to the pace
// as a 60 Hz page would tell it, is drawn slower and evenly; without it the picture freezes and jumps.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Pace } from '../src/pace.ts';

const STEP = 1 / 60;

/** How far the picture moves in each 60 Hz frame, in steps, while the steps cost `ms(k)`. */
function play(pace: Pace, frames: number, ms: (step: number) => number): number[] {
  const moved: number[] = [];
  let step = 0, due: { at: number; took: number } | null = null;
  const begin = (n: number, at: number): void => {
    if (n <= 0) return;
    let took = 0;
    for (let k = 0; k < n; k++) took += ms(step++) / 1000;
    due = { at: at + took, took };
  };
  for (let f = 1; f <= frames; f++) {
    const to = f * STEP, before = pace.shown;
    while (due !== null && (due as { at: number }).at <= to) {
      const { at, took }: { at: number; took: number } = due;
      due = null;
      begin(pace.done(took), at);
    }
    begin(pace.tick(STEP), to);
    moved.push(pace.shown - before);
  }
  return moved;
}
const most = (v: number[]): number => Math.max(...v);
const total = (v: number[]): number => v.reduce((a, b) => a + b, 0);
/** The largest change of speed from one frame to the next, and the frames that stood still. */
const jerk = (v: number[]): number => most(v.slice(1).map((x, i) => Math.abs(x - v[i]!)));
const frozen = (v: number[]): number => v.filter((x) => x < 0.05).length;

/** One second at 3 ms a step, 40 steps at 35 ms, then 3 ms again. */
const blast = (k: number): number => (k >= 60 && k < 100 ? 35 : 3);

test('cheap steps play at full speed', () => {
  for (const slowMo of [true, false]) {
    const pace = new Pace(slowMo);
    const moved = play(pace, 300, () => 5).slice(30);
    assert.ok(pace.speed > 0.97 && pace.speed < 1.03, `slow motion ${slowMo} reads ${pace.speed}`);
    assert.ok(moved.every((x) => Math.abs(x - 1) < 1e-6), `slow motion ${slowMo}: ${Math.min(...moved)} to ${most(moved)}`);
  }
});

test('dear steps play slower and evenly, and the speed comes back', () => {
  const pace = new Pace(true);
  const moved = play(pace, 360, blast).slice(30);
  const plain = play(new Pace(false), 360, blast).slice(30);
  console.log(`slow motion: jerk ${jerk(moved).toFixed(2)}, frozen ${frozen(moved)}, slowest ${Math.min(...moved).toFixed(2)}; without: jerk ${jerk(plain).toFixed(2)}, frozen ${frozen(plain)}`);
  assert.equal(frozen(moved), 0, 'the picture never stands still');
  assert.ok(jerk(moved) < 0.35, `a frame-to-frame change of ${jerk(moved)} steps`);
  assert.ok(frozen(plain) > 20, `without it only ${frozen(plain)} frames stood still`);
  assert.ok(Math.min(...moved) > 0.3 && Math.min(...moved) < 0.55, `slowest ${Math.min(...moved)}`);
  assert.ok(moved.slice(-60).every((x) => x === 1 || Math.abs(x - 1) < 1e-6), 'full speed again');
  assert.ok(pace.speed > 0.99);
});

test('a page that draws slowly does not slow the world', () => {
  for (const fps of [15, 20, 30]) {
    const pace = new Pace(true);
    // Finished steps are only heard of between frames, so a chain of calls gets one answer a frame.
    let asked = 0;
    for (let f = 0; f < 6 * fps; f++) {
      if (asked > 0) asked = pace.done(asked * 0.004);
      asked = pace.tick(1 / fps) || asked;
    }
    assert.ok(pace.speed > 0.97, `${fps} frames a second: ${pace.speed}`);
  }
});

test('one late step is hidden by the steps kept ahead', () => {
  const moved = play(new Pace(true), 200, (k) => (k === 60 ? 40 : 3)).slice(30);
  assert.equal(frozen(moved), 0);
  assert.ok(Math.min(...moved) > 0.4, `slowest ${Math.min(...moved)}`);
});

test('no step is skipped or run twice, however late', () => {
  const pace = new Pace(true, 100);
  let ran = 0;
  const moved = play(pace, 200, () => (ran++, 90));
  assert.equal(pace.ready >= pace.shown, true);
  assert.ok(ran >= pace.ready - 100 && ran <= pace.ready - 100 + 2, `${ran} run, ${pace.ready - 100} finished`);
  assert.ok(Math.abs(total(moved) - (pace.shown - 100)) < 1e-6);
});
