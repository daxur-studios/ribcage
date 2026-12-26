// The page, tests and timing harness use the very same mesh and powered rovers.
import { CommandBatch, NO_SEGMENT, SEG_NEVER_LIVE } from '../src/commands.ts';
import type { Core, TerrainMesh } from '../src/core.ts';
import { World } from '../src/world.ts';
import { ROVER_PARAMS, ROVER_CAP } from '../src/ground-scenes.ts';
import { driveRover, rover } from '../src/parts/rover.ts';
import { compilePart } from '../src/parts/part.ts';

export const radius = 6_371_000;
export const stock = rover({ ...ROVER_PARAMS, x: 0, z: 0 });
export const count = stock.craft.nodes.length;
export const launch = 60;

export function tunnel(planet: boolean, divisions = 1): TerrainMesh {
  const positions: number[] = [], indices: number[] = [];
  type V = [number, number, number];
  function quad(a: V, b: V, c: V, d: V) {
    const k = positions.length / 3;
    positions.push(...a, ...b, ...c, ...d);
    indices.push(k, k+1, k+2, k, k+2, k+3);
  }
  const y = (x: number) => -Math.max(0, Math.min(8, 15 - Math.abs(x))) / 10;
  for (let i = -18 * divisions; i < 18 * divisions; i++) {
    const x = i / divisions, u = (i+1) / divisions;
    for (let j = -6 * divisions; j < 6 * divisions; j++) {
      const z = j / divisions, v = (j+1) / divisions;
      quad([x,y(x),z], [x,y(x),v], [u,y(u),v], [u,y(u),z]);
    }
  }
  // Tunnel liner runs from the left foot around the vault to the right foot.
  const arc = [[-3,-0.8],[-3,1],[-2.6,2.1],[-1.5,2.8],[0,3.1],[1.5,2.8],[2.6,2.1],[3,1],[3,-0.8]];
  for (let i = 1; i < arc.length; i++) {
    const [z,h] = arc[i-1], [v,k] = arc[i];
    quad([-5,h,z],[5,h,z],[5,k,v],[-5,k,v]);
    // Two outer portal faces. Separate the vertical portions to avoid zero area.
    if (z === v) continue;
    quad([5,h,z],[5,5,z],[5,5,v],[5,k,v]);
    quad([-5,k,v],[-5,5,v],[-5,5,z],[-5,h,z]);
  }
  for (const side of [-1,1]) {
    const a = 5*side, z = 3*side, b = 5*side;
    quad([a,-0.8,z],[a,5,z],[a,5,b],[a,-0.8,b]);
    quad([-a,-0.8,b],[-a,5,b],[-a,5,z],[-a,-0.8,z]);
    quad([-a,-0.8,b],[a,-0.8,b],[a,5,b],[-a,5,b]);
  }
  quad([-5,5,-5],[-5,5,5],[5,5,5],[5,5,-5]);
  return { positions, indices, anchorM: [0, planet ? radius : 0, 0], minM: [-18,-3,-6], maxM: [18,8,6] };
}

export function drive(core: Core, planet: boolean, mesh: TerrainMesh | null) {
  const world = new World(core);
  const b = new CommandBatch();
  if (planet) {
    b.setPlanet({ centre: [0,-radius,0], radius, g0: 9.81 });
    b.setPlanetGround(0.8);
  } else b.setTerrain(2,2,-60,-60,120,0.8);
  const { craft, wheels } = stock;
  const poses = [[-22,0,0],[0,mesh ? 5 : 0,mesh ? 0 : 4]];
  compilePart(b, { ...craft,
    nodes: poses.flatMap(([x,y,z]) => craft.nodes.map(n => ({...n,x:n.x+x,y:n.y+y,z:n.z+z}))),
    beams: poses.flatMap((_,i) => craft.beams.map(q => ({...q,a:q.a+i*count,b:q.b+i*count}))),
  });
  for (let i=0; i<2; i++) {
    const base = i*craft.segments.length;
    for (const s of craft.segments) b.addSegment(s.neverLive ? base : NO_SEGMENT, s.neverLive ? SEG_NEVER_LIVE : 0, 0, 0);
    craft.nodes.forEach((n,k) => b.setNodeSegment(i*count+k,base+n.segment));
    for (const w of wheels) b.makeRigid(base+w.segment);
    for (const w of wheels) {
      const [a,d,e,f,g,h] = w.hinge.map(k => k+i*count);
      b.addJoint(a,d,e,f,g,h);
      b.addWheel(f,g,0.45,0.12,0.012);
    }
  }
  wheels.forEach((_,k) => b.setJointLock(wheels.length+k,true));
  if (world.apply(b).rejected) throw Error('rover setup refused');
  if (mesh) world.setTerrainMesh(mesh);
  const motor = new CommandBatch();
  driveRover(motor,stock,7/0.45,ROVER_CAP);
  return { world, step(tick: number) {
    if (tick === launch && world.apply(motor).rejected) throw Error('motor refused');
    world.step();
  }};
}

export function centre(p: Float64Array, i = 0) {
  const a = 3*i*count;
  return [0,1,2].map(k => (p[a+k]+p[a+3+k]+p[a+6+k]+p[a+9+k])/4);
}
