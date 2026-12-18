// After the web build. Compare what the moving sections actually felt
// with independent calls to Wind lab at the pose before each solver step.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const file=process.argv[2] ?? new URL('../dist/web/wind.wasm',import.meta.url);
const {fly,circle,frames,ridge,ridge_frames,ridge_height,rows,sample,memory}=(await WebAssembly.instantiate(readFileSync(file))).instance.exports;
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
function checkProbes(flight,circling,wind){
  const data=new Float64Array(memory.buffer,rows(),16*11);
  let largest=0;
  for(const f of flight){
    const [x,y,z,a,b,c,w]=f;
    for(let i=0;i<16;i++){
      const s=i-7.5;
      data.set([x+s*(1-2*b*b-2*c*c),y+s*2*(a*b+w*c),z+s*2*(a*c-w*b)],11*i);
    }
    assert.equal(sample(16,0,0,0,wind??0,0,7,0,0,0,circling,wind!==undefined),16);
    for(let i=0;i<16;i++) largest=Math.max(largest,Math.abs(data[11*i+4]-f[12+i]));
  }
  assert.ok(largest<1e-8,'probe difference '+largest);
  return largest;
}
const largest=checkProbes(thermal,false);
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

// Check actual angular travel around the column, independently of the
// viewer's turn counter. Compare heights and kinetic energy at like headings.
function turn(rise){
  const ptr=circle(rise), length=frames(true);
  assert.ok(ptr);
  const trace=new Float64Array(memory.buffer,ptr,44*length).slice();
  assert.ok(trace.every(Number.isFinite));
  return Array.from({length},(_,i)=>trace.subarray(44*i,44*i+44));
}
function laps(flight){
  const gates=[];
  let angle=Math.atan2(flight[0][2],flight[0][0]);
  for(let i=1;i<flight.length;i++){
    const [x,y,z]=flight[i], [u,,v]=flight[i-1];
    assert.ok(y>0,'stayed above the lake');
    const step=Math.atan2(u*z-v*x,u*x+v*z);
    assert.ok(step>0 && step<.02,'continuous forward turn at '+i);
    angle+=step;
    if(angle>=Math.PI/2+gates.length*2*Math.PI) gates.push(i);
  }
  assert.ok(gates.length>=3,'two full turns after entry');
  for(const f of flight.slice(gates[0],gates[2]+1)){
    const radius=Math.hypot(f[0],f[2]);
    assert.ok(radius>40 && radius<70,'bounded orbit '+radius);
    assert.ok(Math.abs(f[10]-21)<1,'stable airspeed');
  }
  return gates.slice(0,3);
}
const still=turn(0), soaring=turn(7);
assert.deepEqual(still[0],soaring[0]);
assert.deepEqual(soaring,turn(7));
console.log('Circling probe error (m/s)',checkProbes(soaring,true));
for(const [name,flight] of Object.entries({still,soaring})){
  const gates=laps(flight);
  console.log(name,'time, height, airspeed',gates.map(i=>[i/60,flight[i][1],flight[i][10]].map(v=>v.toFixed(2))));
  for(let i=1;i<3;i++){
    const a=flight[gates[i-1]], b=flight[gates[i]];
    const gain=b[1]-a[1];
    const kineticHeight=f=>(f[7]**2+f[8]**2+f[9]**2)/(2*9.81);
    const kinetic=kineticHeight(b)-kineticHeight(a);
    assert.ok(Math.abs(b[10]-a[10])<.5,'comparable airspeeds');
    assert.ok(name==='still'?gain<0 && gain+kinetic<0:gain>0 && gain+kinetic>0,'energy per turn');
  }
}
const start=laps(soaring)[0], finish=laps(soaring)[2];
const meanBank=flight=>flight.slice(start,finish).reduce((sum,f)=>sum+Math.asin(bank(f)),0)*180/Math.PI/(finish-start);
assert.ok(Math.abs(meanBank(soaring)-meanBank(still))<5,'similar bank in both runs');
assert.ok(soaring[finish][1]>soaring[0][1]);
console.log('Mean bank in degrees',meanBank(soaring),meanBank(still));
for(let i=0;i<=18;i++) laps(turn(i/2));

// Compare a uniform crosswind with the same wind deflected by a ridge.
function along(wind,east,flat=false){
  const ptr=ridge(wind,east,flat), length=ridge_frames();
  assert.ok(ptr);
  const trace=new Float64Array(memory.buffer,ptr,44*length).slice();
  assert.ok(trace.every(Number.isFinite));
  const flight=Array.from({length},(_,i)=>trace.subarray(44*i,44*i+44));
  if(!flat) checkProbes(flight,false,wind);
  return flight;
}
assert.equal(ridge(7,false,false),0);
assert.deepEqual(along(0,false),along(0,false,true));
// Independent finite difference of the mesh profile. Flow must follow
// the ground at the surface, then fade to the crosswind alone.
for(const x of [-205,-110,0,110,205]){
  const h=ridge_height(x), slope=(ridge_height(x+.001)-ridge_height(x-.001))/.002;
  const probe=new Float64Array(memory.buffer,rows(),33);
  for(let i=0;i<3;i++) probe.set([x,h+i*100,0],11*i);
  assert.equal(sample(3,0,0,0,6,0,0,0,0,0,false,true),3);
  for(let i=0;i<3;i++){
    assert.equal(probe[i*11+3],6);
    assert.ok(Math.abs(probe[i*11+4]-6*slope*(1-i/2))<1e-8);
  }
}
for(const east of [false,true]){
  const wind=east?-6:6;
  const up=along(wind,east), down=along(-wind,east), flat=along(wind,east,true);
  assert.deepEqual(up,along(wind,east));
  const gain=f=>f.at(-1)[1]-f[0][1];
  console.log(east?'East':'West','gain (m) windward, lee, flat',...[up,down,flat].map(f=>gain(f).toFixed(2)));
  for(const flight of [up,down,flat]){
    assert.ok(flight.every(f=>Math.abs(f[0])>10 && f[1]>ridge_height(Math.abs(f[0])-8)+10));
    console.log('end x, y, speed',...[0,1,10].map(i=>flight.at(-1)[i].toFixed(2)));
  }
  assert.ok(up.every(f=>f[19]>0) && down.every(f=>f[19]<0));
  assert.ok(gain(up)>0 && gain(flat)<0 && gain(down)<gain(flat));
  const energyHeight=f=>f[1]+(f[7]**2+f[8]**2+f[9]**2)/(2*9.81);
  assert.ok(energyHeight(up.at(-1))>energyHeight(up[0]));
}
