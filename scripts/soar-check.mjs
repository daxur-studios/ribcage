// After the web build. Compare what the moving sections actually felt
// with independent calls to Wind lab at the pose before each solver step.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const file=process.argv[2] ?? new URL('../dist/web/wind.wasm',import.meta.url);
const {fly,rows,sample,memory}=(await WebAssembly.instantiate(readFileSync(file))).instance.exports;
const run=(rise,offset,pilot=true)=>{
  const ptr=fly(rise,offset,pilot);
  assert.ok(ptr);
  const trace=new Float64Array(memory.buffer,ptr,44*480).slice();
  assert.ok(trace.every(Number.isFinite));
  return Array.from({length:480},(_,i)=>trace.subarray(44*i,44*i+44));
};
const calm=run(0,6), thermal=run(7,6), centred=run(7,0), free=run(7,6,false);
assert.deepEqual(thermal,run(7,6));
assert.deepEqual(calm[0],thermal[0]);
const data=new Float64Array(memory.buffer,rows(),16*11);
let largest=0;
for(const f of thermal){
  const [x,y,z,a,b,c,w]=f;
  for(let i=0;i<16;i++){
    const s=i-7.5;
    data.set([x+s*(1-2*b*b-2*c*c),y+s*2*(a*b+w*c),z+s*2*(a*c-w*b)],11*i);
  }
  assert.equal(sample(16,0,0,0,0,0,7,0,0,0),16);
  for(let i=0;i<16;i++) largest=Math.max(largest,Math.abs(data[11*i+4]-f[12+i]));
}
assert.ok(largest<1e-8,'probe difference '+largest);
const peak=(flight,measure)=>Math.max(...flight.map(measure));
const bank=f=>Math.abs(2*(f[3]*f[4]+f[6]*f[5]));
assert.ok(peak(centred,bank)<1e-8);
assert.ok(peak(free,bank)>peak(thermal,bank));
assert.ok(free.every(f=>f[11]===0));
assert.ok(peak(thermal,f=>Math.abs(f[12]-f[27]))>1);
// The roll controller counteracts the load on the outer strips. Check
// which tip enters lift first and whether reversing the offset swaps the
// forces across the entire span, including those controlled tips.
const mirrored=run(7,-6);
const first=thermal.findIndex(f=>f[12]>.1);
assert.ok(first>0 && first<thermal.findIndex(f=>f[27]>.1));
assert.ok(thermal[first][28]>thermal[first][43]);
const total=(f,start)=>f.subarray(start,start+8).reduce((s,v)=>s+v,0);
assert.ok(peak(thermal,f=>Math.abs(total(f,28)-total(f,36)))>10);
for(const [tick,f] of thermal.entries()) for(let i=0;i<16;i++)
  assert.ok(Math.abs(f[28+i]-mirrored[tick][43-i])<1e-6,'mirrored load '+tick+' / '+i);
assert.ok(calm.every(f=>f[8]<0));
assert.ok(thermal.at(-1)[2]>60 && thermal[0][2]<-60);
const best=thermal.reduce((a,b)=>a[1]>b[1]?a:b);
assert.ok(best[1]>thermal[0][1] && best[8]>-1);
assert.ok(thermal.at(-1)[1]>calm.at(-1)[1]+2);
for(const [name,f] of Object.entries({calm,thermal,centred,free})){
  const end=f.at(-1);
  console.log(name,'last z, altitude, airspeed, peak altitude, peak climb, max bank (deg)',
    [end[2],end[1],end[10],peak(f,x=>x[1]),peak(f,x=>x[8]),Math.asin(peak(f,bank))*180/Math.PI].map(v=>v.toFixed(2)).join(' '));
}
console.log('Largest probe error (m/s)',largest,'peak tip difference (m/s)',peak(thermal,f=>Math.abs(f[12]-f[27])));
