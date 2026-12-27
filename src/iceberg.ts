/**
 * Purpose: an iceberg as live beams of ice, afloat on its own weight, with most of it under water.
 * Value: something a ship can hit that gives, cracks and is pushed aside like the ship itself.
 * Notes: it is made of blocks, each its own closed cell that nothing can flood, since solid ice has no inside. So a
 * piece that comes off floats too. Shape and strength are assumed.
 */
import { scatter, strut, type Beam, type Floats, type Structure } from './mega-crash.ts';
import { closed, type Panel } from './rooms.ts';

const ICE = 900;
/** Blocks along, across and up. */
const [NX, NZ, NY] = [4, 3, 3];
/** Height of each layer of joints and how wide it is, as shares of the whole. Broad and shallow, or it would roll over. */
const LAYERS = [[0, 0.75], [0.21, 1], [0.42, 0.85], [0.64, 0.3]] as const;
/** How far up the water comes when it floats, on the same scale: where the ice under it is as heavy as all the water it pushes away. */
const WATERLINE = ((): number => {
  const slices: [number, number][] = [], fine = 200;
  for (let j = 0; j < NY; j++) for (let i = 0; i < fine; i++) {
    const [low, a] = LAYERS[j]!, [high, b] = LAYERS[j + 1]!, t = (i + 0.5) / fine, share = a + (b - a) * t;
    slices.push([low + (high - low) * t, share * share * (high - low)]);
  }
  let under = slices.reduce((sum, [, v]) => sum + v, 0) * ICE / 1025;
  return slices.find(([, v]) => (under -= v) <= 0)![0];
})();
/** Section of one beam as a share of a block's face, stiffness (Pa), and the strain it yields and breaks at. */
const SHARE = 0.12;
const FIRM = { young: 2e9, yield: 0.004, break: 0.012 };

export interface Berg extends Structure { floats: Floats }

/** `long` by `wide` m at its widest, its middle at (x, z) in water at `level`, for an engine running 1/`model` size. */
export function iceberg(x: number, z: number, level: number, model: number, long = 110, wide = 90): Berg {
  const at = (i: number, k: number, j: number): number => i + (NX + 1) * (k + (NZ + 1) * j), count = (NX + 1) * (NZ + 1) * (NY + 1);
  const nodes = new Float64Array(count * 3), mass = new Float64Array(count), size = Math.min(long / NX, wide / NZ);
  for (let j = 0; j <= NY; j++) for (let k = 0; k <= NZ; k++) for (let i = 0; i <= NX; i++) {
    const n = at(i, k, j), [high, share] = LAYERS[j]!, rough = (c: number): number => (scatter(n * 3 + c) - 0.5) * 0.3 * size;
    // Rounded corners: a square block's far corners come in.
    const u = 2 * i / NX - 1, v = 2 * k / NZ - 1, pull = 1 - 0.22 * u * u * v * v;
    nodes.set([x + long / 2 * u * share * pull + rough(0) * share, level + (high - WATERLINE) * wide + (j === 0 || j === NY ? rough(1) : 0), z + wide / 2 * v * share * pull + rough(2) * share], n * 3);
  }
  const rooms: number[] = [], shapes: { joints: number[]; wound: [number, number, number][]; outer: boolean[] }[] = [];
  for (let j = 0; j < NY; j++) for (let k = 0; k < NZ; k++) for (let i = 0; i < NX; i++) {
    const c = (a: number, b: number, d: number): number => at(i + a, k + b, j + d);
    const joints = [0, 1, 2, 3, 4, 5, 6, 7].map(q => c(q & 1, (q >> 1) & 1, q >> 2));
    const triangles: [number, number, number][] = [], outer: boolean[] = [];
    // Neighbours split the face they share along the same line.
    const face = (a: number, b: number, d: number, e: number, out: boolean): void => { triangles.push([a, b, d], [a, d, e]); outer.push(out, out); };
    for (const s of [0, 1]) {
      face(c(s, 0, 0), c(s, 1, 0), c(s, 1, 1), c(s, 0, 1), i + s === 0 || i + s === NX);
      face(c(0, s, 0), c(1, s, 0), c(1, s, 1), c(0, s, 1), k + s === 0 || k + s === NZ);
      face(c(0, 0, s), c(1, 0, s), c(1, 1, s), c(0, 1, s), j + s === 0 || j + s === NY);
    }
    const { volume, wound } = closed(nodes, joints, triangles);
    rooms.push(volume);
    shapes.push({ joints, wound, outer });
    for (const n of joints) mass[n]! += ICE * volume / 8;
  }
  const beams: Beam[] = [], known = new Set<string>();
  const beam = (a: number, b: number, skin: boolean): void => {
    const key = a < b ? `${a} ${b}` : `${b} ${a}`;
    if (known.has(key)) return;
    known.add(key);
    beams.push(strut(nodes, mass, a, b, SHARE * size * size, model, { ...FIRM, weak: 0.7 + 0.6 * scatter(beams.length + 9000) }, skin));
  };
  const panels: Panel[] = [];
  // The outside first, so an edge shared with the inside still catches what hits it.
  shapes.forEach(({ wound, outer }, room) => wound.forEach(([a, b, c], t) => {
    panels.push({ a, b, c, room, wet: outer[t]! });
    if (outer[t]) { beam(a, b, true); beam(b, c, true); beam(c, a, true); }
  }));
  for (const { joints, wound } of shapes) {
    for (const [a, b, c] of wound) { beam(a, b, false); beam(b, c, false); beam(c, a, false); }
    beam(joints[0]!, joints[7]!, false);
    beam(joints[3]!, joints[4]!, false);
  }
  return { nodes, mass, beams, floats: { level, rooms, panels } };
}
