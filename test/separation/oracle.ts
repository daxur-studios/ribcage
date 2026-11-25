/**
 * Purpose: plan 010, phase 10.0. The oracle that does not look at the binding: per piece, the best rigid fit
 * (Horn's quaternion method, the Kabsch problem) of its nodes' current positions to their rest positions. A
 * drawn corner whose rest position lies in the piece is expected at `R * p_rest + t`.
 * Value: in a pure translation the fit is the closed form; for a bent or twisted piece it needs none, and it
 * reads only nodes, so it survives any change to how faces are bound.
 */

export interface RigidFit {
  /** Rotation, row-major 3 x 3. */
  readonly R: readonly number[];
  /** Translation: the expected position of a rest point `p` is `R p + t`. */
  readonly t: readonly [number, number, number];
  /** Largest distance from a node's fitted position to its actual one (0 for a rigid piece). */
  readonly residual: number;
}

export const IDENTITY_FIT: RigidFit = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0], residual: 0 };

/** Moves the rest point `(x, y, z)` by the fit. */
export function applyFit(f: RigidFit, x: number, y: number, z: number, out: Float64Array | number[], o = 0): void {
  const R = f.R;
  out[o] = R[0]! * x + R[1]! * y + R[2]! * z + f.t[0];
  out[o + 1] = R[3]! * x + R[4]! * y + R[5]! * z + f.t[1];
  out[o + 2] = R[6]! * x + R[7]! * y + R[8]! * z + f.t[2];
}

/** Eigenvector of the largest eigenvalue of a symmetric 4 x 4 matrix (cyclic Jacobi). */
function largestEigenvector(m: number[][]): number[] {
  const a = m.map((r) => r.slice());
  const v = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += a[p]![q]! * a[p]![q]!;
    if (off < 1e-300) break;
    for (let p = 0; p < 4; p++)
      for (let q = p + 1; q < 4; q++) {
        const apq = a[p]![q]!;
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (a[q]![q]! - a[p]![p]!) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 4; k++) {
          const akp = a[k]![p]!;
          const akq = a[k]![q]!;
          a[k]![p] = c * akp - s * akq;
          a[k]![q] = s * akp + c * akq;
        }
        for (let k = 0; k < 4; k++) {
          const apk = a[p]![k]!;
          const aqk = a[q]![k]!;
          a[p]![k] = c * apk - s * aqk;
          a[q]![k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 4; k++) {
          const vkp = v[k]![p]!;
          const vkq = v[k]![q]!;
          v[k]![p] = c * vkp - s * vkq;
          v[k]![q] = s * vkp + c * vkq;
        }
      }
  }
  let best = 0;
  for (let i = 1; i < 4; i++) if (a[i]![i]! > a[best]![best]!) best = i;
  return [v[0]![best]!, v[1]![best]!, v[2]![best]!, v[3]![best]!];
}

/**
 * The rigid motion that best maps the rest positions of `nodes` onto their positions in `cur` (both three
 * numbers per node, indexed by node), in the least-squares sense.
 */
export function fitRigid(rest: ArrayLike<number>, cur: ArrayLike<number>, nodes: ArrayLike<number>): RigidFit {
  const n = nodes.length;
  if (n === 0) return IDENTITY_FIT;
  const pc = [0, 0, 0];
  const qc = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const s = nodes[i]! * 3;
    for (let k = 0; k < 3; k++) {
      pc[k]! += rest[s + k]!;
      qc[k]! += cur[s + k]!;
    }
  }
  for (let k = 0; k < 3; k++) {
    pc[k]! /= n;
    qc[k]! /= n;
  }
  // S[a][b] = sum (p_a - pc_a)(q_b - qc_b)
  const S = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < n; i++) {
    const s = nodes[i]! * 3;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) S[a]![b]! += (rest[s + a]! - pc[a]!) * (cur[s + b]! - qc[b]!);
  }
  const N = [
    [S[0]![0]! + S[1]![1]! + S[2]![2]!, S[1]![2]! - S[2]![1]!, S[2]![0]! - S[0]![2]!, S[0]![1]! - S[1]![0]!],
    [S[1]![2]! - S[2]![1]!, S[0]![0]! - S[1]![1]! - S[2]![2]!, S[0]![1]! + S[1]![0]!, S[2]![0]! + S[0]![2]!],
    [S[2]![0]! - S[0]![2]!, S[0]![1]! + S[1]![0]!, -S[0]![0]! + S[1]![1]! - S[2]![2]!, S[1]![2]! + S[2]![1]!],
    [S[0]![1]! - S[1]![0]!, S[2]![0]! + S[0]![2]!, S[1]![2]! + S[2]![1]!, -S[0]![0]! - S[1]![1]! + S[2]![2]!],
  ];
  const q = largestEigenvector(N);
  const norm = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!);
  const [w, x, y, z] = q.map((c) => c / norm) as [number, number, number, number];
  const R = [
    w * w + x * x - y * y - z * z,
    2 * (x * y - w * z),
    2 * (x * z + w * y),
    2 * (x * y + w * z),
    w * w - x * x + y * y - z * z,
    2 * (y * z - w * x),
    2 * (x * z - w * y),
    2 * (y * z + w * x),
    w * w - x * x - y * y + z * z,
  ];
  const t: [number, number, number] = [
    qc[0]! - (R[0]! * pc[0]! + R[1]! * pc[1]! + R[2]! * pc[2]!),
    qc[1]! - (R[3]! * pc[0]! + R[4]! * pc[1]! + R[5]! * pc[2]!),
    qc[2]! - (R[6]! * pc[0]! + R[7]! * pc[1]! + R[8]! * pc[2]!),
  ];
  const fit: RigidFit = { R, t, residual: 0 };
  const e = [0, 0, 0];
  let residual = 0;
  for (let i = 0; i < n; i++) {
    const s = nodes[i]! * 3;
    applyFit(fit, rest[s]!, rest[s + 1]!, rest[s + 2]!, e);
    residual = Math.max(residual, Math.hypot(e[0]! - cur[s]!, e[1]! - cur[s + 1]!, e[2]! - cur[s + 2]!));
  }
  return { R, t, residual };
}
