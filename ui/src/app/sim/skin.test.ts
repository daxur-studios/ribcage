import { BEAM_ALIVE, BEAM_BROKEN, BEAM_YIELDED } from '@daxur-studios/ribcage';
import { expect, it } from 'vitest';
import { readDamage } from './damage';
import { makeSkin, wholeTriangles } from './skin';

const BROKEN = BEAM_ALIVE | BEAM_BROKEN;

it('opens a hole only where an edge broke', () => {
  // Two triangles share the beam 1-2. Nothing runs from 2 to 3.
  const skin = makeSkin(
    [
      [0, 1, 2],
      [1, 3, 2],
    ],
    [
      { a: 0, b: 1 },
      { a: 2, b: 1 },
      { a: 0, b: 2 },
      { a: 1, b: 3 },
    ],
  );
  const out = new Uint32Array(6);
  expect(wholeTriangles(skin, [1, 1, 1, 1], out)).toBe(6);
  expect(wholeTriangles(skin, [BROKEN, 1, 1, 1], out)).toBe(3);
  expect([...out.slice(0, 3)]).toEqual([1, 3, 2]);
  expect(wholeTriangles(skin, [1, BROKEN, 1, 1], out)).toBe(0);
});

it('counts a beam once, as broken or as bent', () => {
  const flags = Uint32Array.of(BEAM_ALIVE, BEAM_ALIVE | BEAM_YIELDED, BROKEN | BEAM_YIELDED);
  expect(readDamage({ flags, ratio: Float32Array.of(-0.5, 1.25, 9) })).toEqual({ beams: 3, broken: 1, bent: 1, peak: 1.25 });
});
