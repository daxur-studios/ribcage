/**
 * Purpose: the render origin (plan 015, phase 15.6, ABI 31): the point in the world that the page
 * draws everything relative to, and the rule that picks it from the camera target.
 * Value: a 32-bit float holds a position to half its spacing, 1.2e-4 m at 2,048 m and 6 cm at
 * 1,000 km. Taking positions relative to a nearby origin in 64 bits before the cast keeps what is
 * drawn within 0.1 mm of the core for everything within 2,048 m of the origin, and within 1 mm out
 * to 25 km from it, however far the scene is from the world origin. The core's state and hashes
 * never see the origin; it lives only in the reads that cast to 32 bits.
 *
 * The rule (15.4, snap halved to 512 m in Plan 025's 25.2): zero while the camera target is within `RENDER_ORIGIN_SNAP` of the world origin
 * on every axis, else the target rounded to a multiple of `RENDER_ORIGIN_SNAP` on each axis. The
 * snap is a power of two, so every origin and every shift between two origins is exact in 64 and
 * in 32 bits, and near the world origin nothing changes from the plain cast. 512 m rather than
 * 1,024 m: the effect and skin kernels do several 32-bit operations on positions relative to the
 * origin and land near twice the cast's half-step, 1.1e-4 m at 1 km; at 512 m they stay under 0.1 mm
 * for everything near the camera target.
 */

export type Vec3 = readonly [number, number, number];

/** The snap of the render origin, m: a power of two, so origins and shifts are exact. */
export const RENDER_ORIGIN_SNAP = 512;

/** The world origin, as a render origin: what every read used before ABI 31. */
export const WORLD_ORIGIN: Vec3 = [0, 0, 0];

/**
 * The render origin for a camera target in world coordinates: zero while the target is within
 * `RENDER_ORIGIN_SNAP` of the world origin on every axis, otherwise the target rounded to the nearest
 * multiple of `RENDER_ORIGIN_SNAP` on each axis. A non-finite target keeps the world origin.
 */
export function renderOriginFor(target: Vec3): [number, number, number] {
  const [x, y, z] = target;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return [0, 0, 0];
  const s = RENDER_ORIGIN_SNAP;
  if (Math.abs(x) <= s && Math.abs(y) <= s && Math.abs(z) <= s) return [0, 0, 0];
  // `+ 0` turns a rounded -0 into 0, so an origin compares equal however it was reached.
  return [Math.round(x / s) * s + 0, Math.round(y / s) * s + 0, Math.round(z / s) * s + 0];
}

/** True when two origins are the same point. */
export function sameOrigin(a: Vec3, b: Vec3): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/**
 * World positions (three numbers per point) taken relative to `origin` in 64 bits, into `out` (a new
 * `Float64Array` when not given). The host's own 32-bit paths (contact lines, effect records, debug
 * lines) cast from this, never from the world positions.
 */
export function relativeTo(positions: ArrayLike<number>, origin: Vec3, out?: Float64Array): Float64Array {
  const o = out ?? new Float64Array(positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    o[i] = positions[i]! - origin[0];
    o[i + 1] = positions[i + 1]! - origin[1];
    o[i + 2] = positions[i + 2]! - origin[2];
  }
  return o;
}

/**
 * Keeps the render origin on the camera target as the page moves: `update(target)` takes the target
 * in render space (relative to the origin now), finds the origin the rule gives for its world point,
 * and returns the shift (new origin less old, exact) the page must take off its camera and look-at
 * point, or `null` when the origin stays.
 */
export class RenderOrigin {
  #o: [number, number, number] = [0, 0, 0];

  get origin(): Vec3 {
    return this.#o;
  }

  /** Back to the world origin (a new scene); the page sets its camera afresh. */
  reset(): void {
    this.#o = [0, 0, 0];
  }

  update(targetInRender: Vec3): [number, number, number] | null {
    const o = this.#o;
    const next = renderOriginFor([targetInRender[0] + o[0], targetInRender[1] + o[1], targetInRender[2] + o[2]]);
    if (sameOrigin(next, o)) return null;
    const shift: [number, number, number] = [next[0] - o[0], next[1] - o[1], next[2] - o[2]];
    this.#o = next;
    return shift;
  }
}
