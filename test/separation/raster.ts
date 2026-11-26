/**
 * Purpose: plan 010, phase 10.4. A small software rasteriser for the separation test family: the drawn triangles
 * (the same f32 corners the shader path gives, `shadeVertexF32` over the lerped node texture) are drawn
 * orthographically, side-on and from an oblique view, to a 640 x 320 mask, next to a truth mask made from the
 * rest triangles moved by their piece's rigid fit (the oracle of 10.0). The long-face detector compares them.
 * Value: a face drawn across the gap shows up as pixels where the truth has none, whatever the binding says, and
 * the result is a picture the owner can look at (PNGs written with Node's `zlib`, no dependencies).
 *
 * Choices (logged in the engineering record):
 * - Truth holds the one-piece rest triangles only: a triangle whose rest corners lie in two pieces is the
 *   surface only the cut exposes, so no piece owns it and it is not part of any piece's silhouette. The drawn
 *   mesh hides exactly those, so the two masks agree up to the elastic strain of the pieces.
 * - The detector looks at three things: drawn pixels in the screen columns between two pieces' truth masks
 *   (the gap columns, shrunk one pixel a side), the XOR of the whole image, and drawn components that touch the
 *   truth of two pieces. The gap columns and components exist only once the pieces have parted on screen.
 */

import { deflateSync } from 'node:zlib';
import { lerpPositions } from '../../src/render3d.ts';
import { NODE_TEXTURE_WIDTH, nodeTextureRows, packNodeTexture, shadeVertexF32 } from '../../src/skin.ts';
import type { Frame } from './invariants.ts';
import { applyFit, fitRigid } from './oracle.ts';
import { nodePieces, pieceAtX, pieceCount, type Scenario } from './scenarios.ts';

export const WIDTH = 640;
export const HEIGHT = 320;

export interface View {
  readonly name: 'side' | 'oblique';
  /** Turn about the vertical axis, then tilt toward the viewer, in radians. */
  readonly yaw: number;
  readonly pitch: number;
}

export const SIDE: View = { name: 'side', yaw: 0, pitch: 0 };
/** From above and a little to the side, so the top faces and the cut's far side show. */
export const OBLIQUE: View = { name: 'oblique', yaw: 0.2, pitch: 0.6 };

/** Maps world points to pixels: one uniform scale and an offset, y up on the screen. */
export interface Window {
  readonly scale: number;
  readonly cx: number;
  readonly cy: number;
}

export interface Projected {
  /** Screen position in pixels (x right, y down) and depth, one triple per drawn vertex. */
  readonly xy: Float64Array;
}

/** World to view space: rotate about y by `yaw`, then about x by `pitch`; the view looks along -z. */
function toView(v: View, x: number, y: number, z: number, out: Float64Array | number[], o = 0): void {
  const cy = Math.cos(v.yaw);
  const sy = Math.sin(v.yaw);
  const cp = Math.cos(v.pitch);
  const sp = Math.sin(v.pitch);
  const x1 = cy * x + sy * z;
  const z1 = -sy * x + cy * z;
  out[o] = x1;
  out[o + 1] = cp * y - sp * z1;
  out[o + 2] = sp * y + cp * z1;
}

/** What the page draws: shader corners (f32) of every vertex at a lerp alpha, three numbers each. */
export function drawnCorners(f: Frame, alpha: number): Float64Array {
  const { attr } = f.mesh;
  const nodeCount = f.positions.length / 3;
  const vertexCount = attr.nodes.length / 4;
  const drawn = new Float32Array(nodeCount * 3);
  lerpPositions(f.prev, f.positions, alpha, drawn);
  const tex = new Float32Array(NODE_TEXTURE_WIDTH * nodeTextureRows(nodeCount) * 4);
  packNodeTexture(drawn, tex);
  const corner = new Float64Array(vertexCount * 3);
  const out = new Float64Array(6);
  for (let v = 0; v < vertexCount; v++) {
    shadeVertexF32(tex, attr, v, out);
    corner[v * 3] = out[0]!;
    corner[v * 3 + 1] = out[1]!;
    corner[v * 3 + 2] = out[2]!;
  }
  return corner;
}

/** The truth triangles of a frame: world corners (nine numbers each) and the piece that owns each. */
export interface Truth {
  readonly corners: Float64Array;
  readonly piece: Int32Array;
  readonly pieces: number;
}

export function truthTriangles(s: Scenario, f: Frame, alpha: number): Truth {
  const { indices, restPositions } = f.mesh;
  const l = s.lattice;
  const nodeCount = f.positions.length / 3;
  const exact = new Float64Array(nodeCount * 3);
  lerpPositions(f.prev, f.positions, alpha, exact);
  const pieces = f.step >= s.cutStep ? pieceCount(s) : 1;
  const ofNode = nodePieces(s, f.step);
  const fits = [];
  for (let p = 0; p < pieces; p++) {
    const nodes: number[] = [];
    for (let n = 0; n < ofNode.length; n++) if (ofNode[n] === p) nodes.push(n);
    fits.push(fitRigid(l.rest, exact, nodes));
  }
  const tris = indices.length / 3;
  const corners: number[] = [];
  const piece: number[] = [];
  const o = [0, 0, 0];
  for (let t = 0; t < tris; t++) {
    const ps = [0, 1, 2].map((j) => pieceAtX(s, restPositions[indices[t * 3 + j]! * 3]!, f.step));
    if (ps[0] !== ps[1] || ps[0] !== ps[2]) continue;
    for (let j = 0; j < 3; j++) {
      const v = indices[t * 3 + j]!;
      applyFit(fits[ps[0]!]!, restPositions[v * 3]!, restPositions[v * 3 + 1]!, restPositions[v * 3 + 2]!, o);
      corners.push(o[0]!, o[1]!, o[2]!);
    }
    piece.push(ps[0]!);
  }
  return { corners: Float64Array.from(corners), piece: Int32Array.from(piece), pieces };
}

/** A window that holds every point with a margin, the same for every mask drawn with it. */
export function fitWindow(v: View, points: ArrayLike<number>, margin = 0.06): Window {
  const o = [0, 0, 0];
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let i = 0; i + 2 < points.length; i += 3) {
    toView(v, points[i]!, points[i + 1]!, points[i + 2]!, o);
    x0 = Math.min(x0, o[0]!);
    x1 = Math.max(x1, o[0]!);
    y0 = Math.min(y0, o[1]!);
    y1 = Math.max(y1, o[1]!);
  }
  const w = Math.max(x1 - x0, 1e-6) * (1 + 2 * margin);
  const h = Math.max(y1 - y0, 1e-6) * (1 + 2 * margin);
  return { scale: Math.min(WIDTH / w, HEIGHT / h), cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

/** Fills the pixels whose centres a triangle covers (either winding); `mask` gets `value`. */
function fillTriangle(mask: Uint8Array, v: View, win: Window, a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number, c: ArrayLike<number>, bc: number, value: number): void {
  const p = new Float64Array(9);
  toView(v, a[ao]!, a[ao + 1]!, a[ao + 2]!, p, 0);
  toView(v, b[bo]!, b[bo + 1]!, b[bo + 2]!, p, 3);
  toView(v, c[bc]!, c[bc + 1]!, c[bc + 2]!, p, 6);
  const sx = (x: number): number => WIDTH / 2 + (x - win.cx) * win.scale;
  const sy = (y: number): number => HEIGHT / 2 - (y - win.cy) * win.scale;
  const x0 = sx(p[0]!);
  const y0 = sy(p[1]!);
  const x1 = sx(p[3]!);
  const y1 = sy(p[4]!);
  const x2 = sx(p[6]!);
  const y2 = sy(p[7]!);
  if (!(Number.isFinite(x0 + y0 + x1 + y1 + x2 + y2))) return;
  const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (area === 0) return;
  const ix0 = Math.max(0, Math.floor(Math.min(x0, x1, x2) - 0.5));
  const ix1 = Math.min(WIDTH - 1, Math.ceil(Math.max(x0, x1, x2) - 0.5));
  const iy0 = Math.max(0, Math.floor(Math.min(y0, y1, y2) - 0.5));
  const iy1 = Math.min(HEIGHT - 1, Math.ceil(Math.max(y0, y1, y2) - 0.5));
  const s = area > 0 ? 1 : -1;
  for (let j = iy0; j <= iy1; j++) {
    const py = j + 0.5;
    for (let i = ix0; i <= ix1; i++) {
      const px = i + 0.5;
      const e0 = s * ((x1 - x0) * (py - y0) - (y1 - y0) * (px - x0));
      const e1 = s * ((x2 - x1) * (py - y1) - (y2 - y1) * (px - x1));
      const e2 = s * ((x0 - x2) * (py - y2) - (y0 - y2) * (px - x2));
      if (e0 >= 0 && e1 >= 0 && e2 >= 0) mask[j * WIDTH + i] = value;
    }
  }
}

/** The mask of the drawn mesh: one at every pixel a visible triangle covers (a collapsed one covers none). */
export function drawnMask(f: Frame, corners: Float64Array, v: View, win: Window): Uint8Array {
  const mask = new Uint8Array(WIDTH * HEIGHT);
  const { indices } = f.mesh;
  for (let t = 0; t < indices.length / 3; t++) fillTriangle(mask, v, win, corners, indices[t * 3]! * 3, corners, indices[t * 3 + 1]! * 3, corners, indices[t * 3 + 2]! * 3, 1);
  return mask;
}

/** The mask of the truth, and one per piece. */
export function truthMasks(truth: Truth, v: View, win: Window): { all: Uint8Array; pieces: Uint8Array[] } {
  const all = new Uint8Array(WIDTH * HEIGHT);
  const pieces = Array.from({ length: truth.pieces }, () => new Uint8Array(WIDTH * HEIGHT));
  for (let t = 0; t < truth.piece.length; t++) {
    fillTriangle(all, v, win, truth.corners, t * 9, truth.corners, t * 9 + 3, truth.corners, t * 9 + 6, 1);
    fillTriangle(pieces[truth.piece[t]!]!, v, win, truth.corners, t * 9, truth.corners, t * 9 + 3, truth.corners, t * 9 + 6, 1);
  }
  return { all, pieces };
}

export interface Detection {
  readonly drawnPixels: number;
  readonly truthPixels: number;
  /** Pixels set in exactly one of the two masks, as a fraction of the image. */
  readonly xor: number;
  readonly drawnOnly: number;
  readonly truthOnly: number;
  /** Screen column ranges (first, last) between adjacent pieces' truth, shrunk one pixel a side. */
  readonly gapColumns: readonly (readonly [number, number])[];
  /** Drawn pixels inside the gap columns (the truth has none there). */
  readonly gapPixels: number;
  /** Connected drawn components that touch the truth of two or more pieces. */
  readonly bridging: number;
  /** Pixels of the largest bridging component. */
  readonly bridgingPixels: number;
}

/** Labels 4-connected components of a mask; returns the label per pixel (0 for empty) and the count. */
function components(mask: Uint8Array): { label: Int32Array; count: number } {
  const label = new Int32Array(mask.length);
  let count = 0;
  const stack: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || label[i]) continue;
    count++;
    label[i] = count;
    stack.push(i);
    while (stack.length > 0) {
      const k = stack.pop()!;
      const x = k % WIDTH;
      const y = (k - x) / WIDTH;
      if (x > 0 && mask[k - 1] && !label[k - 1]) ((label[k - 1] = count), stack.push(k - 1));
      if (x < WIDTH - 1 && mask[k + 1] && !label[k + 1]) ((label[k + 1] = count), stack.push(k + 1));
      if (y > 0 && mask[k - WIDTH] && !label[k - WIDTH]) ((label[k - WIDTH] = count), stack.push(k - WIDTH));
      if (y < HEIGHT - 1 && mask[k + WIDTH] && !label[k + WIDTH]) ((label[k + WIDTH] = count), stack.push(k + WIDTH));
    }
  }
  return { label, count };
}

/** The long-face detector: drawn mask against truth masks. */
export function detect(drawn: Uint8Array, truth: { all: Uint8Array; pieces: Uint8Array[] }): Detection {
  let drawnPixels = 0;
  let truthPixels = 0;
  let drawnOnly = 0;
  let truthOnly = 0;
  for (let i = 0; i < drawn.length; i++) {
    if (drawn[i]) drawnPixels++;
    if (truth.all[i]) truthPixels++;
    if (drawn[i] && !truth.all[i]) drawnOnly++;
    if (!drawn[i] && truth.all[i]) truthOnly++;
  }
  // The columns each piece's truth reaches; adjacent pieces (by first column) with a free column between them have a gap.
  const span = truth.pieces.map((m) => {
    let lo = WIDTH;
    let hi = -1;
    for (let i = 0; i < m.length; i++)
      if (m[i]) {
        const x = i % WIDTH;
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
    return [lo, hi] as const;
  });
  const order = span.map((_, i) => i).filter((i) => span[i]![1] >= 0).sort((a, b) => span[a]![0] - span[b]![0]);
  const gapColumns: (readonly [number, number])[] = [];
  for (let k = 0; k + 1 < order.length; k++) {
    const lo = span[order[k]!]![1] + 2;
    const hi = span[order[k + 1]!]![0] - 2;
    if (hi >= lo) gapColumns.push([lo, hi]);
  }
  let gapPixels = 0;
  for (const [lo, hi] of gapColumns) for (let j = 0; j < HEIGHT; j++) for (let i = lo; i <= hi; i++) if (drawn[j * WIDTH + i]) gapPixels++;
  let bridging = 0;
  let bridgingPixels = 0;
  if (truth.pieces.length > 1) {
    const { label, count } = components(drawn);
    const size = new Int32Array(count + 1);
    const touched: Set<number>[] = Array.from({ length: count + 1 }, () => new Set<number>());
    for (let i = 0; i < label.length; i++) {
      const c = label[i]!;
      if (!c) continue;
      size[c]!++;
      for (let p = 0; p < truth.pieces.length; p++) if (truth.pieces[p]![i]) touched[c]!.add(p);
    }
    for (let c = 1; c <= count; c++)
      if (touched[c]!.size >= 2) {
        bridging++;
        bridgingPixels = Math.max(bridgingPixels, size[c]!);
      }
  }
  return { drawnPixels, truthPixels, xor: (drawnOnly + truthOnly) / (WIDTH * HEIGHT), drawnOnly, truthOnly, gapColumns, gapPixels, bridging, bridgingPixels };
}

export interface RenderResult {
  readonly view: View;
  readonly window: Window;
  readonly drawn: Uint8Array;
  readonly truth: { all: Uint8Array; pieces: Uint8Array[] };
  readonly detection: Detection;
}

/** Draws a frame in one view and runs the detector. `window` fixes the scale (default: fitted to the truth). */
export function render(s: Scenario, f: Frame, view: View, opts: { alpha?: number; window?: Window } = {}): RenderResult {
  const alpha = opts.alpha ?? 1;
  const truth = truthTriangles(s, f, alpha);
  const win = opts.window ?? fitWindow(view, truth.corners);
  const masks = truthMasks(truth, view, win);
  const drawn = drawnMask(f, drawnCorners(f, alpha), view, win);
  return { view, window: win, drawn, truth: masks, detection: detect(drawn, masks) };
}

/** The pass rule of the plan: nothing drawn in the gap columns, XOR at most 0.1% of the image, nothing bridging. */
export const XOR_LIMIT = 0.001;

export function detectorFailures(d: Detection): string[] {
  const out: string[] = [];
  if (d.gapPixels > 0) out.push(`${d.gapPixels} drawn pixels in the gap columns`);
  if (d.xor > XOR_LIMIT) out.push(`XOR ${(d.xor * 100).toFixed(3)}% of the image (drawn only ${d.drawnOnly}, truth only ${d.truthOnly})`);
  if (d.bridging > 0) out.push(`${d.bridging} drawn components bridge two pieces (largest ${d.bridgingPixels} px)`);
  return out;
}

// ---- PNG ------------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** An 8-bit RGB PNG from `rgb` (three bytes a pixel, row by row). */
export function encodePng(width: number, height: number, rgb: Uint8Array): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  head[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array(0))]);
}

/** The picture of one render: both masks light grey, drawn only red (the bug), truth only blue, background dark. */
export function renderPng(r: RenderResult): Buffer {
  const rgb = new Uint8Array(WIDTH * HEIGHT * 3);
  for (let i = 0; i < WIDTH * HEIGHT; i++) {
    const d = r.drawn[i]!;
    const t = r.truth.all[i]!;
    const c = d && t ? [200, 205, 212] : d ? [235, 60, 50] : t ? [60, 110, 235] : [24, 26, 30];
    rgb[i * 3] = c[0]!;
    rgb[i * 3 + 1] = c[1]!;
    rgb[i * 3 + 2] = c[2]!;
  }
  return encodePng(WIDTH, HEIGHT, rgb);
}
