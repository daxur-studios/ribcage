/**
 * Purpose: bags of light gas that hold a megastructure up in an atmosphere, leak where their fabric tears and hang limp when empty.
 * Value: lift, the pull in the fabric and the shape of a half-empty bag all come from the pressure on each panel, so any closed net of joints is a balloon.
 * Notes: lengths, masses and forces are at full size. The gas keeps the temperature outside. Air that would leak into a limp bag is left out.
 * The gas and the air a bag drags along are carried by its joints as mass, not weight.
 */

/** Air about a height of `level` m, thinning upwards: density kg/m³, pressure Pa, and the climb over which both fall to 1/e, m. */
export interface Sky { level: number; density: number; pressure: number; thins: number; /** kg/mol */ molar: number; /** Speed of sound, m/s. */ sound: number }

export interface Bag {
  joints: number[];
  /** The closed surface: joints wound outward, and the beams along a-b, b-c and c-a. */
  panels: { a: number; b: number; c: number; edges: [number, number, number] }[];
}

export interface Bags {
  sky: Sky;
  /** Molar mass of the gas, kg/mol. */
  gas: number;
  bags: Bag[];
  /** Pressure over the air outside at the bottom of a full bag, and where a valve opens, Pa. */
  firm: number; valve: number;
  /** How wide a torn edge gapes, m. */
  gape: number;
}

/** Share of a hole the flow uses. */
const THROAT = 0.6;
/** Air a moving bag drags along, as a share of what it displaces: that of a ball. */
const DRAGGED = 0.5;
/** A bag torn on more of its panels than this holds nothing. */
const SHREDDED = 0.6;

export class GasBags {
  readonly of: Bags;
  /** Per bag: gas left, kg; what the net encloses and what the gas fills, m³; upward pull, N; open area, m². */
  readonly gas: Float64Array;
  readonly volume: Float64Array;
  readonly filled: Float64Array;
  readonly lift: Float64Array;
  readonly open: Float64Array;
  /** Gas and dragged air on each joint of each bag, kg. */
  readonly carried: Float64Array;
  readonly #gravity: number;

  constructor(of: Bags, nodes: ArrayLike<number>, gravity: number) {
    this.of = of;
    this.#gravity = gravity;
    const each = (): Float64Array => new Float64Array(of.bags.length);
    this.gas = each(); this.volume = each(); this.filled = each(); this.lift = each(); this.open = each(); this.carried = each();
    of.bags.forEach((bag, i) => {
      const { bottom, top, volume } = measure(bag, nodes), air = this.outside((bottom + top) / 2);
      this.volume[i] = this.filled[i] = volume;
      this.gas[i] = volume * air.density * of.gas / of.sky.molar * (1 + of.firm / air.pressure);
      this.lift[i] = (air.density * volume - this.gas[i]!) * gravity;
      this.carried[i] = this.#load(i, air.density);
    });
  }

  /** The air at height `y`. */
  outside(y: number): { density: number; pressure: number } {
    const { sky } = this.of, share = Math.exp((sky.level - y) / sky.thins);
    return { density: sky.density * share, pressure: sky.pressure * share };
  }

  #load(i: number, density: number): number { return (this.gas[i]! + DRAGGED * density * this.filled[i]!) / this.of.bags[i]!.joints.length; }

  /** One step: lets gas out, then pushes on the joints. `push` takes a joint and a force, N. */
  press(p: Float64Array, broken: Uint8Array, dt: number, push: (joint: number, x: number, y: number, z: number) => void): void {
    const { of } = this, { sky } = of;
    of.bags.forEach((bag, i) => {
      const hold = this.carried[i]! * this.#gravity;
      if (hold) for (const n of bag.joints) push(n, 0, hold, 0);
      if (this.gas[i] === 0) return;
      const { bottom, top, volume, faces } = measure(bag, p), air = this.outside((bottom + top) / 2), thin = air.density * of.gas / sky.molar;
      let room = this.gas[i]! / thin;
      // More than the bag holds presses on it, until the valve lets it out.
      const most = volume * (1 + of.valve / air.pressure);
      if (room > most) { this.gas[i]! *= most / room; room = most; }
      const spare = Math.max(0, room / volume - 1) * air.pressure, filled = Math.min(room, volume);
      const rise = (air.density - this.gas[i]! / filled) * this.#gravity;
      // Gas gathers at the top of a limp bag: it reaches down as far as gives the lift it has.
      let from = bottom;
      if (filled < 0.999 * volume) {
        let low = bottom, high = top;
        for (let k = 0; k < 12; k++) {
          from = (low + high) / 2;
          let reach = 0;
          for (const f of faces) if (f.y > from) reach += (f.y - from) * f.ny;
          if (reach > filled) low = from; else high = from;
        }
      }
      let out = 0, open = 0, torn = 0, lift = 0;
      faces.forEach((f, k) => {
        const { a, b, c, edges } = bag.panels[k]!, over = f.y > from ? spare + rise * (f.y - from) : 0;
        let hole = 0;
        for (let q = 0; q < 3; q++) if (broken[edges[q]!]) hole += f.long[q]! * of.gape;
        if (hole > 0) {
          hole = Math.min(hole, f.area);
          open += hole;
          torn++;
          out += THROAT * hole * Math.sqrt(2 * over * filled / this.gas[i]!);
        }
        if (!over || !f.area) return;
        const on = over * (1 - hole / f.area) / 3;
        lift += 3 * on * f.ny;
        for (const n of [a, b, c]) push(n, on * f.nx, on * f.ny, on * f.nz);
      });
      this.volume[i] = volume;
      this.open[i] = open;
      this.gas[i]! *= Math.max(0, 1 - out * dt / filled);
      if (torn > SHREDDED * faces.length || this.gas[i]! < 0.01 * volume * thin) this.gas[i] = 0;
      this.filled[i] = Math.min(volume, this.gas[i]! / thin);
      this.lift[i] = this.gas[i] === 0 ? 0 : lift;
      const load = this.#load(i, air.density);
      if (Math.abs(load - this.carried[i]!) > 0.02 * this.carried[i]!) this.carried[i] = load;
    });
  }
}

/** A panel's normal times its area, m², its area, the height of its middle and its edges' lengths, m. */
interface Face { nx: number; ny: number; nz: number; area: number; y: number; long: [number, number, number] }

const long = (x: number, y: number, z: number): number => Math.sqrt(x * x + y * y + z * z);

function measure(bag: Bag, p: ArrayLike<number>): { bottom: number; top: number; volume: number; faces: Face[] } {
  let bottom = Infinity, top = -Infinity, volume = 0;
  for (const n of bag.joints) { bottom = Math.min(bottom, p[n * 3 + 1]!); top = Math.max(top, p[n * 3 + 1]!); }
  const o = bag.joints[0]! * 3, ox = p[o]!, oy = p[o + 1]!, oz = p[o + 2]!;
  const faces = bag.panels.map(({ a, b, c }): Face => {
    const ax = p[a * 3]! - ox, ay = p[a * 3 + 1]! - oy, az = p[a * 3 + 2]! - oz;
    const ux = p[b * 3]! - ox - ax, uy = p[b * 3 + 1]! - oy - ay, uz = p[b * 3 + 2]! - oz - az;
    const vx = p[c * 3]! - ox - ax, vy = p[c * 3 + 1]! - oy - ay, vz = p[c * 3 + 2]! - oz - az;
    const nx = (uy * vz - uz * vy) / 2, ny = (uz * vx - ux * vz) / 2, nz = (ux * vy - uy * vx) / 2;
    volume += (ax * nx + ay * ny + az * nz) / 3;
    return { nx, ny, nz, area: long(nx, ny, nz), y: oy + ay + (uy + vy) / 3, long: [long(ux, uy, uz), long(vx - ux, vy - uy, vz - uz), long(vx, vy, vz)] };
  });
  return { bottom, top, volume: Math.max(1, volume), faces };
}
