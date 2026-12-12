/**
 * Purpose: the Three.js adapter of the debug view (plan 026, phase 26.2): draws the primitives the
 * core writes (`Core.writeDebug`, record layout in core/src/debug.rs) as one coloured line mesh,
 * with the effects rig's debug lines folded in as the host-side category `DEBUG.effects`.
 * Value: a game gets one switch board for what the physics sees: `setMask`, `update` once a frame
 * after the step, `dispose`. Off costs nothing (mask 0 hides the mesh and never reads the core), and
 * after warm-up an update allocates nothing here: the buffers are sized once, doubled when a frame
 * needs more, and drawn with a draw range. (It reads `Core.writeDebugView`, a view onto the core's buffer, valid only until the next core call, so
 * there is no copy and no per-frame allocation in the core wrapper either.)
 *
 * Imports Three.js, so it is not in the package entry (`src/index.ts`, which has no dependency); it
 * is the package's `@daxur-studios/ribcage/three` entry. `three` is an optional peer dependency.
 */

import { BufferAttribute, BufferGeometry, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, LineBasicMaterial, LineSegments, MeshBasicMaterial, SphereGeometry } from 'three';
import type { Scene } from 'three';
import { DEBUG, DEBUG_KIND, DEBUG_RECORD_F32 } from './core.ts';
import type { Core, HostPtr } from './core.ts';

/** What the adapter reads from: a world (`World` fits) or any pair of a core and a host pointer. */
export interface DebugEngine {
  readonly core: Pick<Core, 'writeDebugView'>;
  readonly host: HostPtr;
}

/** The effects rig's debug lines (`FxRig.debugLines`): six numbers a segment, world coordinates, a colour per vertex. */
export interface DebugLines {
  positions: ArrayLike<number>;
  colours: ArrayLike<number>;
}

export interface DebugViewOptions {
  /** Called each update while `DEBUG.effects` is on; return null for nothing. Typically `() => fx.debugLines(positions)`. */
  effects?: () => DebugLines | null;
  /**
   * Host-side contact lines for a host whose core runs elsewhere (a worker), called each update while `DEBUG.contacts` is on and
   * drawn after the core's own contacts. Unlike `effects`, the positions are already relative to the origin given to `update`
   * (as `contactLines(pairs, max, origin)` writes them). Return null for nothing.
   */
  contacts?: () => DebugLines | null;
  /** Line segments the buffers hold at creation; doubled when a frame needs more. Default 4096. */
  initialSegments?: number;
  /** Collider spheres the instance buffers hold at creation; doubled when a frame needs more. Default 1024. */
  initialSpheres?: number;
  /** Draw over the scene (no depth test). Default true. */
  overlay?: boolean;
}

export interface DebugView {
  /** The categories to draw: an OR of `DEBUG` bits. 0 hides everything and stops reading the core. */
  setMask(mask: number): void;
  /** Rebuilds the mesh for the current mask; call once per frame after the step. `origin` is the render origin of the frame's other reads. */
  update(origin?: readonly [number, number, number]): void;
  /** Removes the mesh from the scene and frees its geometry and material. */
  dispose(): void;
  /** The line mesh (lines, circles, arrows), for layers, ordering or tests. */
  readonly mesh: LineSegments;
  /** The collider spheres: one instanced wireframe sphere each. */
  readonly spheres: InstancedMesh;
  /** Spheres drawn by the last update. */
  readonly sphereCount: number;
  /** Line segments drawn by the last update. */
  readonly segments: number;
  /** Segments the buffers hold now (grows by doubling). */
  readonly capacity: number;
}

/** Segments of a drawn circle. */
export const DEBUG_CIRCLE_SEGMENTS = 16;
/** Width and height segments of the instanced wireframe sphere. */
export const DEBUG_SPHERE_WIDTH = 8;
export const DEBUG_SPHERE_HEIGHT = 6;
/** Head barbs of an arrow (each a segment from the tip back to the head ring). */
export const DEBUG_ARROW_BARBS = 4;
/** Arrow head length as a share of the arrow, capped at `DEBUG_ARROW_HEAD_MAX` metres. */
export const DEBUG_ARROW_HEAD = 0.2;
export const DEBUG_ARROW_HEAD_MAX = 0.1;

const RGB = {
  colliderFlagged: [0.3, 0.95, 0.3],
  colliderOther: [0.2, 0.5, 0.25],
  contactDeep: [1, 0.15, 0.1],
  contactNear: [1, 0.8, 0.2],
  craftPair: [1, 0.3, 0.9],
  jointAxis: [0.2, 0.8, 1],
  jointArm: [0.45, 0.5, 1],
  jointLimit: [1, 0.6, 0.1],
  jointTravel: [0.6, 1, 1],
  sleepAwake: [1, 0.85, 0.2],
  sleepRigid: [0.3, 0.6, 1],
  sleepParked: [0.65, 0.65, 0.75],
  forceApplied: [1, 0.5, 0.1],
  forceEnv: [0.3, 0.7, 1],
  forceWeight: [0.8, 0.3, 1],
  gravity: [1, 0.2, 0.6],
  up: [0.5, 1, 0.5],
  groundPatch: [0.65, 0.5, 0.3],
} as const;

const GOLDEN = 0.6180339887;

function ring(n: number): { cos: Float32Array; sin: Float32Array } {
  const cos = new Float32Array(n + 1);
  const sin = new Float32Array(n + 1);
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    cos[i] = Math.cos(a);
    sin[i] = Math.sin(a);
  }
  return { cos, sin };
}
const CIRCLE_RING = ring(DEBUG_CIRCLE_SEGMENTS);

export function createDebugView(scene: Scene, engine: DebugEngine, options: DebugViewOptions = {}): DebugView {
  let cap = Math.max(64, options.initialSegments ?? 4096); // segments
  let pos = new Float32Array(cap * 6);
  let col = new Float32Array(cap * 6);
  const geometry = new BufferGeometry();
  let posAttr = new BufferAttribute(pos, 3).setUsage(DynamicDrawUsage);
  let colAttr = new BufferAttribute(col, 3).setUsage(DynamicDrawUsage);
  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('color', colAttr);
  geometry.setDrawRange(0, 0);
  const overlay = options.overlay ?? true;
  const material = new LineBasicMaterial({ vertexColors: true, depthTest: !overlay, transparent: overlay });
  const mesh = new LineSegments(geometry, material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  if (overlay) mesh.renderOrder = 999;
  scene.add(mesh);

  // Spheres: one instanced wireframe sphere each; the matrix is written straight into the
  // instance array (uniform scale = radius, translation = centre), the colour into instanceColor.
  let sphereCap = Math.max(4, options.initialSpheres ?? 1024);
  const sphereGeometry = new SphereGeometry(1, DEBUG_SPHERE_WIDTH, DEBUG_SPHERE_HEIGHT);
  const sphereMaterial = new MeshBasicMaterial({ wireframe: true, depthTest: !overlay, transparent: overlay });
  const spheres = new InstancedMesh(sphereGeometry, sphereMaterial, sphereCap);
  spheres.instanceMatrix.setUsage(DynamicDrawUsage);
  spheres.instanceColor = new InstancedBufferAttribute(new Float32Array(sphereCap * 3), 3).setUsage(DynamicDrawUsage);
  spheres.count = 0;
  spheres.frustumCulled = false;
  spheres.visible = false;
  if (overlay) spheres.renderOrder = 999;
  scene.add(spheres);
  let ns = 0; // spheres written this update

  const growSpheres = (): void => {
    sphereCap *= 2;
    const m = new Float32Array(sphereCap * 16);
    const c = new Float32Array(sphereCap * 3);
    m.set((spheres.instanceMatrix.array as Float32Array).subarray(0, ns * 16));
    c.set((spheres.instanceColor!.array as Float32Array).subarray(0, ns * 3));
    spheres.instanceMatrix = new InstancedBufferAttribute(m, 16).setUsage(DynamicDrawUsage);
    spheres.instanceColor = new InstancedBufferAttribute(c, 3).setUsage(DynamicDrawUsage);
  };

  const sphere = (x: number, y: number, z: number, rad: number, r: number, g: number, b: number): void => {
    if (ns >= sphereCap) growSpheres();
    const m = spheres.instanceMatrix.array as Float32Array;
    const o = ns * 16;
    m[o] = rad; m[o + 1] = 0; m[o + 2] = 0; m[o + 3] = 0;
    m[o + 4] = 0; m[o + 5] = rad; m[o + 6] = 0; m[o + 7] = 0;
    m[o + 8] = 0; m[o + 9] = 0; m[o + 10] = rad; m[o + 11] = 0;
    m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
    const c = spheres.instanceColor!.array as Float32Array;
    c[ns * 3] = r; c[ns * 3 + 1] = g; c[ns * 3 + 2] = b;
    ns++;
  };

  let mask = 0;
  let coreWasOn = false;
  let n = 0; // segments written this update
  let disposed = false;

  const grow = (): void => {
    cap *= 2;
    const p = new Float32Array(cap * 6);
    const c = new Float32Array(cap * 6);
    p.set(pos.subarray(0, n * 6));
    c.set(col.subarray(0, n * 6));
    pos = p;
    col = c;
    posAttr = new BufferAttribute(pos, 3).setUsage(DynamicDrawUsage);
    colAttr = new BufferAttribute(col, 3).setUsage(DynamicDrawUsage);
    geometry.setAttribute('position', posAttr);
    geometry.setAttribute('color', colAttr);
  };

  const seg = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number, g: number, b: number): void => {
    if (n >= cap) grow();
    const o = n * 6;
    pos[o] = ax;
    pos[o + 1] = ay;
    pos[o + 2] = az;
    pos[o + 3] = bx;
    pos[o + 4] = by;
    pos[o + 5] = bz;
    col[o] = r;
    col[o + 1] = g;
    col[o + 2] = b;
    col[o + 3] = r;
    col[o + 4] = g;
    col[o + 5] = b;
    n++;
  };

  /** A polyline circle round (cx,cy,cz) in the plane of unit u and v. */
  const circle = (t: { cos: Float32Array; sin: Float32Array }, segs: number, cx: number, cy: number, cz: number, ux: number, uy: number, uz: number, vx: number, vy: number, vz: number, rad: number, r: number, g: number, b: number): void => {
    let px = cx + rad * ux;
    let py = cy + rad * uy;
    let pz = cz + rad * uz;
    for (let i = 1; i <= segs; i++) {
      const c = t.cos[i]! * rad;
      const s = t.sin[i]! * rad;
      const qx = cx + c * ux + s * vx;
      const qy = cy + c * uy + s * vy;
      const qz = cz + c * uz + s * vz;
      seg(px, py, pz, qx, qy, qz, r, g, b);
      px = qx;
      py = qy;
      pz = qz;
    }
  };

  const arrow = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number, g: number, b: number): void => {
    seg(ax, ay, az, bx, by, bz, r, g, b);
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return;
    const head = Math.min(DEBUG_ARROW_HEAD * len, DEBUG_ARROW_HEAD_MAX);
    const ix = dx / len;
    const iy = dy / len;
    const iz = dz / len;
    // Any unit vector across the arrow: cross with the axis it is least aligned with.
    let ux: number, uy: number, uz: number;
    if (Math.abs(ix) <= Math.abs(iy) && Math.abs(ix) <= Math.abs(iz)) {
      ux = 0;
      uy = -iz;
      uz = iy;
    } else if (Math.abs(iy) <= Math.abs(iz)) {
      ux = iz;
      uy = 0;
      uz = -ix;
    } else {
      ux = -iy;
      uy = ix;
      uz = 0;
    }
    const ul = Math.hypot(ux, uy, uz);
    ux /= ul;
    uy /= ul;
    uz /= ul;
    const vx = iy * uz - iz * uy;
    const vy = iz * ux - ix * uz;
    const vz = ix * uy - iy * ux;
    const back = head * 2; // barbs go back twice the head's half-width
    const bxx = bx - ix * back;
    const byy = by - iy * back;
    const bzz = bz - iz * back;
    // Four barbs: along +u, -u, +v, -v.
    seg(bx, by, bz, bxx + ux * head, byy + uy * head, bzz + uz * head, r, g, b);
    seg(bx, by, bz, bxx - ux * head, byy - uy * head, bzz - uz * head, r, g, b);
    seg(bx, by, bz, bxx + vx * head, byy + vy * head, bzz + vz * head, r, g, b);
    seg(bx, by, bz, bxx - vx * head, byy - vy * head, bzz - vz * head, r, g, b);
  };

  /** Writes the colour of a record into the scratch, as three numbers; no allocation. */
  const rgb = [0, 0, 0];
  const set = (c: readonly number[], k = 1): void => {
    rgb[0] = c[0]! * k;
    rgb[1] = c[1]! * k;
    rgb[2] = c[2]! * k;
  };
  const hue = (h: number): void => {
    // HSV with s = 0.7, v = 1.
    const f = (h - Math.floor(h)) * 6;
    const i = Math.floor(f);
    const x = f - i;
    const q = 1 - 0.7 * x;
    const t = 1 - 0.7 * (1 - x);
    const p = 0.3;
    switch (i) {
      case 0: rgb[0] = 1; rgb[1] = t; rgb[2] = p; break;
      case 1: rgb[0] = q; rgb[1] = 1; rgb[2] = p; break;
      case 2: rgb[0] = p; rgb[1] = 1; rgb[2] = t; break;
      case 3: rgb[0] = p; rgb[1] = q; rgb[2] = 1; break;
      case 4: rgb[0] = t; rgb[1] = p; rgb[2] = 1; break;
      default: rgb[0] = 1; rgb[1] = p; rgb[2] = q; break;
    }
  };
  const colourOf = (cat: number, sub: number, value: number): void => {
    switch (cat) {
      case 0: set(value > 0 ? RGB.colliderFlagged : RGB.colliderOther); break;
      case 1: set(sub === 3 ? RGB.craftPair : value > 0 ? RGB.contactDeep : RGB.contactNear); break;
      case 2: set(sub >= 14 ? RGB.jointTravel : sub >= 12 ? RGB.jointLimit : sub >= 10 ? RGB.jointArm : RGB.jointAxis); break;
      case 3: set(value >= 2 ? RGB.sleepParked : value >= 1 ? RGB.sleepRigid : RGB.sleepAwake); break;
      case 4: hue(value * GOLDEN); break;
      case 5: set(sub === 2 ? RGB.forceWeight : sub === 1 ? RGB.forceEnv : RGB.forceApplied); break;
      case 6: set(sub === 1 ? RGB.up : RGB.gravity); break;
      default: set(RGB.groundPatch); break;
    }
  };

  const drawRecords = (rec: Float32Array): void => {
    // The core already took the origin off the points.
    for (let k = 0; k + DEBUG_RECORD_F32 <= rec.length; k += DEBUG_RECORD_F32) {
      const kind = rec[k]!;
      const cat = rec[k + 1]!;
      const ax = rec[k + 2]!, ay = rec[k + 3]!, az = rec[k + 4]!;
      colourOf(cat, rec[k + 11]!, rec[k + 9]!);
      const r = rgb[0]!, g = rgb[1]!, b = rgb[2]!;
      switch (kind) {
        case DEBUG_KIND.line:
          seg(ax, ay, az, rec[k + 5]!, rec[k + 6]!, rec[k + 7]!, r, g, b);
          break;
        case DEBUG_KIND.arrow:
          arrow(ax, ay, az, rec[k + 5]!, rec[k + 6]!, rec[k + 7]!, r, g, b);
          break;
        case DEBUG_KIND.sphere:
          sphere(ax, ay, az, rec[k + 8]!, r, g, b);
          break;
        case DEBUG_KIND.circle: {
          // b is the unit axis; build two unit vectors across it.
          const nx = rec[k + 5]!, ny = rec[k + 6]!, nz = rec[k + 7]!;
          let ux: number, uy: number, uz: number;
          if (Math.abs(nx) <= Math.abs(ny) && Math.abs(nx) <= Math.abs(nz)) { ux = 0; uy = -nz; uz = ny; }
          else if (Math.abs(ny) <= Math.abs(nz)) { ux = nz; uy = 0; uz = -nx; }
          else { ux = -ny; uy = nx; uz = 0; }
          const ul = Math.hypot(ux, uy, uz) || 1;
          ux /= ul; uy /= ul; uz /= ul;
          const vx = ny * uz - nz * uy;
          const vy = nz * ux - nx * uz;
          const vz = nx * uy - ny * ux;
          circle(CIRCLE_RING, DEBUG_CIRCLE_SEGMENTS, ax, ay, az, ux, uy, uz, vx, vy, vz, rec[k + 8]!, r, g, b);
          break;
        }
        default:
          break;
      }
    }
  };

  /** Segments from a host-side source, six numbers each (world coordinates less `ox, oy, oz`), each vertex keeping its own colour. */
  const drawHostLines = (lines: DebugLines | null, ox: number, oy: number, oz: number): void => {
    if (lines === null) return;
    const p = lines.positions;
    const c = lines.colours;
    const count = Math.floor(p.length / 6);
    for (let i = 0; i < count; i++) {
      const o = i * 6;
      seg(p[o]! - ox, p[o + 1]! - oy, p[o + 2]! - oz, p[o + 3]! - ox, p[o + 4]! - oy, p[o + 5]! - oz, c[o]!, c[o + 1]!, c[o + 2]!);
      // Each vertex keeps its own colour.
      const w = (n - 1) * 6;
      col[w + 3] = c[o + 3]!;
      col[w + 4] = c[o + 4]!;
      col[w + 5] = c[o + 5]!;
    }
  };

  const ZERO: readonly [number, number, number] = [0, 0, 0];

  return {
    setMask(m: number): void {
      mask = m >>> 0;
    },
    update(origin: readonly [number, number, number] = ZERO): void {
      if (disposed) return;
      const coreMask = mask & DEBUG.core;
      if (mask === 0) {
        if (coreWasOn) {
          engine.core.writeDebugView(engine.host, 0); // once, so the core stops keeping forces
          coreWasOn = false;
        }
        n = 0;
        ns = 0;
        geometry.setDrawRange(0, 0);
        mesh.visible = false;
        spheres.count = 0;
        spheres.visible = false;
        return;
      }
      n = 0;
      ns = 0;
      if (coreMask !== 0) {
        coreWasOn = true;
        drawRecords(engine.core.writeDebugView(engine.host, coreMask, origin));
      } else if (coreWasOn) {
        engine.core.writeDebugView(engine.host, 0);
        coreWasOn = false;
      }
      if ((mask & DEBUG.contacts) !== 0 && options.contacts) drawHostLines(options.contacts(), 0, 0, 0);
      if ((mask & DEBUG.effects) !== 0 && options.effects) drawHostLines(options.effects(), origin[0], origin[1], origin[2]);
      posAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      geometry.setDrawRange(0, n * 2);
      mesh.visible = n > 0;
      spheres.count = ns;
      spheres.instanceMatrix.needsUpdate = true;
      spheres.instanceColor!.needsUpdate = true;
      spheres.visible = ns > 0;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      scene.remove(mesh);
      scene.remove(spheres);
      geometry.dispose();
      material.dispose();
      spheres.dispose();
      sphereGeometry.dispose();
      sphereMaterial.dispose();
    },
    mesh,
    spheres,
    get sphereCount(): number {
      return ns;
    },
    get segments(): number {
      return n;
    },
    get capacity(): number {
      return cap;
    },
  };
}
