// After pnpm build:web. The optional viewer module owns its sample buffer.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { instance } = await WebAssembly.instantiate(readFileSync(new URL('../dist/web/wind.wasm',import.meta.url)));
const {sample,rows,memory} = instance.exports;
const a = new Float64Array(memory.buffer,rows(),405*11);
const radius = 6_371_000;
const at = (xyz, {tick=0, seed=0, angle=90, speed=0, gust=0, rise=0, r=0, shift=0}={}) => {
  a.set(xyz);
  assert.equal(sample(1,tick,seed,angle,speed,gust,rise,r,shift,1),1);
  const row=Array.from(a.slice(3,11));
  assert.ok(row.every(Number.isFinite));
  return row;
};
const close = (x,y,epsilon=1e-9) => assert.ok(Math.abs(x-y)<epsilon,`${x} != ${y}`);
const centre=[0,50,0], weather={speed:5,gust:.25,rise:4,tick:60,seed:10};
const calm=at(centre), thermal=at(centre,{rise:2});
assert.deepEqual(calm.slice(0,3),[0,0,0]);
close(calm[3],1.225*Math.exp(-50/8500));
close(calm[4],340);
close(thermal[1],2);
assert.ok(thermal[6]>calm[6] && calm[6]>0);
assert.ok(at([40,50,0],weather)[1]<0);
close(at([60,50,0],weather)[1],0);
close(at([0,180,0],weather)[1],0);
close(at([0,0,0],weather)[1],0);
close(at([0,100,0],{speed:4})[0],6);
close(at([0,0,0],{speed:4,angle:0})[2],-4);
assert.notEqual(at(centre,weather)[0],at(centre,{...weather,tick:0})[0]);
assert.deepEqual(at(centre,weather),at(centre,{...weather,tick:540}));

// The equator lies on both sides of a chosen longitude cut. No angles
// go into a lookup, so adjacent points see a continuous field.
const planet={...weather,r:radius};
const origin=at(centre,planet);
assert.deepEqual(at([-1024,50,0],{...planet,shift:1024}),origin);
const left=at([-.00001,50,0],planet), right=at([.00001,50,0],planet);
for (let i=0;i<3;i++) close(left[i],right[i],.00001);
const pole=at([0,-radius,-radius],planet);
close(Math.hypot(...pole.slice(0,3)),0);
const near=at([0,100-radius,-radius],planet);
close(near[1]*100-near[2]*radius,0,.00001);
close(at([0,-2*radius-50,0],planet)[1],0);
assert.equal(sample(406,0,0,0,0,0,0,0,0,0),0);
for(let i=0;i<405;i++) a.set(i===404?centre:[40,50,0],11*i);
assert.equal(sample(405,60,10,90,5,.25,4,radius,0,1),405);
assert.deepEqual([...a.slice(-8)],origin);
assert.ok(a[9]<a.at(-2));
console.log('405 probes, bounds, gust replay, planet and wing passed. Calm / rising vertical N:',calm[6],thermal[6]);
