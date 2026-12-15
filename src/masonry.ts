/** Masonry experiment. Each stone has its own eight corners, so breaking the mortar
 * leaves a complete object with its own mass and collision surface. SI units. */
import { CommandBatch, NO_SEGMENT, SELF_ON } from './commands.ts';
import { World } from './world.ts';
import { BEAM_BROKEN, type Core } from './core.ts';

export interface Stone {
  node: number;
  x: number;
  y: number;
  width: number;
}
export const HEIGHT = 0.86;
export const DEPTH = 0.86;
const WIDTH = 1.44;
const INSET = 0.21;
const MASS = 320;
const ROCK_MASS = 580;
export const RADIUS = 0.4;
export const SHOTS = { light: 5, medium: 30, heavy: 50 };
export type Shot = keyof typeof SHOTS;

export function masonry(core: Core) {
  const batch = new CommandBatch();
  batch.setTerrain(65, 65, -32, -32, 1, 0.85);
  batch.setContact(0.6, 2);
  const stones: Stone[] = [];
  const points: [number, number, number][] = [];
  const surface: boolean[] = []; // Also the beam index, in add order.
  const joints: number[][] = [];
  function beam(a: number, b: number, mortar: boolean) {
    const [x, y, z] = points[a], [u, v, w] = points[b];
    const rest = Math.sqrt((x - u) ** 2 + (y - v) ** 2 + (z - w) ** 2);
    batch.addBeam(a, b, {
      rest, compliance: rest / (mortar ? 8e5 : 2e6), damping: mortar ? 750 : 2000,
      yieldStrain: 2, breakStrain: mortar ? 0.032 : 1,
    });
    const id = surface.length;
    surface.push(!mortar && [1, 2, 4].includes(a ^ b));
    return id;
  }

  // Running bond with half stones on alternate courses. Bits 0, 1, 2 select x, y, z.
  for (let row = 0; row < 5; row++) {
    const offset = row % 2 / 2;
    for (let i = 0; i < 7 + offset; i++) {
      const left = Math.max(i - offset, 0), right = Math.min(i + 1 - offset, 7);
      const width = WIDTH * (right - left);
      const x = WIDTH * ((left + right) / 2 - 3.5), y = HEIGHT * (row + 0.5);
      const node = points.length;
      batch.addSegment(NO_SEGMENT, 0, 0, 0);
      for (let c = 0; c < 8; c++) {
        const p: [number, number, number] = [
          x + (c & 1 ? 1 : -1) * (width / 2 - INSET),
          y + (c & 2 ? 1 : -1) * (HEIGHT / 2 - INSET),
          (c & 4 ? 1 : -1) * (DEPTH / 2 - INSET),
        ];
        points.push(p);
        const foot = row === 0 && !(c & 2);
        batch.addNode(...p, 8 * WIDTH / (MASS * width), INSET);
        batch.setNodeSegment(node + c, stones.length);
        if (foot) batch.setInvMass(node + c, 0);
        for (let j = 0; j < c; j++) beam(node + j, node + c, false);
      }
      batch.setPartTags(node, 8, stones.length);
      // Tie only faces in contact. Diagonals resist sliding along the joint.
      for (const prev of stones) {
        const side = prev.y === y;
        const overlap = (prev.width + width) / 2 - Math.abs(x - prev.x);
        if (y - prev.y > HEIGHT + 1e-6) continue;
        if (side ? overlap < -1e-6 : overlap <= 1e-6) continue;
        const links: number[] = [];
        for (const a of side ? [1, 3, 5, 7] : [2, 3, 6, 7]) {
          const b = side ? a - 1 : a - 2;
          links.push(beam(prev.node + a, node + b, true));
          links.push(beam(prev.node + a, node + (b ^ 4), true));
        }
        batch.addBreakGroup(1 / links.length); // One snapped bond releases this face.
        batch.addGroupBeams(joints.length, links.slice(0, 4));
        batch.addGroupBeams(joints.length, links.slice(4));
        joints.push(links);
      }
      stones.push({ x, y, width, node });
    }
  }
  const rock = points.length;
  batch.addNode(0, HEIGHT * 2.5, 4, 1 / ROCK_MASS, RADIUS);
  batch.allCollide('nodes', Array(rock + 1).fill(true));
  batch.allCollide('beams', surface);
  batch.setSelfCollide(SELF_ON);
  const world = new World(core);
  const result = world.apply(batch);
  if (result.rejected) {
    world.free();
    throw new Error('Rejected masonry commands: ' + result.rejected);
  }
  return { world, stones, rock, joints };
}
export type Masonry = ReturnType<typeof masonry>;

/** Same release point and target height for all three throws. Only the initial impulse changes. */
export function launch({ world, rock }: Masonry, shot: Shot) {
  const speed = SHOTS[shot];
  const batch = new CommandBatch();
  const flight = (4 - DEPTH / 2 - RADIUS) / speed;
  batch.addForce(rock, 0, ROCK_MASS * 60 * 9.81 * (flight + 1 / 60) / 2, -ROCK_MASS * 60 * speed);
  if (world.apply(batch).rejected) throw new Error('Launch failed');
}

/** Detached means no unbroken path to any of the pinned feet. */
export function frame({ world, stones, joints }: Masonry) {
  const { positions, beams } = world.snapshot();
  const ids = world.vessels().nodeVessel;
  const fixed = new Set(stones.filter(s => s.y < HEIGHT).map(s => ids[s.node]));
  const detached = stones.filter(s => !fixed.has(ids[s.node])).length;
  const broken = joints.filter(group => group.every(b => beams.flags[b] & BEAM_BROKEN)).length;
  return { positions, detached, broken };
}

