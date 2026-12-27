/** The claims the example pages make, checked on the real core. */
import { expect, it } from 'vitest';
import { loadCore, runScene } from '../../testing/run-scene';
import { blastDrive, blastScene } from './blast/blast-scene';
import { bridgeScene, loadDrive } from './bridge/bridge-scene';
import { dropScene, type DropOptions } from './drop/drop-scene';

const SLOW = 30_000;
const core = await loadCore();

const drop = (options: Partial<DropOptions>) => runScene(core, dropScene({ material: 'aluminium', pose: 'side', ground: 'ridge', height: 20, ...options }), 3);

const bridge = (tonnes: number, beamArea = 10) => {
  const scene = bridgeScene({ beamArea });
  return runScene(core, scene, 3, loadDrive(scene.loaded, () => tonnes));
};

const blast = (kg: number, distance: number) => {
  const scene = blastScene();
  return runScene(core, scene, 2, blastDrive(scene, () => ({ kg, distance })));
};

it.each(['aluminium', 'steel', 'carbon'] as const)('a low drop leaves a %s tank whole and a high one tears it', (material) => {
  expect(drop({ material, height: 1 })).toMatchObject({ rejected: 0, broken: 0, bent: 0 });
  expect(drop({ material, height: 40 }).broken).toBeGreaterThan(5);
}, SLOW);

it('the bridge carries a small load and falls under a large one', () => {
  expect(bridge(0)).toMatchObject({ rejected: 0, broken: 0, bent: 0 });
  expect(bridge(20)).toMatchObject({ rejected: 0, broken: 0 });
  const fallen = bridge(150);
  expect(fallen.broken).toBeGreaterThan(10);
  expect(fallen.bottom).toBeLessThan(-5);
}, SLOW);

it('thicker beams carry what thinner ones cannot', () => {
  expect(bridge(60, 4).broken).toBeGreaterThan(0);
  expect(bridge(60, 24).broken).toBe(0);
}, SLOW);

it('a charge does more damage up close, and none when small and far', () => {
  expect(blast(5, 10)).toMatchObject({ rejected: 0, broken: 0 });
  expect(blast(200, 1).broken).toBeGreaterThan(blast(200, 8).broken);
}, SLOW);

it('gives the same result every time', () => {
  expect(drop({}).hash).toBe(drop({}).hash);
}, SLOW);
