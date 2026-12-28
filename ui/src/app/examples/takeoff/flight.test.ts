/** The whole flight, checked on the real core. It has its own file because it is the longest, and files run side by side. */
import { expect, it } from 'vitest';
import { heartbeat } from '../../../../../test/progress';
import { loadCore, runScene } from '../../../testing/run-scene';
import { HANDS_OFF } from '../../../testing/stick';
import { takeoffScene } from './takeoff-scene';

const core = await loadCore();

it('takes off, lands and stops with nothing broken', () => {
  const scene = takeoffScene({ preset: 'flight', descent: 9 }, HANDS_OFF);
  const seen: string[] = [];
  const end = runScene(core, scene, 74, scene.drive, (step) => {
    heartbeat(step / 60);
    if (seen.at(-1) !== scene.status()) seen.push(scene.status());
  });
  expect(seen).toEqual(['Taking off', 'Climbing', 'Coming in to land', 'Levelling out', 'Braking', 'Stopped']);
  expect(end).toMatchObject({ rejected: 0, broken: 0, bent: 0 });
}, 180_000);
