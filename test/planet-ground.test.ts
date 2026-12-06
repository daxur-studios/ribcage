/**
 * Plan 020, phase 20.4: the TypeScript twin of the planet's ground with height (`src/terrain.ts`)
 * against the core's lookup (`rc_ground_sample`), on 10,000 random points of a hilly 250 m planet,
 * some of them on face edges and corners and some on the fine patch. The plan asks for agreement
 * within 1e-9; the twin repeats the core's operations in order, so the bits match too.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core } from '../src/core.ts';
import {
  compilePlanetGround,
  faceW,
  placePlanetPatch,
  planetHeightAlong,
  planetHills,
  planetSurfaceAt,
  PLANET_FLAT_RADIUS,
  type Vec3,
} from '../src/terrain.ts';
import { World } from '../src/world.ts';

const WASM = new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
const R = 250;
const CENTRE: Vec3 = [0, -R, 0];

test('the twin matches the core on 10,000 points of a hilly planet, patch included', async () => {
  const core = await Core.load(WASM);
  const w = new World(core);
  const g = planetHills(129, R);
  const b = new CommandBatch();
  b.setPlanet({ centre: CENTRE, radius: R, g0: 9.81 });
  compilePlanetGround(b, g);
  // The patch overhangs face +y's edge at u = 1 onto face +x.
  const du = 1 / 1024;
  const U0 = 1 - 64 * du;
  const V0 = -0.25;
  b.setPlanetPatch(2, U0, V0, du);
  assert.equal(w.apply(b).rejected, 0);
  placePlanetPatch(g, 2, U0, V0, du);

  // Hills are there, and the landing zones are flat.
  let top = 0;
  for (const h of g.heights) top = Math.max(top, Math.abs(h));
  assert.ok(top > 1, `hills up to ${top} m`);
  for (const [f, u, v] of [[2, 0, 0], [3, 0.05, -0.05], [0, -0.04, 0.04]] as const) {
    const dir = faceW(f, u, v);
    assert.equal(planetHeightAlong(g, dir), 0, `face ${f} centre is flat`);
  }
  assert.ok(PLANET_FLAT_RADIUS / R > 0.08);
  // The Rust tests stand on a copy of this generator (core/tests/support/planet_hills.rs).
  let sum = 0;
  g.heights.forEach((h, k) => {
    sum += h * (1 + (k % 7));
  });
  assert.equal(sum, 1.42043844178877462e4, 'the hills checksum the Rust copy asserts');

  let seed = 7;
  const next = (): number => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  let worst = 0;
  let exact = 0;
  const N = 10000;
  for (let k = 0; k < N; k++) {
    let d: Vec3;
    const kind = k % 4;
    if (kind === 0) {
      // Near the patch.
      d = faceW(2, U0 - 4 * du + 136 * du * next(), V0 - 4 * du + 136 * du * next());
    } else if (kind === 1) {
      // On a face edge or a corner.
      const f = Math.floor(next() * 6);
      const e = next() < 0.5 ? 1 : -1;
      d = next() < 0.2 ? faceW(f, e, next() < 0.5 ? 1 : -1) : faceW(f, e, 2 * next() - 1);
    } else {
      d = [2 * next() - 1, 2 * next() - 1, 2 * next() - 1];
    }
    const l = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
    const r = R + 20 * (next() - 0.5);
    const p: Vec3 = [CENTRE[0] + (d[0] / l) * r, CENTRE[1] + (d[1] / l) * r, CENTRE[2] + (d[2] / l) * r];
    const twin = planetSurfaceAt(g, CENTRE, R, p);
    const height = planetHeightAlong(g, [p[0] - CENTRE[0], p[1] - CENTRE[1], p[2] - CENTRE[2]]);
    const got = core.groundSample(w.host, p[0], p[1], p[2]);
    const diffs = [
      twin.normal[0] - got.normal[0],
      twin.normal[1] - got.normal[1],
      twin.normal[2] - got.normal[2],
      twin.offset - got.offset,
      height - got.height,
    ].map(Math.abs);
    assert.equal(twin.material, got.material);
    const m = Math.max(...diffs);
    if (m === 0) exact++;
    worst = Math.max(worst, m);
  }
  assert.ok(worst <= 1e-9, `worst difference ${worst}`);
  assert.equal(exact, N, `${N - exact} points differ in the last bits (worst ${worst})`);
});
