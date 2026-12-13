/**
 * Purpose: the grid fin (plan 018, phase 18.5), the first custom part: a lattice paddle that stands
 * out from a tank wall on a mount patch the size of a hopper leg's, its diagonal grid open to the
 * air along the tank's axis. This file writes its skeleton as the data a CAD converter would; the
 * craft fixture holds the same data as text, and a test keeps the two equal.
 * Value: proves a part with no generator enters a craft file, joins like a generated part and flies.
 *
 * Frame (the leg's): the mount patch is in the plane x = 0 centred on the origin, outward is +x, the
 * tangent from the first mount point to the second is +z, up is +y. The paddle is four stations out
 * along +x, each six points (three across z, two in y); the faces across y carry the diamond grid.
 * Air: one declared station along y, the paddle's planform times an open-lattice drag coefficient,
 * so it drags as the rocket climbs or falls and makes no lift **[assumption]**: a real grid fin's
 * steering waits for a control surface on data.
 */

import type { CustomMember, CustomParams, CustomPoint } from './custom.ts';
import type { CraftFile, CraftPartSpec } from './craft-file.ts';
import type { V3 } from './part.ts';

/** The hopper leg's mount: the chord between two points of an 8-point ring of radius 1, and a quarter of the 2.5 m tank. */
export const GRID_FIN_MOUNT = { width: 0.7653668647301797, height: 0.625 } as const;
/** Paddle stations out from the wall, metres. */
const STATIONS = [0.2, 0.5, 0.8, 1.1] as const;
/** Half the paddle's depth along the air, metres. */
const HALF_DEPTH = 0.1;
/** Open-lattice drag coefficient of the paddle's planform **[assumption]**: about half a flat plate's. */
const LATTICE_CD = 0.6;

/** The grid fin's params, as a converter writes them: member area in m², point masses in kg. */
export function gridFinParams(memberArea = 0.00015, pointMass = 7, mountMass = 7): CustomParams {
  const w = GRID_FIN_MOUNT.width / 2;
  const h = GRID_FIN_MOUNT.height / 2;
  const points: CustomPoint[] = [];
  const add = (id: string, at: V3, mass: number): void => {
    points.push({ id, at, mass });
  };
  add('m0', [0, -h, -w], mountMass);
  add('m1', [0, -h, w], mountMass);
  add('m2', [0, h, w], mountMass);
  add('m3', [0, h, -w], mountMass);
  const zs = [-w, 0, w];
  const p = (k: number, side: 'lo' | 'hi', j: number): string => `s${k}${side}${j}`;
  for (const [k, x] of STATIONS.entries()) {
    for (const side of ['lo', 'hi'] as const) for (const [j, z] of zs.entries()) add(p(k, side, j), [x, side === 'lo' ? -HALF_DEPTH : HALF_DEPTH, z], pointMass);
  }

  const members: CustomMember[] = [];
  const m = (a: string, b: string): void => {
    members.push({ a, b, area: memberArea });
  };
  // The mount's own square and one diagonal.
  m('m0', 'm1');
  m('m1', 'm2');
  m('m2', 'm3');
  m('m3', 'm0');
  m('m0', 'm2');
  // The root adapter: each mount corner to its station-0 corner, across to the middle, and down the side.
  for (const [corner, side, j] of [['m0', 'lo', 0], ['m1', 'lo', 2], ['m2', 'hi', 2], ['m3', 'hi', 0]] as const) {
    m(corner, p(0, side, j));
    m(corner, p(0, side, 1));
    m(corner, p(0, side === 'lo' ? 'hi' : 'lo', j));
  }
  for (let k = 0; k < STATIONS.length; k++) {
    // The station's own frame: rows across z, posts across y, one diagonal in each cell.
    for (const side of ['lo', 'hi'] as const) {
      m(p(k, side, 0), p(k, side, 1));
      m(p(k, side, 1), p(k, side, 2));
    }
    for (let j = 0; j < 3; j++) m(p(k, 'lo', j), p(k, 'hi', j));
    m(p(k, 'lo', 0), p(k, 'hi', 1));
    m(p(k, 'lo', 1), p(k, 'hi', 2));
    if (k === STATIONS.length - 1) break;
    // To the next station: the six rails, the diamond grid on both faces, and one diagonal in each side and the middle.
    for (const side of ['lo', 'hi'] as const) {
      for (let j = 0; j < 3; j++) m(p(k, side, j), p(k + 1, side, j));
      m(p(k, side, 0), p(k + 1, side, 1));
      m(p(k, side, 1), p(k + 1, side, 0));
      m(p(k, side, 1), p(k + 1, side, 2));
      m(p(k, side, 2), p(k + 1, side, 1));
    }
    for (let j = 0; j < 3; j++) m(p(k, 'lo', j), p(k + 1, 'hi', j));
  }

  // Air through the grid: a station along y over the paddle, weighted on all its points.
  const paddle = points.filter((q) => q.id.startsWith('s'));
  const span = STATIONS[STATIONS.length - 1]! - STATIONS[0]!;
  const planform = span * GRID_FIN_MOUNT.width;
  const last = STATIONS.length - 1;
  return {
    material: 'aluminium',
    points,
    members,
    patches: [{ id: 'mount', points: ['m0', 'm1', 'm3', 'm2'] }],
    aero: [
      {
        kind: 'station',
        segment: 0,
        coef: [planform, LATTICE_CD, 0, span * 2 * HALF_DEPTH, 0],
        nodes: paddle.map((q) => ({ point: q.id, weight: 1 })),
        frame: [p(Math.floor(last / 2), 'lo', 1), p(Math.floor(last / 2), 'hi', 1)],
      },
    ],
  };
}

/** Where the four fins stand: the top bay of the hopper's tank, a quarter turn apart. */
export const GRID_FIN_PORTS = ['side-3-0', 'side-3-2', 'side-3-4', 'side-3-6'] as const;

/** The hopper with four grid fins on the top bay of its tank, `fin0` to `fin3` after its own parts. */
export function gridFinRocket(hopper: CraftFile): CraftFile {
  return {
    ...hopper,
    parts: [...hopper.parts, ...GRID_FIN_PORTS.map((_, k): CraftPartSpec => ({ id: `fin${k}`, type: 'custom', params: gridFinParams() }))],
    joins: [...hopper.joins, ...GRID_FIN_PORTS.map((port, k) => ({ child: `fin${k}`, childPort: 'mount', parent: hopper.root, parentPort: port, clock: 0 }))],
  };
}

// ---------------------------------------------------------------------------------------------
// Plan 023, phase 23.7: the grid fin that steers.
// ---------------------------------------------------------------------------------------------

/**
 * The grid fin as a control surface (23.7). The lattice turns on a radial shaft: a hinged panel
 * (`addControlPanel`) whose hinge runs out along the welded paddle's upper middle rail and whose
 * chord is the lattice depth along the air. Its strip's reference area is the lattice face (span by
 * width, the area the air passes through), not the panel's own.
 *
 * The coefficient table **[assumption, stated]**: published subsonic lattice-fin tests (Washington
 * and Miller, 1993, and later tunnel work) show a normal force that does not stall the way a planar
 * fin does, a low slope per face area, and a high axial drag. The core's strip law gives that shape
 * with aspect 1: slope 2πA / (2 + sqrt(4 + A²)) = 1.48 per radian (a third of a 6:1 wing's), and
 * past 14° its flat-plate branch `sin 2α` lies above the linear one, so the normal force keeps
 * rising to 45° (no stall in the fin's range). Profile drag 0.6 on the face, the paddle's earlier
 * open-lattice value (half a flat plate's). The numbers are stated, not digitised from a curve.
 */
export const GRID_FIN_ASPECT = 1;
export const GRID_FIN_CD0 = LATTICE_CD;

/** Point index in `gridFinParams().points` of station `k`'s point `j` (0..2 across z) on side `side`. */
export function gridFinPoint(k: number, side: 'lo' | 'hi', j: number): number {
  return 4 + 6 * k + (side === 'hi' ? 3 : 0) + j;
}

/** The shaft: the paddle's upper middle rail from the first station to the last, and a reference point off it. */
export const GRID_FIN_SHAFT = { hinge: [gridFinPoint(0, 'hi', 1), gridFinPoint(STATIONS.length - 1, 'hi', 1)], ref: gridFinPoint(0, 'lo', 1) } as const;

/** The lattice face the air passes through: the shaft's span by the mount's width, m². */
export const GRID_FIN_FACE = (STATIONS[STATIONS.length - 1]! - STATIONS[0]!) * GRID_FIN_MOUNT.width;

/**
 * The hopper with four grid-fin mounts (`gridFinRocket`) whose paddles carry no air of their own:
 * each is the welded housing of a turning fin added by `addControlPanel`, so no drag is counted twice.
 */
export function gridFinSteerRocket(hopper: CraftFile): CraftFile {
  const file = gridFinRocket(hopper);
  return { ...file, parts: file.parts.map((p) => (p.type === 'custom' ? { ...p, params: { ...(p.params as CustomParams), aero: [] } } : p)) };
}
