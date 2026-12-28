/** What the landings and the hand flying promise, checked on the real core. */
import { expect, it } from 'vitest';
import { heartbeat } from '../../../../../test/progress';
import { loadCore, runScene } from '../../../testing/run-scene';
import { HANDS_OFF } from '../../../testing/stick';
import { takeoffScene, type Preset } from './takeoff-scene';

const SLOW = 120_000;
const core = await loadCore();

const land = (preset: Preset, descent: number, seconds: number) => {
  const scene = takeoffScene({ preset, descent }, HANDS_OFF);
  const end = runScene(core, scene, seconds, scene.drive, (step) => heartbeat(step / 60));
  return { ...end, status: scene.status() };
};

it('a gentle way down leaves the plane whole and a steep one breaks a wheel leg', () => {
  expect(land('hard', 4, 13)).toMatchObject({ rejected: 0, broken: 0, status: 'Braking' });
  const steep = land('hard', 9, 13);
  expect(steep).toMatchObject({ rejected: 0, status: 'Braking' });
  expect(steep.broken).toBeGreaterThan(0);
}, SLOW);

it('with its wheels up the plane slides to a stop on its belly', () => {
  expect(land('belly', 3, 21)).toMatchObject({ rejected: 0, broken: 0, status: 'Stopped' });
}, SLOW);

it('flown by hand it lifts off, and a held turn does not tip it over', () => {
  let t = 0;
  let turned = 0;
  const scene = takeoffScene({ preset: 'fly', descent: 9 }, { ...HANDS_OFF, throttle: () => 1, turn: () => (t > 20 && t < 34 ? 1 : 0) });
  const { nose, tail } = scene.camera.chase!;
  const end = runScene(core, scene, 40, scene.drive, (step, world) => {
    t = step / 60;
    heartbeat(t);
    if (step % 60 !== 0) return;
    const p = world.positions();
    turned = Math.atan2(p[3 * nose]! - p[3 * tail]!, p[3 * nose + 2]! - p[3 * tail + 2]!);
  });
  expect(end).toMatchObject({ rejected: 0, broken: 0 });
  expect(end.bottom).toBeGreaterThan(40);
  // About 30 degrees to the right, and no further.
  expect(turned).toBeGreaterThan(0.25);
  expect(turned).toBeLessThan(1.2);
}, SLOW);
