/** A small planar B-rep building kit. Each stock solid is convex. Openings
 * are the space between jambs, sill and head, so a fractured jamb never
 * fills in a window. All coordinates are in metres, with +Z at the door. */
import type { Member, Vec } from './structures.ts';
import { memberSolid } from './split-solid.ts';

export function buildVilla({bay = 2.16, depth = 3.8, height = 3.05, slope = .46} = {}) {
  if (!(bay >= 2 && bay <= 3 && depth >= 3.4 && depth <= 5 &&
    height >= 2.9 && height <= 4 && slope >= .38 && slope <= .6)) {
    throw new RangeError('Villa dimensions outside supported range');
  }
  const parts: Member[] = [];
  function add(role: Member['role'], center: Vec, size: Vec, supports: number[] = [],
    options: Partial<Pick<Member,'pitch'|'basePitch'|'taper'|'finish'|'required'>> = {}) {
    const wood = ['roof','lintel','ridge','post'].includes(role);
    const part: Member = {role, center, size, supports, required: supports.length, fixed: role==='floor',
      material: wood ? 'wood' : 'stone', weight: 1, capacity: role==='floor' ? 5000 : wood ? 34 : 84, ...options};
    part.solid = memberSolid(part);
    part.weight = Math.max(2,Math.round(part.solid.volume * (wood ? 3 : 5)));
    return parts.push(part)-1;
  }

  const half = 1.5*bay, front = 1, back = front-depth, ridgeZ = (front+back)/2;
  const t = .36, post = .48, overhang = .23, plate = .2, skin = .18;
  const wing = bay/2, end = front+bay;
  // Leave room under the main eave even on the widest, steepest annex.
  const low = height-Math.max(.78,(wing+overhang)*slope+skin+.02);
  const mainFloor = add('floor',[0,-.09,ridgeZ],[2*half,.18,depth]);
  const wingFloor = add('floor',[bay,-.09,(front+end)/2],[bay,.18,bay]);

  // Wall elevations. A section runs along X, or along Z for a return.
  function wall(side: boolean, at: number, start: number, stop: number, h: number,
    floor: number, opening: 'window'|'door'|'passage'|'solid') {
    function block(role: Member['role'], a: number,b: number,y: number,top: number,
      supports: number[], finish?: Member['finish']) {
      const u = (a+b)/2, v = (y+top)/2;
      return add(role,side ? [at,v,u] : [u,v,at],
        side ? [t,top-y,b-a] : [b-a,top-y,t],supports,{finish});
    }
    if (opening === 'solid') return block('wall',start,stop,0,h,[floor]);
    const window = opening === 'window', mid = (start+stop)/2;
    const gap = window ? .19 : .52;
    const sill = h*.42, head = window ? sill+.8 : 2.12;
    const left = block('wall',start,mid-gap,0,head,[floor]);
    const right = block('wall',mid+gap,stop,0,head,[floor]);
    parts[left].reveal = [side ? 2 : 0,1];
    parts[right].reveal = [side ? 2 : 0,-1];
    if (window) block('wall',mid-gap,mid+gap,0,sill,[floor],'sill');
    const header = block('lintel',start,stop,head,head+.18,[left,right],window ? 'window' : 'door');
    if (h <= head+.181) return header;
    return block('wall',start,stop,head+.18,h,[header]);
  }

  function corner(x: number,z: number,h: number,base: number) {
    return add('pier',[x,h/2,z],[post,h,post],[base]);
  }
  const corners = [-1,1].map(s => [front-post/2,back+post/2].map(z =>
    corner(s*(half-post/2),z,height,mainFloor)));
  const frontPlates: number[] = [], rearPlates: number[] = [];
  const cuts = [-half,-wing,wing,half];
  let target = -1;
  for (let i = 0; i < 3; i++) {
    const a = cuts[i], b = cuts[i+1];
    for (const far of [false,true]) {
      const z = far ? back+t/2 : front-t/2;
      const support = wall(false,z,a+(i===0?post:0),b-(i===2?post:0),height,mainFloor,
        far ? 'solid' : i===0 ? 'window' : i===1 ? 'door' : 'passage');
      if (i===1 && !far) {
        target = parts[support].supports[0];
        // Light timber over the entrance burns through before the much
        // heavier transverse ties carrying the main ridge.
        parts[target].capacity = parts[support].weight + 15;
        parts[support].material = 'wood';
        parts[support].capacity = 28;
      }
      const beam = add('lintel',[(a+b)/2,height+plate/2,z],[b-a,plate,t],i===1 ? [support] : [support,corners[i/2][+far]]);
      (far ? rearPlates : frontPlates).push(beam);
    }
  }
  // A transverse wall between rooms and both end walls support the ridge.
  // The deck bears on the outer edge of the plates. Measuring the run
  // from the inside would bury the deck by a wall thickness times pitch.
  const span = depth/2, top = height+plate+span*slope;
  const ridgeSupports: number[] = [];
  const axes = [-half+t/2,wing,half-t/2];
  for (const x of axes) {
    const inner = x===wing;
    const inset = inner ? t : post;
    const a = back+inset, b = front-inset;
    let supports: number[];
    if (inner) {
      supports = [wall(true,x,a,b,height,mainFloor,'passage')];
    } else {
      supports = [wall(true,x,a,ridgeZ,height,mainFloor,'window'),
        wall(true,x,ridgeZ,b,height,mainFloor,'window')];
    }
    const tie = add('lintel',[x,height+plate/2,ridgeZ],[t,plate,depth-2*t],supports);
    const rise = span*slope-.26;
    ridgeSupports.push(add('gable',[x,height+plate+rise/2,ridgeZ],[t,rise,2*span],[tie],
      {taper: [.52/slope,2]}));
  }
  // Both top edges of the ridge beam touch the undersides of the decks.
  const ridgeWidth = .16, seat = ridgeWidth/2*slope;
  const ridges = [0,1].map(i => add('ridge',[(axes[i]+axes[i+1])/2,top-(.26+seat)/2,ridgeZ],
    [axes[i+1]-axes[i],.26-seat,ridgeWidth],ridgeSupports.slice(i,i+2)));
  for (let i = 0; i < 3; i++) {
    const a = cuts[i]-(i===0?overhang:0), b = cuts[i+1]+(i===2?overhang:0);
    for (const s of [-1,1]) {
      const run = depth/2+overhang;
      const roof = add('roof',[(a+b)/2,top+skin/2-run*slope/2,ridgeZ+s*run/2],
        [b-a,skin,run],[(s===1 ? frontPlates : rearPlates)[i],ridges[i===2?1:0]],
        {pitch:[0,-s*slope]});
      if (s===-1 && i===0) {
        const base = top+skin-.54*slope;
        add('chimney',[-bay,base+.43,ridgeZ-.54],[.72,.86,.72],[roof],{basePitch:slope});
      }
    }
  }

  // The smaller cross-gable has an independent pair of eaves and a passage
  // into the main building. Its high end seats on the passage head.
  const bearings = [wing+t/2,half-t/2].map(x => {
    const pier = corner(x<bay ? wing+post/2 : half-post/2,end-post/2,low,wingFloor);
    const support = wall(true,x,front,end-post,low,wingFloor,'window');
    return add('lintel',[x,low+plate/2,(front+end-t)/2],[t,plate,bay-t],[support,pier]);
  });
  const face = wall(false,end-t/2,wing+post,half-post,low,wingFloor,'window');
  const tie = add('lintel',[bay,low+plate/2,end-t/2],[bay,plate,t],[face]);
  const rise = wing*slope-.22;
  const gable = add('gable',[bay,low+plate+rise/2,end-t/2],[bay,rise,t],[tie],
    {taper:[.44/slope,0]});
  const top2 = low+plate+rise+.22;
  const ridge = add('ridge',[bay,top2-(.22+seat)/2,(front+end)/2],[ridgeWidth,.22-seat,bay],
    [gable,parts[frontPlates[2]].supports[0]]);
  for (const s of [-1,1]) {
    const run = wing+overhang;
    add('roof',[bay+s*run/2,top2+skin/2-run*slope/2,(front+end+overhang)/2],
      [run,skin,bay+overhang],[bearings[s===1?1:0],ridge],{pitch:[-s*slope,0]});
  }
  return {parts,target};
}
