/**
 * Purpose: height-map terrains for the milestone 3 scenes, built with arithmetic only, and the
 * commands that load one into a world.
 * Value: `+ - * /` and `sqrt` give the same bits in every engine, so the same terrain (and so the
 * same recording) comes out in Node, a browser and the native core; there is no `sin`, `cos` or
 * `Math.pow` here on purpose.
 *
 * A terrain is the grid the core takes (`terrain::Terrain` in core/src/terrain.rs): `nx` by `nz`
 * points `cell` metres apart from `(x0, z0)`, heights `heights[i + j * nx]`, two triangles per
 * cell split from `(i, j)` to `(i + 1, j + 1)`. `heightAt` reads it the same way the core does,
 * so a test can ask where the ground is.
 */

import { MAX_TERRAIN_GRID, type CommandBatch } from './commands.ts';

export interface Terrain {
  nx: number;
  nz: number;
  x0: number;
  z0: number;
  cell: number;
  friction: number;
  heights: Float64Array;
}

/** Dry rock or concrete (ER 003: the default coefficient). */
export const DEFAULT_FRICTION = 0.8;

/** A flat terrain at height zero. */
export function flatTerrain(nx: number, nz: number, x0: number, z0: number, cell: number, friction = DEFAULT_FRICTION): Terrain {
  if (nx < 2 || nz < 2 || nx > MAX_TERRAIN_GRID || nz > MAX_TERRAIN_GRID) throw new Error(`terrain grid ${nx} by ${nz} is not 2..${MAX_TERRAIN_GRID}`);
  return { nx, nz, x0, z0, cell, friction, heights: new Float64Array(nx * nz) };
}

/** Appends the commands that set this terrain: the grid, then every height. */
export function compileTerrain(batch: CommandBatch, t: Terrain): void {
  batch.setTerrain(t.nx, t.nz, t.x0, t.z0, t.cell, t.friction);
  batch.allTerrainHeights(t.heights);
}

/**
 * Ground height at `(x, z)`, by the core's rule: the triangle under the point, exact, and the
 * edge heights continuing flat past the grid.
 */
export function heightAt(t: Terrain, x: number, z: number): number {
  const last = [t.nx - 1, t.nz - 1];
  const axis = (coord: number, origin: number, points: number): { cell: number; frac: number } => {
    let u = (coord - origin) / t.cell;
    if (!(u >= 0)) u = 0;
    else if (u > points) u = points;
    let i = Math.floor(u);
    if (i > points - 1) i = points - 1;
    return { cell: i, frac: u - i };
  };
  const ax = axis(x, t.x0, last[0]!);
  const az = axis(z, t.z0, last[1]!);
  const at = (i: number, j: number): number => t.heights[i + j * t.nx]!;
  const { cell: i, frac: fx } = ax;
  const { cell: j, frac: fz } = az;
  const h00 = at(i, j);
  const h10 = at(i + 1, j);
  const h01 = at(i, j + 1);
  const h11 = at(i + 1, j + 1);
  return fx >= fz ? h00 + fx * (h10 - h00) + fz * (h11 - h10) : h00 + fx * (h11 - h01) + fz * (h01 - h00);
}

/** A round hill: height `h` at `(cx, cz)`, falling smoothly to zero at distance `r` and beyond. */
export function bump(x: number, z: number, cx: number, cz: number, r: number, h: number): number {
  const d2 = ((x - cx) * (x - cx) + (z - cz) * (z - cz)) / (r * r);
  if (d2 >= 1) return 0;
  const s = 1 - d2;
  return h * s * s;
}

/** 0 at `t <= 0`, 1 at `t >= 1`, the cubic smoothstep between (flat at both ends). */
export function smoothstep(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

function fill(t: Terrain, f: (x: number, z: number) => number): Terrain {
  for (let j = 0; j < t.nz; j++) {
    for (let i = 0; i < t.nx; i++) t.heights[i + j * t.nx] = f(t.x0 + i * t.cell, t.z0 + j * t.cell);
  }
  return t;
}

/** Half the side, in metres, of the dead-flat square at the middle of the plain. */
export const PLAIN_FLAT_HALF = 4;

/**
 * A plain for the tower: 41 by 41 points, 1 m apart, from -20 to 20 on both axes. Flat at height
 * zero within `PLAIN_FLAT_HALF` of the origin, gently bumpy beyond (a few hills up to 0.8 m).
 */
export function plainTerrain(): Terrain {
  const hills: [number, number, number, number][] = [
    [11, 4, 5, 0.6],
    [-10, -9, 6, 0.8],
    [4, -13, 5, 0.5],
    [-12, 10, 5, 0.7],
    [14, -12, 4, 0.4],
  ];
  return fill(flatTerrain(41, 41, -20, -20, 1), (x, z) => {
    let h = 0;
    for (const [cx, cz, r, hh] of hills) h += bump(x, z, cx, cz, r, hh);
    return h;
  });
}

/** Where the valley's two ledges end and its sides start, along x. Both ledges are at height zero. */
export const VALLEY_LEDGE_LEFT = 2;
export const VALLEY_LEDGE_RIGHT = 22;
/** Width of each side slope and depth of the valley floor, in metres. */
export const VALLEY_SLOPE = 6;
export const VALLEY_DEPTH = 5;

/**
 * A valley for the bridge: 61 by 31 points, 1 m apart, from `x = -12` to 48 and `z = -15` to 15.
 * Two flat ledges at height zero (`x <= 2` and `x >= 22`, over the whole width), smooth sides
 * `VALLEY_SLOPE` wide down to a floor `VALLEY_DEPTH` below, with a few bumps on the floor.
 */
export function valleyTerrain(): Terrain {
  const floorBumps: [number, number, number, number][] = [
    [11, -3, 3, 0.5],
    [13.5, 4, 3.5, 0.7],
    [9.5, 7, 3, 0.4],
    [14.5, -8, 3, 0.5],
  ];
  return fill(flatTerrain(61, 31, -12, -15, 1), (x, z) => {
    const left = smoothstep((x - VALLEY_LEDGE_LEFT) / VALLEY_SLOPE);
    const right = smoothstep((VALLEY_LEDGE_RIGHT - x) / VALLEY_SLOPE);
    const floor = left < right ? left : right;
    let h = -VALLEY_DEPTH * floor;
    for (const [cx, cz, r, hh] of floorBumps) h += bump(x, z, cx, cz, r, hh);
    return h;
  });
}

/** Half the side, in metres, of the dead-flat landing pad at the middle of the landing field. */
export const LANDING_PAD_HALF = 6;
/** The rough area of the landing field: bumps are placed inside this box (x from, x to, z from, z to). */
export const ROUGH_AREA = { x0: 7.5, x1: 14.5, z0: -8, z1: 8 } as const;
/** How many bumps the rough area has. */
const ROUGH_BUMPS = 48;
/** Bump heights run from `ROUGH_HEIGHT_MIN` up by up to `ROUGH_HEIGHT_SPAN`, in metres. */
const ROUGH_HEIGHT_MIN = 0.05;
const ROUGH_HEIGHT_SPAN = 0.1;

/**
 * The landing field for the craft tests: 65 by 65 points, 0.5 m apart, from -16 to 16 on both
 * axes. Dead flat at height zero within `LANDING_PAD_HALF` of the origin (a square pad). Beside it,
 * inside `ROUGH_AREA`, `ROUGH_BUMPS` round bumps 0.05 to 0.15 m high and 1.6 to 3.2 m across (3 to 6 cells), put
 * where a small integer generator says (they overlap, so the ground reaches 0.3 m), so the same field comes out every time and a foot
 * touching down there meets a slope of any aspect.
 */
export function landingField(): Terrain {
  const bumps: [number, number, number, number][] = [];
  let seed = 20260;
  const next = (): number => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let k = 0; k < ROUGH_BUMPS; k++) {
    const x = ROUGH_AREA.x0 + (ROUGH_AREA.x1 - ROUGH_AREA.x0) * next();
    const z = ROUGH_AREA.z0 + (ROUGH_AREA.z1 - ROUGH_AREA.z0) * next();
    const r = 0.8 + 0.8 * next();
    const h = ROUGH_HEIGHT_MIN + ROUGH_HEIGHT_SPAN * next();
    bumps.push([x, z, r, h]);
  }
  return fill(flatTerrain(65, 65, -16, -16, 0.5), (x, z) => {
    let h = 0;
    for (const [cx, cz, r, hh] of bumps) h += bump(x, z, cx, cz, r, hh);
    return h;
  });
}

// ---- The planet's ground with height (plan 020, phase 20.4) -----------------------------------
//
// The TypeScript twin of core/src/planet_ground.rs: the same faces, gnomonic coordinates, curved
// surface and tangent plane, with the same operations in the same order, so a test can check it
// against the core bit for bit. See that file's docs for the rules; the names here follow it.

export type Vec3 = readonly [number, number, number];

/** Most vertices along a face side of the planet ground (n − 1 a power of two). */
export const PLANET_GRID_MAX = 129;
/** Vertices along one side of the fine patch. */
export const PLANET_PATCH_N = 128;
/** How far the patch window may reach in face coordinates on its anchor face. */
export const PLANET_PATCH_REACH = 1.25;

export interface PlanetPatch {
  face: number;
  u0: number;
  v0: number;
  du: number;
  /** `PLANET_PATCH_N²` radial heights, row after row along `u`. */
  heights: Float64Array;
}

export interface PlanetGround {
  friction: number;
  /** Vertices along a face side; 0 for the exact sphere. */
  n: number;
  /** `6 n²` radial heights above the ground radius (index `f·n² + i + j·n`). */
  heights: Float64Array;
  /** `6 (n − 1)²` material ids. */
  cellMaterial: Uint8Array;
  patch: PlanetPatch | null;
}

/** A planet ground of `n` by `n` vertices a face, every height zero, all rock. */
export function planetGround(n: number, friction = DEFAULT_FRICTION): PlanetGround {
  if (n !== 0 && !(n >= 2 && n <= PLANET_GRID_MAX && Number.isInteger(Math.log2(n - 1)))) throw new RangeError(`planet grid ${n} is not 0 or 2..129 with n − 1 a power of two`);
  return { friction, n, heights: new Float64Array(6 * n * n), cellMaterial: new Uint8Array(n === 0 ? 0 : 6 * (n - 1) * (n - 1)), patch: null };
}

/** Face `f`'s normal axis, its sign and its two tangent axes. */
export function faceAxes(f: number): [number, number, number, number] {
  const k = f >> 1;
  return [k, f % 2 === 0 ? 1 : -1, (k + 1) % 3, (k + 2) % 3];
}

/** The face a direction belongs to: the largest component, ties to the earlier face (+x, −x, +y, −y, +z, −z). */
export function faceOf(d: Vec3): number {
  const ax = Math.abs(d[0]);
  const ay = Math.abs(d[1]);
  const az = Math.abs(d[2]);
  if (ax >= ay && ax >= az) return d[0] >= 0 ? 0 : 1;
  if (ay >= az) return d[1] >= 0 ? 2 : 3;
  return d[2] >= 0 ? 4 : 5;
}

/** `d`'s gnomonic coordinates on face `f`, or null when `d` is not in front of it. */
export function faceUv(f: number, d: Vec3): [number, number] | null {
  const [k, s, a, b] = faceAxes(f);
  const n = s * d[k]!;
  return n > 0 ? [d[a]! / n, d[b]! / n] : null;
}

/** `w = s e_k + u e_a + v e_b` on face `f`. */
export function faceW(f: number, u: number, v: number): Vec3 {
  const [k, s, a, b] = faceAxes(f);
  const c = [0, 0, 0];
  c[k] = s;
  c[a] = u;
  c[b] = v;
  return [c[0]!, c[1]!, c[2]!];
}

/**
 * The core's grid lookup (`terrain::locate_grid`): height, the two slopes (zero along an axis the
 * point is past) and the cell's index, on any grid of heights.
 */
export function locateGrid(heights: ArrayLike<number>, nx: number, nz: number, x0: number, z0: number, cell: number, x: number, z: number): [number, number, number, number] {
  const axis = (coord: number, origin: number, points: number): [number, number, boolean] => {
    const last = points - 1;
    let t = (coord - origin) / cell;
    let outside = false;
    if (!(t >= 0)) {
      outside = t < 0;
      t = 0;
    } else if (t > last) {
      outside = true;
      t = last;
    }
    let i = Math.floor(t);
    if (i > last - 1) i = last - 1;
    return [i, t - i, outside];
  };
  const [i, fx, ox] = axis(x, x0, nx);
  const [j, fz, oz] = axis(z, z0, nz);
  const h = (i: number, j: number): number => heights[i + j * nx]!;
  const h00 = h(i, j);
  const h10 = h(i + 1, j);
  const h01 = h(i, j + 1);
  const h11 = h(i + 1, j + 1);
  const [dx, dz] = fx >= fz ? [h10 - h00, h11 - h10] : [h11 - h01, h01 - h00];
  const height = h00 + fx * dx + fz * dz;
  return [height, ox ? 0 : dx / cell, oz ? 0 : dz / cell, i + j * (nx - 1)];
}

function faceLocate(g: PlanetGround, f: number, u: number, v: number): [number, number, number, number] {
  if (g.n === 0) return [0, 0, 0, 0];
  const n = g.n;
  const [h, hu, hv, cell] = locateGrid(g.heights.subarray(f * n * n, (f + 1) * n * n), n, n, -1, -1, 2 / (n - 1), u, v);
  return [h, hu, hv, f * (n - 1) * (n - 1) + cell];
}

/** The face grids' height along `d` (the patch ignored) and the cell's material. */
export function planetBaseAt(g: PlanetGround, d: Vec3): [number, number] {
  const f = faceOf(d);
  const [u, v] = faceUv(f, d) ?? [0, 0];
  const [h, , , cell] = faceLocate(g, f, u, v);
  return [h, g.n === 0 ? 0 : g.cellMaterial[cell]!];
}

function patchLocate(p: PlanetPatch, d: Vec3): [number, number] | null {
  const uv = faceUv(p.face, d);
  if (uv === null) return null;
  const last = PLANET_PATCH_N - 1;
  const [u, v] = uv;
  return u >= p.u0 && u <= p.u0 + last * p.du && v >= p.v0 && v <= p.v0 + last * p.du ? uv : null;
}

/** The plane under a point, as the core's contacts read it. */
export interface GroundPlane {
  normal: Vec3;
  offset: number;
  material: number;
}

function tangent(centre: Vec3, radius: number, f: number, u: number, v: number, h: number, hu: number, hv: number, material: number): GroundPlane {
  const [, , a, b] = faceAxes(f);
  const w = faceW(f, u, v);
  const l = Math.sqrt(w[0] * w[0] + w[1] * w[1] + w[2] * w[2]);
  const dir = [w[0] / l, w[1] / l, w[2] / l];
  const rh = radius + h;
  const l3 = l * l * l;
  const qu = [0, 0, 0];
  const qv = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const ddu = (c === a ? 1 : 0) * (1 / l) - w[c]! * (u / l3);
    const ddv = (c === b ? 1 : 0) * (1 / l) - w[c]! * (v / l3);
    qu[c] = dir[c]! * hu + ddu * rh;
    qv[c] = dir[c]! * hv + ddv * rh;
  }
  let n = [qu[1]! * qv[2]! - qu[2]! * qv[1]!, qu[2]! * qv[0]! - qu[0]! * qv[2]!, qu[0]! * qv[1]! - qu[1]! * qv[0]!];
  const len = Math.sqrt(n[0]! * n[0]! + n[1]! * n[1]! + n[2]! * n[2]!);
  n = len > 0 ? [n[0]! / len, n[1]! / len, n[2]! / len] : dir;
  if (n[0]! * dir[0]! + n[1]! * dir[1]! + n[2]! * dir[2]! < 0) n = [n[0]! * -1, n[1]! * -1, n[2]! * -1];
  const ndir = n[0]! * dir[0]! + n[1]! * dir[1]! + n[2]! * dir[2]!;
  const offset = n[0]! * centre[0] + n[1]! * centre[1] + n[2]! * centre[2] + rh * ndir;
  return { normal: [n[0]!, n[1]!, n[2]!], offset, material };
}

/** The plane and material under `p` on a planet centred at `centre` with ground radius `radius`. */
export function planetSurfaceAt(g: PlanetGround, centre: Vec3, radius: number, p: Vec3): GroundPlane {
  const d: Vec3 = [p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]];
  if (g.patch !== null) {
    const uv = patchLocate(g.patch, d);
    if (uv !== null) {
      const pt = g.patch;
      const [h, hu, hv] = locateGrid(pt.heights, PLANET_PATCH_N, PLANET_PATCH_N, pt.u0, pt.v0, pt.du, uv[0], uv[1]);
      return tangent(centre, radius, pt.face, uv[0], uv[1], h, hu, hv, planetBaseAt(g, d)[1]);
    }
  }
  const f = faceOf(d);
  const uv = faceUv(f, d);
  if (uv === null) {
    return { normal: [0, 1, 0], offset: 0 * centre[0] + 1 * centre[1] + 0 * centre[2] + radius, material: 0 };
  }
  const [h, hu, hv, cell] = faceLocate(g, f, uv[0], uv[1]);
  return tangent(centre, radius, f, uv[0], uv[1], h, hu, hv, g.n === 0 ? 0 : g.cellMaterial[cell]!);
}

/** The ground's radial height along `d` from the centre (the patch's inside its window). */
export function planetHeightAlong(g: PlanetGround, d: Vec3): number {
  if (g.patch !== null) {
    const uv = patchLocate(g.patch, d);
    if (uv !== null) return locateGrid(g.patch.heights, PLANET_PATCH_N, PLANET_PATCH_N, g.patch.u0, g.patch.v0, g.patch.du, uv[0], uv[1])[0];
  }
  return planetBaseAt(g, d)[0];
}

/** Places a fresh patch sampled from the faces, as the core does on `CMD_SET_DEFORM_GRID`. */
export function placePlanetPatch(g: PlanetGround, face: number, u0: number, v0: number, du: number): PlanetPatch {
  const heights = new Float64Array(PLANET_PATCH_N * PLANET_PATCH_N);
  for (let j = 0; j < PLANET_PATCH_N; j++) {
    for (let i = 0; i < PLANET_PATCH_N; i++) heights[i + j * PLANET_PATCH_N] = planetBaseAt(g, faceW(face, u0 + i * du, v0 + j * du))[0];
  }
  g.patch = { face, u0, v0, du, heights };
  return g.patch;
}

/** Appends the commands that set this ground (with a planet already set): the grid, then every height. */
export function compilePlanetGround(batch: CommandBatch, g: PlanetGround): void {
  batch.setPlanetGround(g.friction, g.n);
  for (let i = 0; i < g.heights.length; i += 6) {
    batch.planetHeights(i, Array.from(g.heights.subarray(i, Math.min(i + 6, g.heights.length))));
  }
}

/** Flat landing zones: dead flat within this many metres of each face centre... */
export const PLANET_FLAT_RADIUS = 25;
/** ...and the hills at full height from this many metres. */
export const PLANET_HILLS_FROM = 60;

/**
 * Smooth hills for a planet of ground radius `radius` on an `n`-vertex grid, from a seed: 24 round
 * hills and hollows centred where a small integer generator says, each `(1 − d²/ρ²)²` in the chord
 * distance `d` from its centre, `ρ` 15% to 35% of the radius and up to 1.2% of the radius (at most
 * 40 m) high or deep. Dead flat (height zero) within `PLANET_FLAT_RADIUS` of each of the six face
 * centres (the six test places), rising by a smoothstep to full by `PLANET_HILLS_FROM`. Arithmetic
 * and `sqrt` only; a vertex shared by two faces has the same direction bits, so the same height.
 */
export function planetHills(n: number, radius: number, seed = 20204, friction = DEFAULT_FRICTION): PlanetGround {
  const g = planetGround(n, friction);
  let s = seed;
  const next = (): number => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
  const amp = 0.012 * radius < 40 ? 0.012 * radius : 40;
  const hills: [number, number, number, number, number][] = [];
  while (hills.length < 24) {
    const x = 2 * next() - 1;
    const y = 2 * next() - 1;
    const z = 2 * next() - 1;
    const l = Math.sqrt(x * x + y * y + z * z);
    const rho = radius * (0.15 + 0.2 * next());
    const h = amp * (2 * next() - 1);
    if (l > 0.1 && l <= 1) hills.push([x / l, y / l, z / l, rho, h]);
  }
  const centres: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const step = 2 / (n - 1);
  for (let f = 0; f < 6; f++) {
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const w = faceW(f, -1 + i * step, -1 + j * step);
        const l = Math.sqrt(w[0] * w[0] + w[1] * w[1] + w[2] * w[2]);
        const d = [w[0] / l, w[1] / l, w[2] / l];
        let h = 0;
        for (const [cx, cy, cz, rho, hh] of hills) {
          const dx = radius * (d[0]! - cx);
          const dy = radius * (d[1]! - cy);
          const dz = radius * (d[2]! - cz);
          const q = (dx * dx + dy * dy + dz * dz) / (rho * rho);
          if (q < 1) h += hh * (1 - q) * (1 - q);
        }
        let near = Infinity;
        for (const c of centres) {
          const dx = radius * (d[0]! - c[0]);
          const dy = radius * (d[1]! - c[1]);
          const dz = radius * (d[2]! - c[2]);
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (dist < near) near = dist;
        }
        g.heights[f * n * n + i + j * n] = h * smoothstep((near - PLANET_FLAT_RADIUS) / (PLANET_HILLS_FROM - PLANET_FLAT_RADIUS));
      }
    }
  }
  return g;
}
