/**
 * Purpose: plan 010, phase 10.4. The headless render check: the drawn triangles (shader f32 corners) are
 * rasterised side-on and from an oblique view to a 640 x 320 mask and compared with the truth (rest triangles moved
 * by their piece's rigid fit). The long-face detector must pass on the page's rig and fail on the layer-off control
 * (the uncut binding) and on a hand-built plate bound across the cut.
 * Value: the stretched faces of the bug show up as pixels, and the PNGs in `artifacts/separation/raster/` are
 * something the owner can look at. Needs no GPU and no browser.
 */

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { frameOf } from './separation/invariants.ts';
import { frameFromTrace, goodCut, nearestStraddlers, withUncut } from './separation/fixtures.ts';
import { HEIGHT, OBLIQUE, SIDE, WIDTH, XOR_LIMIT, detectorFailures, encodePng, render, renderPng, type View } from './separation/raster.ts';
import { runScenario, s1, s2, s3, s4, s5, s6, s7, uncutMesh, type Scenario, type ScenarioRun } from './separation/scenarios.ts';

const VIEWS: readonly View[] = [SIDE, OBLIQUE];
const OUT = new URL('../artifacts/separation/raster/', import.meta.url);

/** Steps after the cut step where the pieces are clearly apart (the cut step itself is not yet rebound). */
const STEPS: Record<string, readonly number[]> = { S1: [120, 180, 300], S2: [120, 180, 300], S3: [120, 180, 300], S4: [120, 180, 300], S6: [180, 300], S7: [120, 180, 300] };

const cache = new Map<string, Promise<{ on: ScenarioRun; off: ScenarioRun }>>();
function runs(sc: Scenario): Promise<{ on: ScenarioRun; off: ScenarioRun }> {
  let r = cache.get(sc.id);
  if (!r) cache.set(sc.id, (r = (async () => ({ on: await runScenario(sc, { steps: 300 }), off: await runScenario(sc, { layer: 'off', steps: 300 }) }))()));
  return r;
}

const save = (name: string, png: Buffer): void => {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(new URL(name, OUT), png);
};

for (const make of [s1, s2, s3, s4, s6, s7]) {
  const id = make().id;
  test(`${id}: the long-face detector passes on the page's rig and fails on the layer-off control, side-on and oblique`, async () => {
    const sc = make();
    const { on, off } = await runs(sc);
    for (const step of STEPS[sc.id]!) {
      for (const view of VIEWS) {
        const label = `${sc.id} step ${step} ${view.name}`;
        const good = render(sc, frameOf(on.checkpoints.get(step)!), view);
        assert.equal(good.detection.gapColumns.length, sc.cutPlanes.length, `${label}: the pieces are apart on screen`);
        assert.deepEqual(detectorFailures(good.detection), [], `${label}: layer on`);
        // The control: the same data on the uncut binding must fail all three checks, over the same window.
        const bad = render(sc, frameFromTrace(sc, off.trace, step, uncutMesh(sc)), view, { window: good.window });
        assert.ok(bad.detection.gapPixels > 0, `${label}: layer off draws pixels in the gap (${bad.detection.gapPixels})`);
        assert.ok(bad.detection.xor > XOR_LIMIT, `${label}: layer off XOR ${bad.detection.xor}`);
        assert.ok(bad.detection.bridging > 0, `${label}: layer off bridges the pieces`);
        if (sc.id === 'S1' || sc.id === 'S3') {
          save(`${sc.id}-${step}-${view.name}-on.png`, renderPng(good));
          save(`${sc.id}-${step}-${view.name}-off.png`, renderPng(bad));
        }
      }
    }
  });
}

test('S5 (bent, never cut) draws the same mask with and without the layer and nothing bridges', async () => {
  const sc = s5();
  const { on, off } = await runs(sc);
  for (const step of [120, 300]) {
    for (const view of VIEWS) {
      const a = render(sc, frameOf(on.checkpoints.get(step)!), view);
      const b = render(sc, frameFromTrace(sc, off.trace, step, uncutMesh(sc)), view, { window: a.window });
      assert.deepEqual(a.detection.gapColumns, [], 'one piece, no gap');
      assert.equal(a.detection.bridging, 0);
      assert.ok(Buffer.from(a.drawn).equals(Buffer.from(b.drawn)), `S5 ${step} ${view.name}: the layer changes no pixel of a bar that is not cut`);
      // The truth is the rigid fit of a bent bar, so a thin rim of pixels differs; the bend is below half a percent of the image.
      assert.ok(a.detection.xor < 0.005, `S5 ${step} ${view.name}: bend XOR ${a.detection.xor}`);
      save(`S5-${step}-${view.name}-on.png`, renderPng(a));
    }
  }
});

/** The straddling triangles that face the side camera: wide in x and in y (not the thin strips along the rim). */
function flatFaces(good: ReturnType<typeof goodCut>): ReturnType<typeof goodCut> {
  const rp = good.mesh.restPositions;
  const span = (t: number, k: number): number => {
    const v = [0, 1, 2].map((j) => rp[(t * 3 + j) * 3 + k]!);
    return Math.max(...v) - Math.min(...v);
  };
  return { ...good, straddling: good.straddling.filter((t) => span(t, 0) > 0.4 && span(t, 1) > 0.4) };
}

test('fixtures: a hand-built good cut passes the detector and one plate bound across the cut fails it', async () => {
  const sc = s1();
  const { off } = await runs(sc);
  const good = goodCut(sc, 120);
  const frame = (mesh: Parameters<typeof frameFromTrace>[3]): ReturnType<typeof frameFromTrace> => frameFromTrace(sc, off.trace, 120, mesh);
  for (const view of VIEWS) {
    const g = render(sc, frame(good.mesh), view);
    assert.deepEqual(detectorFailures(g.detection), [], `good cut, ${view.name}`);
    // One plate (four triangles) drawn across the gap, as the uncut panels bind it.
    const plate = nearestStraddlers(flatFaces(good), [6, 5.5, 0], 4);
    const b = render(sc, frame(withUncut(sc, good, plate)), view, { window: g.window });
    assert.ok(b.detection.gapPixels > 0, `plate, ${view.name}: drawn pixels in the gap (${b.detection.gapPixels})`);
    assert.ok(detectorFailures(b.detection).length > 0, `plate, ${view.name}: the detector fails`);
  }
});

test('the PNG writer makes a valid 640 x 320 image', () => {
  const rgb = new Uint8Array(WIDTH * HEIGHT * 3).fill(7);
  const png = encodePng(WIDTH, HEIGHT, rgb);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), WIDTH);
  assert.equal(png.readUInt32BE(20), HEIGHT);
  const idatLen = png.readUInt32BE(33);
  assert.equal(png.toString('ascii', 37, 41), 'IDAT');
  const raw = inflateSync(png.subarray(41, 41 + idatLen));
  assert.equal(raw.length, (WIDTH * 3 + 1) * HEIGHT);
  assert.equal(raw[1], 7);
  assert.equal(png.toString('ascii', png.length - 8, png.length - 4), 'IEND');
});
