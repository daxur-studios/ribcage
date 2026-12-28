/**
 * Purpose: solid faces between a structure's joints (a deck, the fabric of a bag) that the joints of another craft land on, roll on, hit and punch through.
 * Value: the engine's own contact is between beams, and a megastructure's beams are tens of metres apart. This lets something small meet what is drawn between them.
 * Notes: at full size, in SI. Every push on a joint is taken from the face's three corners, so nothing is gained or lost. A face gives way at a set force, and what went through it then stays free of that skin.
 */

export interface Skin {
  /** Faces wound so that their front is where things come from, and the beams along a-b, b-c and c-a. */
  faces: { a: number; b: number; c: number; edges: readonly number[] }[];
  /** The most one joint can press on a face before it goes through, N. */
  holds: number;
  /** How far behind a face something is still pushed back out, m. */
  deep: number;
}

/** A joint that can touch skins. */
export interface Touch {
  joint: number;
  /** How far it stands off, m. */
  radius: number;
  /** A sprung leg: N/m and N per m/s. Without one the joint stops dead. */
  spring?: number; damp?: number;
  /** It is a wheel: grip along its heading, as a share of its load, set by its brakes. */
  wheel?: boolean;
}

export interface Around {
  pos: Float64Array; was: Float64Array; mass: Float64Array; dt: number;
  broken: Uint8Array;
  push(joint: number, x: number, y: number, z: number): void;
}

const SLIDE = 0.45, SIDE = 0.8;
/** Share of an overlap taken out in one step. */
const EASE = 0.2;

export class Skins {
  readonly skins: readonly Skin[];
  /** Load on each touching joint in the last step, N. */
  readonly load: Float64Array;
  /** Every face something went through, in or out, by skin and face number. */
  readonly pierced: { skin: number; face: number }[] = [];
  /** Skins each touching joint has gone through, or is behind. */
  readonly #free: Set<number>[];
  /** How far each touching wheel's tyre is dragged out of shape, m: it holds a standing wheel in its place. */
  readonly #drag: Float64Array;

  constructor(skins: readonly Skin[], touches: number) {
    this.skins = skins;
    this.load = new Float64Array(touches);
    this.#drag = new Float64Array(touches * 3);
    this.#free = Array.from({ length: touches }, () => new Set<number>());
  }

  #hole(skin: number, face: number): void {
    if (!this.pierced.some(h => h.skin === skin && h.face === face)) this.pierced.push({ skin, face });
  }

  /** One step of contact. `heading` is the wheels', `brake` their grip along it. Returns the beams round every face that gave way, going in or coming out. */
  press(touches: readonly Touch[], { pos: p, was: q, mass, dt, broken, push }: Around, heading: readonly [number, number, number], brake: number): number[] {
    const cut: number[] = [];
    const pulled = this.#drag;
    // A wheel that was off the ground starts afresh.
    this.load.forEach((v, i) => { if (!v) pulled.fill(0, i * 3, i * 3 + 3); });
    this.load.fill(0);
    this.skins.forEach((skin, s) => {
      const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (const { a, b, c } of skin.faces) for (const n of [a, b, c]) for (let k = 0; k < 3; k++) {
        const v = p[n * 3 + k]!;
        if (v < box[k]!) box[k] = v;
        if (v > box[k + 3]!) box[k + 3] = v;
      }
      touches.forEach((t, i) => {
        const free = this.#free[i]!, o = t.joint * 3, x = p[o]!, y = p[o + 1]!, z = p[o + 2]!, r = t.radius;
        const out = free.has(s);
        if (x < box[0]! - r || y < box[1]! - r || z < box[2]! - r || x > box[3]! + r || y > box[4]! + r || z > box[5]! + r) return;
        // The nearest face it is over, from the front or not too far behind.
        let near = -Infinity, on = -1, wa = 0, wb = 0, wc = 0, nx = 0, ny = 0, nz = 0;
        skin.faces.forEach(({ a, b, c, edges }, f) => {
          if (edges.some(k => broken[k])) return;
          const A = a * 3, B = b * 3, C = c * 3, ax = p[A]!, ay = p[A + 1]!, az = p[A + 2]!;
          const ux = p[B]! - ax, uy = p[B + 1]! - ay, uz = p[B + 2]! - az, vx = p[C]! - ax, vy = p[C + 1]! - ay, vz = p[C + 2]! - az;
          const mx = uy * vz - uz * vy, my = uz * vx - ux * vz, mz = ux * vy - uy * vx, two = mx * mx + my * my + mz * mz;
          if (!(two > 0)) return;
          const long = Math.sqrt(two), dx = x - ax, dy = y - ay, dz = z - az, d = (dx * mx + dy * my + dz * mz) / long;
          if (d > r || d < -skin.deep || d <= near || (out && d < 0)) return;
          const gb = ((dy * vz - dz * vy) * mx + (dz * vx - dx * vz) * my + (dx * vy - dy * vx) * mz) / two;
          const gc = ((uy * dz - uz * dy) * mx + (uz * dx - ux * dz) * my + (ux * dy - uy * dx) * mz) / two;
          if (gb < 0 || gc < 0 || gb + gc > 1) return;
          near = d; on = f; wa = 1 - gb - gc; wb = gb; wc = gc; nx = mx / long; ny = my / long; nz = mz / long;
        });
        if (on < 0) return;
        const { a, b, c, edges } = skin.faces[on]!;
        const slip = (k: number): number => (p[o + k]! - q[o + k]! - wa * (p[a * 3 + k]! - q[a * 3 + k]!) - wb * (p[b * 3 + k]! - q[b * 3 + k]!) - wc * (p[c * 3 + k]! - q[c * 3 + k]!)) / dt;
        const vx = slip(0), vy = slip(1), vz = slip(2), vn = vx * nx + vy * ny + vz * nz;
        // Behind the skin already: it only meets it again on the way out.
        if (out) {
          if (vn <= 0 || near - vn * dt > 0) return;
          cut.push(...edges);
          this.#hole(s, on);
          const f = Math.min(skin.holds, mass[t.joint]! * vn / dt);
          push(t.joint, -f * nx, -f * ny, -f * nz);
          push(a, f * nx * wa, f * ny * wa, f * nz * wa); push(b, f * nx * wb, f * ny * wb, f * nz * wb); push(c, f * nx * wc, f * ny * wc, f * nz * wc);
          return;
        }
        if (near - vn * dt < -skin.deep / 2) { free.add(s); return; }
        const move = 1 / (1 / mass[t.joint]! + wa * wa / mass[a]! + wb * wb / mass[b]! + wc * wc / mass[c]!), over = r - near;
        const up = t.spring ? Math.max(0, Math.min(t.spring * over - t.damp! * vn, move * (over / dt - vn) / dt)) : Math.max(0, move * (EASE * over / dt - vn) / dt);
        if (up <= 0) return;
        if (up > skin.holds) { cut.push(...edges); this.#hole(s, on); for (const [j, other] of touches.entries()) if (near3(p, other.joint, t.joint, skin.deep)) this.#free[j]!.add(s); }
        const force = Math.min(up, skin.holds);
        this.load[i] = Math.max(this.load[i]!, force);
        let fx = force * nx, fy = force * ny, fz = force * nz;
        const sx = vx - vn * nx, sy = vy - vn * ny, sz = vz - vn * nz;
        if (t.wheel) {
          // Along its heading and square to it, a tyre gives like a spring until it slips.
          const stiff = t.spring! / 2, damp = 0.5 * move / dt, e = i * 3;
          const h = heading[0] * nx + heading[1] * ny + heading[2] * nz, ground = [heading[0] - h * nx, heading[1] - h * ny, heading[2] - h * nz], flat = Math.sqrt(ground[0]! ** 2 + ground[1]! ** 2 + ground[2]! ** 2) || 1, ahead = ground.map(k => k / flat) as [number, number, number];
          const v = sx * ahead[0] + sy * ahead[1] + sz * ahead[2], side = [sx - v * ahead[0], sy - v * ahead[1], sz - v * ahead[2]] as const;
          for (let k = 0; k < 3; k++) pulled[e + k]! += [sx, sy, sz][k]! * dt;
          const u = pulled[e]! * ahead[0] + pulled[e + 1]! * ahead[1] + pulled[e + 2]! * ahead[2], off = [0, 1, 2].map(k => pulled[e + k]! - u * ahead[k]!) as [number, number, number];
          const hold = (dx: number, dy: number, dz: number, wx: number, wy: number, wz: number, most: number): number => {
            const gx = stiff * dx + damp * wx, gy = stiff * dy + damp * wy, gz = stiff * dz + damp * wz, all = Math.sqrt(gx * gx + gy * gy + gz * gz), share = all > most * force ? most * force / all : 1;
            fx -= share * gx; fy -= share * gy; fz -= share * gz;
            return share < 1 ? Math.min(1, most * force / stiff / (Math.sqrt(dx * dx + dy * dy + dz * dz) || 1)) : 1;
          };
          const keep = hold(u * ahead[0], u * ahead[1], u * ahead[2], v * ahead[0], v * ahead[1], v * ahead[2], brake), stay = hold(...off, ...side, SIDE);
          for (let k = 0; k < 3; k++) pulled[e + k] = u * keep * ahead[k]! + off[k]! * stay;
        } else {
          const v = Math.sqrt(sx * sx + sy * sy + sz * sz), f = v < 1e-9 ? 0 : Math.min(SLIDE * force, 0.5 * move * v / dt) / v;
          fx -= f * sx; fy -= f * sy; fz -= f * sz;
        }
        push(t.joint, fx, fy, fz);
        push(a, -fx * wa, -fy * wa, -fz * wa); push(b, -fx * wb, -fy * wb, -fz * wb); push(c, -fx * wc, -fy * wc, -fz * wc);
      });
    });
    return cut;
  }
}

function near3(p: Float64Array, a: number, b: number, far: number): boolean {
  const x = p[a * 3]! - p[b * 3]!, y = p[a * 3 + 1]! - p[b * 3 + 1]!, z = p[a * 3 + 2]! - p[b * 3 + 2]!;
  return x * x + y * y + z * z < far * far / 4;
}
