/** Planar B-rep fort. Each load-bearing element has one closed boundary.
 * X is along the curtain, +Z faces out. Facing stones are decorative. */
import type { Member, Structure, Vec } from './structures.ts';
import { memberSolid } from './split-solid.ts';

export const corner = 24.6;
export const radius = 3.2;
const half = 1.35;
const bay = 3.6;
const jamb = 2.2;
const hingeZ = 2.7;
type Point = [number,number];

// The hinge is at the outside corner so the leaf clears both jamb and vault.
// The mesh and the collision boundary use this same transform.
export function gatePose(p: Member, fraction: number) {
  const [x,y,z] = p.center, side = Math.sign(x);
  const angle = side*fraction*Math.PI/2;
  const c = fraction===1 ? 0 : Math.cos(angle), s = Math.sin(angle);
  const turn = (x:number,z:number): Point => [c*x+s*z,c*z-s*x];
  const [dx,dz] = turn(x-side*jamb,z-hingeZ);
  const center: Vec = [side*jamb+dx,y,hingeZ+dz];
  return {center,angle,turn};
}

function openLeaf(p: Member) {
  const {center,turn} = gatePose(p,1);
  const footprint = [0,1,4,5].map(i=>{
    const [x,,z] = p.solid!.vertices[i];
    return turn(x,z);
  });
  const size: Vec = [p.size[2],p.size[1],p.size[0]];
  const leaf = {...p,center,size,footprint};
  leaf.solid = memberSolid(leaf);
  return leaf;
}

/** Keep all member IDs and the shared structure rows, including both open leaves. */
export function openFort(closed: Structure): Structure {
  return {...closed,parts:closed.parts.map(p=>p.role==='gate' ? openLeaf(p) : p)};
}

export function buildFort() {
  const parts: Member[] = [];
  function add(role: Member['role'], center: Vec, size: Vec, weight: number,
    supports: number[] = [], shape: Pick<Member,'widths'|'rises'|'footprint'> = {}) {
    const wood = role==='gate' || role==='deck' || role==='joist';
    const p: Member = {role, center, size, weight, supports, required:supports.length,
      material: wood ? 'wood' : 'stone', capacity: wood ? 18 : role==='parapet' ? 54 : 123, ...shape};
    p.solid = memberSolid(p);
    return parts.push(p)-1;
  }

  // Each facet is a vertical extrusion. Order the outer edge left to right
  // as seen from outside, so mitred corners share a face without overlap.
  function shell(role:'tower'|'bastion', x:number, outer:Point[], inner:Point[], levels:number[]) {
    return outer.map(([ax,az],i)=>{
      const next = (i+1)%outer.length, [bx,bz] = outer[next];
      const corners: Point[] = [inner[i],inner[next],[ax,az],[bx,bz]];
      const bounds = (k:number) => {
        const v=corners.map(a=>a[k]), lo=Math.min(...v), hi=Math.max(...v);
        return [(hi+lo)/2,hi-lo];
      };
      const [cx,w]=bounds(0), [cz,d]=bounds(1);
      const footprint = corners.map(([a,b]):Point=>[a-cx,b-cz]);
      const course:number[]=[];
      for (let j=1;j<levels.length;j++) {
        const lo=levels[j-1], hi=levels[j];
        course.push(add(role,[x+cx,(lo+hi)/2,cz],[w,hi-lo,d],j===levels.length-1 ? 5 : 12,
          course.slice(-1),{footprint}));
      }
      return course;
    });
  }

  // Two joists socket into opposing walls. Cut the floor into straight
  // strips at each change of width of the inside profile.
  function floor(x:number, top:number, profile:Point[], ends:number[]) {
    const depth=2*profile.at(-1)![0];
    const beams = [-.67,.67].map(dx=>add('joist',[x+dx,top-.31,0],[.23,.26,depth],3,ends));
    // Leave fitting clearance around the boards. Only the joists extend
    // into the sockets, so the deck can rotate without wedging in the ring.
    const boards=profile.map(([z,w])=>[z*.965,w*.965]);
    for (let j=1;j<profile.length;j++) {
      const [back,a]=boards[j-1], [front,b]=boards[j];
      const board=add('deck',[x,top-.09,(back+front)/2],[2*Math.max(a,b),.18,front-back],2,beams,{widths:[2*a,2*b]});
      // Light boarding is weaker than the load-bearing joists and terrace.
      parts[board].capacity=7;
      parts[board].fastened=true;
    }
  }

  let target = 0;
  const signs = [-1,1];
  const towers = signs.map(sign=>{
    const x=sign*4.6;
    const rect = (w:number,d:number):Point[]=>[[-w,d],[w,d],[w,-d],[-w,-d]];
    const sides=shell('tower',x,rect(2.4,2.8),rect(1.56,1.96),[0,3,6,9,10.6]);
    add('deck',[x,10.51,0],[3.12,.18,3.92],6,[sides[1][3],sides[3][3]]);
    return sides;
  });
  for (const sign of signs) {
    // Each side turns through ninety degrees at the round bastion.
    let previous: number[] = [];
    for (const turn of [false,true]) for (let j=0;j<4;j++) {
      const x = sign*(turn ? corner : 7+bay*(j+.5));
      const z = turn ? -radius-bay*(j+.5) : 0;
      const span = (h:number): Vec => turn ? [half*2,h,bay] : [bay,h,half*2];
      const foot = add('wall',[x,.65,z],span(1.3),12);
      const wall = add('wall',[x,2.5,z],span(2.4),17,[foot]);
      const top = add('wall',[x,4.75,z],span(2.1),15,[wall]);
      add('parapet',[x,6,z],span(.4),6,[top]);
      const courses = [foot,wall,top];
      courses.forEach((id,k)=>{
        parts[id].seams = j ? [previous[k]] : [];
        if (j) parts[previous[k]].seams!.push(id);
      });
      previous = courses;
      if (sign===1 && !turn && j===1) target = wall;
    }

  }
  for (const [k,sign] of signs.entries()) {
    const tower=towers[k];
    const inside:Point[]=[[-1.96,1.56],[-.65,1.56],[.65,1.56],[1.96,1.56]];
    for (let j=0;j<3;j++) floor(4.6*sign,3*(j+1),inside,[tower[0][j],tower[2][j]]);

    // A hollow twelve-sided ring. Its inner polygon is also the cutting
    // profile for the timber floors. Only the shell carries the crown.
    const x=sign*corner, scale=.73;
    const outline:Point[]=[[-half,radius],[half,radius],[2.48,2.48],[radius,half],
      [radius,-half],[2.48,-2.48],[half,-radius],[-half,-radius],
      [-2.48,-2.48],[-radius,-half],[-radius,half],[-2.48,2.48]];
    const inner=outline.map(([a,b]):Point=>[a*scale,b*scale]);
    const heights=[0,2,4.7,7.7,8.65];
    const sides=shell('bastion',x,outline,inner,heights);
    const profile=[6,5,4,3,2,1].map(i=>[inner[i][1],inner[i][0]] as Point);
    for (let j=0;j<3;j++) floor(x,heights[j+1],profile,[sides[0][j],sides[6][j]]);
  }

  // Each arch half transmits thrust to the inner wall of its tower.
  const vault = [0,.92,1.65,2.06,jamb];
  const rise = (x:number) => 3.2+Math.sqrt(Math.max(0,jamb**2-x*x));
  const jambs = [towers[0][1][1],towers[1][3][1]];
  const keys = jambs.map((support,k) => {
    const sign = signs[k];
    for (let i=vault.length-1;i>0;i--) {
      const a=vault[i-1], b=vault[i], y=(rise(a)+rise(b))/2;
      const x=sign*(a+b)/2, delta=sign*(rise(b)-rise(a));
      support = add('arch',[x,(6.6+y)/2,0],[b-a,6.6-y,4.6],3,[support],{rises:[delta,0]});
    }
    return support;
  });
  add('parapet',[0,6.95,0],[4.4,.7,4.6],7,keys);

  // Each leaf hangs from the jamb. Removing its hinge or a connecting
  // panel releases the remaining outboard panels through ordinary supports.
  for (const [k,sign] of signs.entries()) {
    let support=jambs[k];
    for (let i=vault.length-1;i>0;i--) {
      const a=vault[i-1], b=vault[i], y=(rise(a)+rise(b))/2;
      support=add('gate',[sign*(a+b)/2,y/2,hingeZ-.19],[b-a,y,.38],2,[support],
        {rises:[0,sign*(rise(b)-rise(a))]});
    }
  }
  return {parts,target};
}

