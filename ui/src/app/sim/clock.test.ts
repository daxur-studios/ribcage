import { describe, expect, it } from 'vitest';
import { MAX_STEPS_PER_FRAME, StepClock } from './clock';

const STEP = 1 / 60;

describe('StepClock', () => {
  it('gives one step a frame on a 60 Hz screen', () => {
    const clock = new StepClock(STEP);
    expect(Array.from({ length: 10 }, () => clock.advance(STEP))).toEqual(Array(10).fill(1));
  });

  it('gives the same total on a 144 Hz screen', () => {
    const clock = new StepClock(STEP);
    let steps = 0;
    for (let i = 0; i < 144; i++) steps += clock.advance(1 / 144);
    expect(steps).toBe(60);
  });

  it('drops the time a stalled tab lost', () => {
    const clock = new StepClock(STEP);
    expect(clock.advance(30)).toBe(MAX_STEPS_PER_FRAME);
    expect(clock.advance(0)).toBe(0);
  });

  it('says how far the picture is between two steps', () => {
    const clock = new StepClock(STEP);
    clock.advance(STEP * 1.25);
    expect(clock.blend).toBeCloseTo(0.25);
  });
});
