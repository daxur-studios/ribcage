import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Core } from '../src/core.ts';
import { decks, descent, radiusM, storms } from '../src/giant-descent.ts';
import { approach, cameraAt, duration, focal, release } from '../web/giant-camera.ts';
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

test('hold the horizon above nearby ice on the way from orbit to release', async () => {
  const core = await Core.load(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url)));
  const path = descent(core);
  for (const aspect of [16/9,390/844]) {
    let overlaps = 0;
    let last = cameraAt(path,0,aspect);
    for (let frame=1; frame<=release*60; frame++) {
      const t=frame/60;
      const now=cameraAt(path,t,aspect);
      const {point,view}=now;
      assert.ok(view.date>last.view.date && view.lens>=last.view.lens);
      assert.ok(now.span<=last.span && now.span>.97*last.span);
      if (t>=approach+3.4) {
        assert.equal(view.lens,1);
        const r=radiusM/1000+decks[0];
        const h=point.km[1]-decks[0];
        const limb=focal*Math.tan(Math.asin(r/(r+h))-view.tilt);
        assert.ok(limb>.16 && limb<.25);
        // The lower frame sees through the nearby marching range
        // while a higher ray still samples the distant shell.
        const distance=(y:number)=>{
          const along=(r+h)*Math.cos(view.tilt+Math.atan(y/focal));
          return along-Math.sqrt(along*along-h*(2*r+h));
        };
        if(distance(-.35)<500 && distance(.16)>1900) overlaps++;
      }
      last=now;
    }
    assert.ok(overlaps>40);
    assert.equal(last.view.track,0);
    assert.equal(last.view.probe,1);
    assert.deepEqual(last.point,path[0]);
    assert.deepEqual(cameraAt(path,duration,aspect).point,path.at(-1));
    assert.deepEqual(cameraAt(path,approach,aspect).point.cloudKm[0],
      path[1].cloudKm[0].map(v=>v*(-96)/path[1].seconds));
  }
});
