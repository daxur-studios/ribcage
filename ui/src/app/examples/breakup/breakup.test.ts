/** What each way of breaking the plane promises, checked on the real core. */
import { expect, it } from 'vitest';
import { heartbeat } from '../../../../../test/progress';
import { loadCore, runScene } from '../../../testing/run-scene';
import { breakupScene, type BreakupOptions } from './breakup-scene';

const core = await loadCore();

/** Flies for a second, starts it, and lists what the page said on the way. */
function fly(options: Partial<BreakupOptions> & Pick<BreakupOptions, 'preset'>, seconds: number) {
  const scene = breakupScene({ speed: 180, angle: 40, ...options });
  const said: string[] = [];
  const end = runScene(core, scene, seconds, scene.drive, (step) => {
    heartbeat(step / 60);
    if (step === 60) scene.start();
    const now = scene.status().replace(/ [-\d.]+ g$/, '');
    if (said.at(-1) !== now) said.push(now);
  });
  expect(end.rejected).toBe(0);
  return { ...end, said };
}

it('pulled hard at speed the wings snap, and slower the wings stall and hold', () => {
  const fast = fly({ preset: 'pull', speed: 180 }, 5);
  expect(fast.said).toEqual(['Flying level', 'Pulling', 'Breaking up']);
  expect(fast.broken).toBeGreaterThan(0);
  const slow = fly({ preset: 'pull', speed: 100 }, 7);
  expect(slow.said).toEqual(['Flying level', 'Pulling', 'Stalled']);
  expect(slow.broken).toBe(0);
}, 120_000);

it.each(['wing', 'tail'] as const)('without its %s the plane falls and breaks on the ground', (preset) => {
  const cut = fly({ preset }, 3).broken;
  const end = fly({ preset }, 14);
  expect(end.said.at(-1)).toBe('Down');
  expect(end.broken).toBeGreaterThan(cut);
}, 120_000);

it('a steeper dive breaks more', () => {
  const shallow = fly({ preset: 'dive', angle: 10 }, 6);
  const steep = fly({ preset: 'dive', angle: 60 }, 6);
  expect(shallow.said).toEqual(['Diving', 'Down']);
  expect(steep.broken).toBeGreaterThan(shallow.broken);
}, 120_000);
