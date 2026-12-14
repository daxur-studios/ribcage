/**
 * Deterministic inverse trigonometry for host controllers: `atan`, `atan2`, `acos` and `hypot3`,
 * built from `+ − × ÷` and `sqrt` only, which IEEE 754 rounds exactly, so every JavaScript engine
 * gives the same bits. `Math.atan2` and `Math.acos` do not: Chrome's and Node's differ by an ulp
 * on a good share of inputs, enough to move a recorded controller off its hash (Plan 023, 23.9).
 *
 * `atan` follows FDLIBM's `s_atan.c` (argument reduction to four breakpoints and an odd polynomial,
 * under 1 ulp), with its bit tests replaced by comparisons; `atan2` follows `e_atan2.c`'s quadrants.
 */

const ATAN_HI = [4.63647609000806093515e-1, 7.85398163397448278999e-1, 9.82793723247329054082e-1, 1.5707963267948965580e0];
const ATAN_LO = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17];
const AT = [
  3.33333333333329318027e-1, -1.99999999998764832476e-1, 1.42857142725034663711e-1, -1.1111110405462355788e-1, 9.09088713343650656196e-2,
  -7.69187620504482999495e-2, 6.66107313738753120669e-2, -5.83357013379057348645e-2, 4.97687799461593236017e-2, -3.6531572744216915527e-2,
  1.62858201153657823623e-2,
];
const PI = 3.141592653589793116e0;
const PI_LO = 1.2246467991473531772e-16;
const HALF_PI = 1.5707963267948965580e0;

/** Arc tangent, radians in [−π/2, π/2]. */
export function atan(v: number): number {
  if (v !== v) return v;
  const neg = v < 0;
  let x = neg ? -v : v;
  if (x >= 7.378697629483821e19) return neg ? -(ATAN_HI[3]! + ATAN_LO[3]!) : ATAN_HI[3]! + ATAN_LO[3]!; // 2^66
  let id = -1;
  if (x < 0.4375) {
    if (x < 7.450580596923828e-9) return v; // 2^-27: atan(x) rounds to x
  } else if (x < 1.1875) {
    if (x < 0.6875) ((id = 0), (x = (2 * x - 1) / (2 + x)));
    else ((id = 1), (x = (x - 1) / (x + 1)));
  } else if (x < 2.4375) ((id = 2), (x = (x - 1.5) / (1 + 1.5 * x)));
  else ((id = 3), (x = -1 / x));
  const z = x * x;
  const w = z * z;
  const s1 = z * (AT[0]! + w * (AT[2]! + w * (AT[4]! + w * (AT[6]! + w * (AT[8]! + w * AT[10]!)))));
  const s2 = w * (AT[1]! + w * (AT[3]! + w * (AT[5]! + w * (AT[7]! + w * AT[9]!))));
  if (id < 0) {
    const r = x - x * (s1 + s2);
    return neg ? -r : r;
  }
  const r = ATAN_HI[id]! - (x * (s1 + s2) - ATAN_LO[id]! - x);
  return neg ? -r : r;
}

/** The angle of the point (x, y) from +x, radians in [−π, π], with `Math.atan2`'s signed zeros and infinities. */
export function atan2(y: number, x: number): number {
  if (x !== x || y !== y) return NaN;
  if (x === 1) return atan(y);
  const yNeg = y < 0 || Object.is(y, -0);
  const xNeg = x < 0 || Object.is(x, -0);
  if (y === 0) return xNeg ? (yNeg ? -PI : PI) : y;
  if (x === 0) return yNeg ? -HALF_PI : HALF_PI;
  const ax = xNeg ? -x : x;
  const ay = yNeg ? -y : y;
  if (ax === Infinity) {
    if (ay === Infinity) {
      const r = xNeg ? 3 * (PI / 4) : PI / 4;
      return yNeg ? -r : r;
    }
    return xNeg ? (yNeg ? -PI : PI) : yNeg ? -0 : 0;
  }
  if (ay === Infinity) return yNeg ? -HALF_PI : HALF_PI;
  const q = ay / ax;
  let z: number;
  if (q > 1.152921504606847e18) z = HALF_PI + 0.5 * PI_LO; // 2^60
  else if (xNeg && q < 8.673617379884035e-19) z = 0; // 2^-60
  else z = atan(q);
  if (!xNeg) return yNeg ? -z : z;
  const r = PI - (z - PI_LO);
  return yNeg ? -r : r;
}

/** Arc cosine, radians in [0, π]; NaN outside [−1, 1]. */
export function acos(x: number): number {
  if (!(x >= -1 && x <= 1)) return NaN;
  return atan2(Math.sqrt((1 - x) * (1 + x)), x);
}

/** Length of (x, y, z) by `sqrt` of the sum of squares (`Math.hypot`'s algorithm is the engine's own). */
export function hypot3(x: number, y: number, z: number): number {
  return Math.sqrt(x * x + y * y + z * z);
}
