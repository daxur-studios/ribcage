import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { decks, descent, radiusM, storms } from '../src/giant-descent.ts';
import { approach, cameraAt, duration, release } from '../web/giant-camera.ts';
import { giantWind } from '../src/giant-wind.ts';

test('the probe sinks past one bar and all three decks advect with their own sampled wind', async () => {
  const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
  const path = descent(core);
  assert.deepEqual(descent(core), path);
  const start = path[0], end = path.at(-1)!;
  assert.ok(start.km[1] > decks[0] && end.km[1] < decks[2]);
  assert.ok(start.bar < 1 && end.bar > 3);
  assert.ok(Math.hypot(end.km[0], end.km[2]) > 5);
  for (let i = 1; i < path.length; i++) {
    assert.ok(path[i].bar > path[i - 1].bar);
    assert.ok(path[i].km[1] < path[i - 1].km[1]);
  }
  const field = giantWind(0, storms);
  decks.forEach((h, i) => {
    const v = field({ x: 0, y: 0, z: 1 }, Math.max(0, h * 1000), h * 1000);
    assert.deepEqual(path[1].cloudKm[i], [v.x / 6000, -v.y / 6000]);
  });
  assert.ok(Math.abs(end.cloudKm[0][1] - end.cloudKm[2][1]) > 2);
});

test('orbit and volume agree on a drifting ice landmark through the approach and release', async () => {
  const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
  const path = descent(core);
  for (const aspect of [16/9,390/844]) {
    let overlaps = 0;
    let last = cameraAt(path,0,aspect);
    for (let frame=1; frame<=release*60; frame++) {
      const t=frame/60;
      const now=cameraAt(path,t,aspect);
      const {point,view}=now;
      assert.ok(view.date>last.view.date && view.volume>=last.view.volume);
      assert.ok(now.span<=last.span && now.span>.97*last.span);
      if (view.volume>0 && view.volume<1) {
        overlaps++;
        assert.equal(view.yaw,0);
        assert.equal(view.pitch,0);
        // East/south of entry. Project from the sphere and from the
        // tangent camera, in screen heights from centre, north up.
        const [x,z]=point.cloudKm[0];
        const d=point.km[1]-decks[0];
        for (const offset of [x+4,-z+2]) {
          assert.ok(Math.abs(offset*view.zoom/(radiusM/1000)-offset*.76/d)<1e-10);
        }
      }
      last=now;
    }
    assert.ok(overlaps>40);
    assert.equal(last.view.volume,1);
    assert.equal(last.view.probe,1);
    assert.deepEqual(last.point,path[0]);
    assert.deepEqual(cameraAt(path,duration,aspect).point,path.at(-1));
    assert.deepEqual(cameraAt(path,approach,aspect).point.cloudKm[0],
      path[1].cloudKm[0].map(v=>v*(-96)/path[1].seconds));
  }
});
