/**
 * Purpose: the gap rule (plan 008, phase 8.3): no opening in a part's surface net is as wide as the
 * smallest surface sphere in the game, the probe diameter. Measured on every hull triangle and every
 * surface quad: the largest circle inside the face that touches no surface node sphere and no surface
 * beam capsule.
 * Value: a craft whose skin has a hole a wreck piece fits through would let that piece pass through
 * it at any speed; the part budget refuses such a part before the contact search ever sees it.
 *
 * A beam's capsule has the smaller of its two end nodes' radii (the weaker end bounds it). The
 * circle must lie inside the face. This is a test-time measure, so it may use any maths.
 */

import type { Part, V3 } from './part.ts';

/** The probe diameter, metres **[assumption]**: the smallest surface sphere that must never pass through a craft. */
export const PROBE_DIAMETER = 0.1;

function sub3(a: V3, b: V3): V3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function dot3(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross3(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function unit3(a: V3): V3 {
  const l = Math.sqrt(dot3(a, a));
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
}

/** Distance from point `p` to segment `a`-`b`. */
function segmentDistance(p: V3, a: V3, b: V3): number {
  const ab = sub3(b, a);
  const ap = sub3(p, a);
  const len2 = dot3(ab, ab);
  let t = len2 > 0 ? dot3(ap, ab) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const d = sub3(p, [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t]);
  return Math.sqrt(dot3(d, d));
}

/** The widest opening of every face, as a diameter in metres, in face order (hull triangles, then quads). */
export function faceOpenings(part: Part, coarse = false): number[] {
  const faces: (readonly number[])[] = [];
  for (const t of part.hull) faces.push(t.nodes);
  for (const q of part.quads) faces.push(q);
  const pos = (i: number): V3 => [part.nodes[i]!.x, part.nodes[i]!.y, part.nodes[i]!.z];
  const spheres: { p: V3; r: number }[] = [];
  for (const [i, n] of part.nodes.entries()) if (n.surface) spheres.push({ p: pos(i), r: n.radius });
  const capsules: { a: V3; b: V3; r: number }[] = [];
  for (const b of part.beams) {
    if (!b.surface) continue;
    capsules.push({ a: pos(b.a), b: pos(b.b), r: Math.min(part.nodes[b.a]!.radius, part.nodes[b.b]!.radius) });
  }
  const out: number[] = [];
  for (const face of faces) {
    const v = face.map(pos);
    const m = v.length;
    let centre: V3 = [0, 0, 0];
    for (const p of v) centre = [centre[0] + p[0] / m, centre[1] + p[1] / m, centre[2] + p[2] / m];
    const normal = unit3(m === 3 ? cross3(sub3(v[1]!, v[0]!), sub3(v[2]!, v[0]!)) : cross3(sub3(v[2]!, v[0]!), sub3(v[3]!, v[1]!)));
    const first = sub3(v[0]!, centre);
    const k0 = dot3(first, normal);
    const e1 = unit3([first[0] - normal[0] * k0, first[1] - normal[1] * k0, first[2] - normal[2] * k0]);
    const e2 = cross3(normal, e1);
    const poly = v.map((p): [number, number] => {
      const d = sub3(p, centre);
      return [dot3(d, e1), dot3(d, e2)];
    });
    let reach = 0;
    for (const [x, y] of poly) reach = Math.max(reach, Math.sqrt(x * x + y * y));
    const nearSpheres = spheres.filter((s) => {
      const d = sub3(s.p, centre);
      return Math.sqrt(dot3(d, d)) - s.r <= reach + 1e-9;
    });
    const nearCaps = capsules.filter((c) => segmentDistance(centre, c.a, c.b) - c.r <= reach + 1e-9);
    let area2 = 0;
    for (let k = 0; k < m; k++) area2 += poly[k]![0] * poly[(k + 1) % m]![1] - poly[(k + 1) % m]![0] * poly[k]![1];
    const flip = area2 < 0 ? -1 : 1;
    const edges = poly.map(([x0, y0], k) => {
      const [x1, y1] = poly[(k + 1) % m]!;
      const l = Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0));
      return { x: (-(y1 - y0) / l) * flip, y: ((x1 - x0) / l) * flip, c: ((-(y1 - y0) * x0 + (x1 - x0) * y0) / l) * flip };
    });
    const clearance = (x: number, y: number): number => {
      let c = Infinity;
      for (const e of edges) c = Math.min(c, e.x * x + e.y * y - e.c);
      if (c <= 0) return c;
      const P: V3 = [centre[0] + e1[0] * x + e2[0] * y, centre[1] + e1[1] * x + e2[1] * y, centre[2] + e1[2] * x + e2[2] * y];
      for (const s of nearSpheres) {
        const d = sub3(P, s.p);
        c = Math.min(c, Math.sqrt(dot3(d, d)) - s.r);
      }
      for (const b of nearCaps) c = Math.min(c, segmentDistance(P, b.a, b.b) - b.r);
      return c;
    };
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const [x, y] of poly) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const N = coarse ? 10 : 24;
    const cells: { x: number; y: number; c: number }[] = [];
    for (let i = 0; i <= N; i++) {
      for (let j = 0; j <= N; j++) {
        const x = minX + ((maxX - minX) * i) / N;
        const y = minY + ((maxY - minY) * j) / N;
        cells.push({ x, y, c: clearance(x, y) });
      }
    }
    cells.sort((p, q) => q.c - p.c || p.x - q.x || p.y - q.y);
    let best = Math.max(0, cells[0]!.c);
    const step0 = Math.max(maxX - minX, maxY - minY) / N;
    for (const start of cells.slice(0, coarse ? 3 : 6)) {
      let { x, y, c } = start;
      let step = step0;
      while (step > (coarse ? 1e-3 : 1e-5)) {
        let moved = false;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
          const cx = x + dx * step;
          const cy = y + dy * step;
          const cc = clearance(cx, cy);
          if (cc > c) {
            x = cx;
            y = cy;
            c = cc;
            moved = true;
          }
        }
        if (!moved) step /= 2;
      }
      if (c > best) best = c;
    }
    out.push(2 * best);
  }
  return out;
}

/** The widest opening in the part's surface net, in metres of diameter; 0 for a part with no faces. */
export function largestOpening(part: Part, coarse = false): number {
  let widest = 0;
  for (const d of faceOpenings(part, coarse)) if (d > widest) widest = d;
  return widest;
}

/** The step surface radii are rounded up to, in metres. */
const RADIUS_STEP = 0.005;
/** The opening the fit aims for, a tenth under the probe, so the exact check passes with room. */
const FIT_TARGET = 0.09;
const fitted = new Map<string, number>();

/** The part's geometry as text, so a fit is done once per distinct part. */
function geometryKey(part: Part): string {
  const bits: (string | number)[] = [part.type];
  for (const n of part.nodes) bits.push(n.x, n.y, n.z, n.surface ? 1 : 0, n.surface ? 0 : n.radius);
  bits.push('b');
  for (const b of part.beams) bits.push(b.a, b.b, b.surface ? 1 : 0);
  bits.push('h');
  for (const t of part.hull) bits.push(t.nodes[0], t.nodes[1], t.nodes[2]);
  bits.push('q');
  for (const q of part.quads) bits.push(q[0], q[1], q[2], q[3]);
  return bits.join(',');
}

/**
 * Raises the radius of every surface node to the smallest multiple of 0.005 m (no smaller than it is
 * now) at which the part's widest opening is under the probe diameter (plan 008, phase 8.3). Interior
 * nodes keep their radius. A part with no faces is left alone. Called by a generator whose caller gave
 * no radius, so the default skin is as thin as the rule allows. Throws if even a 4 m radius is not
 * enough (radii alone cannot meet the rule: that part goes back to the designer). Only `+ − × ÷` and
 * `sqrt` and the exact `ceil` are used, so every engine gets the same radius.
 */
export function fitSurfaceRadius(part: Part): void {
  const current = Math.max(0, ...part.nodes.filter((n) => n.surface).map((n) => n.radius));
  if (part.hull.length + part.quads.length === 0) return;
  const key = geometryKey(part) + ',' + current;
  let r = fitted.get(key);
  if (r === undefined) {
    const at = (x: number, coarse: boolean): number => {
      for (const n of part.nodes) if (n.surface) n.radius = x;
      return largestOpening(part, coarse);
    };
    const keep = part.nodes.map((n) => n.radius);
    r = current;
    if (!(at(r, true) < FIT_TARGET)) {
      let hi = Math.max(2 * r, RADIUS_STEP);
      while (!(at(hi, true) < FIT_TARGET)) {
        hi *= 2;
        if (hi > 4) throw new Error(`the ${part.type}'s surface net cannot be closed to ${PROBE_DIAMETER} m with radii alone (radius 4 m still leaves an opening)`);
      }
      let lo = r;
      for (let k = 0; k < 9; k++) {
        const mid = (lo + hi) / 2;
        if (at(mid, true) < FIT_TARGET) hi = mid;
        else lo = mid;
      }
      r = Math.ceil(hi / RADIUS_STEP) * RADIUS_STEP;
      while (!(at(r, false) < PROBE_DIAMETER)) r += RADIUS_STEP;
    }
    for (const [i, n] of part.nodes.entries()) n.radius = keep[i]!;
    fitted.set(key, r);
  }
  for (const n of part.nodes) if (n.surface) n.radius = r;
}
