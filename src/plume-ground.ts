// Plan 034. The exhaust trials share a square of loose sand inside a hard apron.
import type { CommandBatch } from './commands.ts';
import { EROSION_PRESETS, SAND, setErosionRow } from './surface.ts';
import { compileTerrain, flatTerrain, heightAt, type Terrain } from './terrain.ts';
import type { Vector } from './wash.ts';
import type { World } from './world.ts';

export class PlumeGround {
  readonly patch=flatTerrain(128,128,-16,-16,.25);
  mass=0;
  depth=0;

  setup(b:CommandBatch,halfCells:number) {
    const field=flatTerrain(65,65,-16,-16,.5,.48);
    compileTerrain(b,field);
    b.setSurface(1,SAND.kp,SAND.cp,SAND.friction,SAND.bearing,SAND.maxDepth);
    const cells=new Uint8Array(64*64);
    for (let j=32-halfCells;j<32+halfCells;j++) cells.fill(1,64*j+32-halfCells,64*j+32+halfCells);
    b.allSurfaceCells(cells);
    b.setDeformGrid(field.x0,field.z0);
    setErosionRow(b,1,EROSION_PRESETS.sand);
  }

  update(w:World) {
    const rows=w.erosion();
    for (const row of rows) this.mass+=row.mass;
    const rect=w.groundChanged();
    if (rect) {
      this.patch.heights=w.deformGrid()!.heights;
      for (let j=rect.j0;j<=rect.j1;j++) for (let i=rect.i0;i<=rect.i1;i++)
        this.depth=Math.max(this.depth,-this.patch.heights[j*this.patch.nx+i]);
    }
    return rows;
  }
}

// The test bed can only sink. Clip to the disturbed layer, then walk
// the exact triangle boundaries (x, z and x-z in cell coordinates).
// The gap is linear between crossings, even on a steep crater wall.
export function groundHit(t:Terrain,depth:number,o:Vector,d:Vector,limit:number) {
  const [x,y,z]=o,[u,v,w]=d;
  if (y>0 && v>=0) return Infinity;
  let a=v<0?Math.max(0,-y/v):0;
  if (a>=limit) return Infinity;
  const gap=(s:number)=>y+s*v-heightAt(t,x+s*u,z+s*w);
  let h=gap(a);
  if (h<=1e-12) return a;
  const b=v<0?Math.min(limit,(-depth-y)/v):v>0?Math.min(limit,-y/v):limit;
  const cuts=[b];
  function boundaries(start:number,speed:number) {
    const lo=(start+a*speed)/t.cell,hi=(start+b*speed)/t.cell;
    for (let i=Math.floor(Math.min(lo,hi))+1;i<Math.max(lo,hi);i++)
      cuts.push((i*t.cell-start)/speed);
  }
  boundaries(x-t.x0,u);
  boundaries(z-t.z0,w);
  boundaries(x-t.x0-(z-t.z0),u-w);
  for (const end of cuts.sort((l,r)=>l-r)) {
    const next=gap(end);
    if (next<=1e-12) return a+(end-a)*h/(h-Math.min(0,next));
    a=end;
    h=next;
  }
  return Infinity;
}
