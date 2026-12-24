// Measure the actual contact spheres against a 15° plane, independently of the
// gait clock. A footstep event alone says nothing about whether a foot landed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_CHARACTER_FELL } from '../src/core.ts';
import { addCat } from '../src/parts/cat.ts';
import { addHuman } from '../src/parts/human.ts';
import { addRobot } from '../src/parts/robot.ts';
import { compileTerrain, flatTerrain } from '../src/terrain.ts';
import { World } from '../src/world.ts';

const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const grade = 0.2679491924311227;
for (const [kind, add, pads, radius] of [
  ['human', addHuman, 4, 0.04],
  ['robot', addRobot, 4, 0.04],
  ['cat', addCat, 2, 0.025],
] as const) {
  for (const [direction, dx, dz] of [['uphill', 0, grade], ['downhill', 0, -grade], ['across', grade, 0]] as const) {
    test(`${kind} plants its feet walking ${direction} and stops on the slope`, () => {
      const w = new World(core);
      try {
        const t = flatTerrain(41, 51, -20, -10, 1);
        for (let j = 0; j < t.nz; j++) {
          for (let i = 0; i < t.nx; i++) t.heights[j * t.nx + i] = dx * (t.x0 + i) + dz * (t.z0 + j);
        }
        const b = new CommandBatch();
        compileTerrain(b, t);
        const c = add(b, { node: 0, segment: 0, joint: 0, character: 0 }, { x: 0, y: 0.1, z: 0 });
        assert.equal(w.apply(b).rejected, 0);
        const gap = (p: Float64Array, id: number) =>
          (p[id * 3 + 1]! - dz * p[id * 3 + 2]! - dx * p[id * 3]!) / Math.hypot(1, dx, dz) - radius;
        const centre = (axis: number) => {
          const p = w.positions();
          return c.torso.reduce((sum, id) => sum + p[3 * id + axis]! / c.torso.length, 0);
        };
        const move = (speed: number) => {
          const batch = new CommandBatch();
          batch.setCharacterMove(c.character, 0, 0, 1, speed);
          assert.equal(w.apply(batch).rejected, 0);
        };
        const advance = () => {
          w.step();
          assert.ok(!w.events().some((e) => e.kind === EVENT_CHARACTER_FELL), 'fell');
        };
        for (let i = 0; i < 120; i++) advance();
        move(1.2);
        for (let i = 0; i < 120; i++) advance();
        const x = centre(0), z = centre(2);
        let airborne = 0;
        const plants = Array(c.feet.length / pads).fill(0) as number[];
        for (let i = 0; i < 360; i++) {
          advance();
          const p = w.positions();
          const gaps = c.feet.map((id) => gap(p, id));
          if (Math.min(...gaps) > 0.01) airborne++;
          for (let k = 0; k < plants.length; k++) {
            const sole = gaps.slice(k * pads, (k + 1) * pads);
            if (Math.min(...sole) < 0.005) plants[k] = plants[k]! + 1;
          }
        }
        assert.ok(centre(2) - z > 2.4, 'stalled');
        // The robot drifts up to 0.36 m on a cross slope (ER 014, 2026-12-24).
        assert.ok(Math.abs(centre(0) - x) < 0.4, 'drifted sideways');
        assert.ok(airborne < 36, `all feet clear for ${airborne} of 360 steps`);
        assert.ok(plants.every((n) => n > 20), `contacts by leg: ${plants}`);
        move(0);
        for (let i = 0; i < 120; i++) advance();
        const gaps = c.feet.map((id) => gap(w.positions(), id));
        for (let k = 0; k < gaps.length; k += pads) {
          const sole = gaps.slice(k, k + pads);
          assert.ok(Math.abs(Math.min(...sole)) < 0.005, 'unplanted foot at rest');
          // The ankle hinges pitch. They cannot roll sideways across a slope.
          if (!dx || kind === 'cat') assert.ok(sole.every((v) => Math.abs(v) < 0.005), 'tilted sole at rest');
        }
      } finally {
        w.free();
      }
    });
  }
}
