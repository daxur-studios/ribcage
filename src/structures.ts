import { buildVilla } from './villa.ts';
import { buildFort, openFort } from './fort.ts';
import type { Shard } from './split-solid.ts';
/** Structural solids in local metres, Y up. Solid IDs also index the render
 * pieces. A CAD generator can supply these dimensions and bearing relationships. */
export type Kind = 'villa' | 'hall' | 'stone' | 'timber' | 'fort';
export type Vec = [number, number, number];
export interface Member {
  role: 'pier' | 'post' | 'lintel' | 'roof' | 'block' | 'picket' | 'rail' | 'wall' | 'floor' | 'gable' | 'ridge' | 'chimney'
    | 'bastion' | 'tower' | 'arch' | 'gate' | 'parapet' | 'joist' | 'deck';
  /** Local X,Z corners in cube order (back pair then front pair). */
  footprint?: [number,number][];
  /** Width at the back and front of a chord through a round bastion. */
  widths?: [number, number];
  /** Permanently fixed geometry, excluded from fracture and gravity. */
  fixed?: boolean;
  /** A sound panel moves with its supports until their sockets tear. */
  fastened?: boolean;
  /** Optional bonded neighbours, independent of load-bearing supports. */
  seams?: number[];
  /** Elevation change from left to right along the lower and upper edges. */
  rises?: [number, number];
  /** Roof rise per metre in local X and Z. Apply the same shear to the
   * visible deck, collision corners and any pieces cut from the deck. */
  pitch?: [number, number];
  /** Rise along Z of a sloping seat beneath a level top. */
  basePitch?: number;
  /** Optional closed boundary, in member coordinates, shared by rendering and cuts. */
  solid?: Shard;
  taper?: [topWidth: number, axis: 0 | 2];
  /** Inward-facing jamb end at the opening, for recessed shading. */
  reveal?: [axis: 0 | 2, sign: number];
  finish?: 'sill' | 'window' | 'door';
  material: 'stone' | 'wood';
  center: Vec;
  size: Vec;
  weight: number;
  capacity: number;
  supports: number[];
  required: number;
}
export interface Structure {
  kind: Kind | 'tower';
  /** Optional cut budget per authored solid. One releases the whole section. */
  maxPieces?: number;
  parts: Member[];
  rows: Uint32Array;
  target: number;
}

export function structure(kind: Kind, openGate = false): Structure {
  const parts: Member[] = [];
  function add(role: Member['role'], center: Vec, size: Vec, weight: number, capacity: number,
    supports: number[] = [], required = Math.min(1, supports.length)) {
    const material = role === 'pier' || role === 'block' || role === 'wall' ? 'stone' : 'wood';
    return parts.push({role, material, center, size, weight, capacity, supports, required}) - 1;
  }
  let target = 0;
  if (kind === 'fort') {
    const fort = buildFort();
    parts.push(...fort.parts);
    target = fort.target;
  } else if (kind === 'villa') {
    const villa = buildVilla();
    parts.push(...villa.parts);
    target = villa.target;
  } else if (kind === 'hall') {
    const beams: number[] = [];
    for (const z of [1.65, -1.65]) {
      const posts = [-2.2, 2.2].map(x => {
        const base = add('pier', [x, .55, z], [1, 1.1, 1], 10, 86);
        return add('post', [x, 2.35, z], [.5, 2.5, .5], 3, 23, [base]);
      });
      if (z > 0) target = posts[0];
      beams.push(add('lintel', [0, 3.85, z], [5.35, .5, .55], 8, 46, posts));
    }
    for (const x of [-2.2, 2.2]) {
      add('block', [x, .48, 0], [.75, .96, 2.28], 9, 80);
    }
    add('block', [0, .48, -1.65], [3.36, .96, .78], 10, 84);
    // A roof strip spans both lintels. The pitched visual sits on a flat proxy.
    for (let i = -2; i <= 2; i++) add('roof', [i * 1.14, 4.33, 0], [1.14, .46, 4.66], 6, 26, beams, 2);
  } else if (kind === 'stone') {
    // Each course alternates full and half blocks. A partly supported block can bridge a gap.
    let previous: number[] = [];
    for (let row = 0; row < 5; row++) {
      const current: number[] = [];
      const shift = row % 2 * .5;
      for (let col = 0; col < 7 + shift; col++) {
        const l = Math.max(0, col - shift), r = Math.min(7, col + 1 - shift);
        const x = (l + r - 7) * 4 / 7, width = (r - l) * 8 / 7;
        const below = previous.filter(i => Math.abs(parts[i].center[0] - x) < (parts[i].size[0] + width) / 2 - .01);
        const id = add('block', [x, .8 * (row + .5), 0], [width, .8, .86], 7, 72, below);
        current.push(id);
        if (row === 2 && x === 0) target = id;
      }
      previous = current;
    }
  } else {
    for (let i = -6; i <= 6; i++) {
      const h = 3.65 + (i + 6) % 3 * .14;
      const id = add('picket', [i * 8 / 13, h / 2, 0], [8 / 13, h, .48], 5, 28);
      if (!i) target = id;
    }
    for (const x of [-2, 2]) for (const y of [.9, 2.9]) {
      add('rail', [x, y, -.4], [4, .34, .32], 3, 22, x < 0 ? [1, 5] : [7, 11]);
    }
  }
  const rows = new Uint32Array(parts.length * 8);
  parts.forEach((p, i) => rows.set([p.weight, p.capacity, p.required,
    (p.supports[0] ?? -1) + 1, (p.supports[1] ?? -1) + 1], i * 8));
  const model = {kind, parts, rows, target};
  return kind==='fort' && openGate ? openFort(model) : model;
}

export interface Site { x: number; z: number; turn: boolean; model: Structure }

/** Share four templates, including the support graphs. */
export function town(side = 32): Site[] {
  const villa = structure('villa');
  const hall = structure('hall'), stone = structure('stone'), timber = structure('timber');
  const sites: Site[] = [];
  const half = (side + 1) * 4;
  for (let z = 0; z < side; z++) for (let x = 0; x < side; x++) {
    sites.push({x: (x + 1) * 8 - half, z: (z + 1) * 8 - half, turn: false,
      model: (x + 3*z) % 8 === 0 ? hall : villa});
  }
  for (const sign of [-1, 1]) for (let i = 0; i <= side; i++) {
    const s = (i - side / 2) * 8;
    sites.push({x: s, z: half * sign, turn: false, model: i % 4 === 1 ? timber : stone});
    sites.push({x: half * sign, z: s, turn: true, model: i % 4 === 1 ? timber : stone});
  }
  return sites;
}
