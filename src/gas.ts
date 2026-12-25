// Fixed-temperature dry air. Shared by live hulls and the fixed cabin tests.
export const SUBSTEPS = 8;
const RT = 287 * 293; // Dry air, fixed temperature. p = mass * RT / volume.
const gamma = 1.4;
const critical = (2 / (gamma + 1)) ** (gamma / (gamma - 1));

export class Room {
  volume: number;
  kg: number;
  ports = 0;

  constructor(volume: number, pressure: number) {
    this.volume = volume;
    this.kg = pressure * volume / RT;
  }

  get pressure() { return this.kg * RT / this.volume; }

  /** Mass needed to reach a regulator's absolute set point, without venting. */
  deficitKg(targetPa: number) { return Math.max(0, targetPa * this.volume / RT - this.kg); }
}

// A number on the other side denotes an infinite reservoir at that pressure.
// Positive transfer is out of 'from'. Keep a result for each individual hole.
export class Port {
  from: Room;
  to: Room | number;
  area: number;
  kg = 0;
  speed = 0;

  constructor(from: Room, to: Room | number, area: number) {
    this.from = from;
    this.to = to;
    this.area = area;
  }
}

// All flows read one snapshot. Each active port gets at most its share of
// the pressure difference. This bounds each room by a convex combination
// of its old pressure and its neighbours, even with tiny rooms or huge holes.
export function transfer(ports: Port[], dt: number) {
  for (const p of ports) {
    p.from.ports = 0;
    if (p.to instanceof Room) p.to.ports = 0;
  }
  for (const p of ports) {
    if (p.area <= 0) continue;
    p.from.ports++;
    if (p.to instanceof Room) p.to.ports++;
  }
  for (const p of ports) {
    const a = p.from.pressure, b = p.to instanceof Room ? p.to.pressure : p.to;
    p.kg = p.speed = 0;
    if (p.area <= 0 || Math.abs(a - b) < 1e-8) continue;
    const high = Math.max(a, b);
    // Isentropic throat capped at Mach 1. The discharge coefficient (0.7)
    // describes a trial opening, not a measured material property.
    const ratio = Math.max(critical, Math.min(a, b) / high);
    const density = high / RT * ratio ** (1 / gamma);
    p.speed = Math.sqrt(2 * gamma * RT / (gamma - 1) * (1 - ratio ** ((gamma - 1) / gamma)));
    const offered = 0.7 * p.area * density * p.speed * dt;
    const inverseVolume = p.from.ports / p.from.volume + (p.to instanceof Room ? p.to.ports / p.to.volume : 0);
    p.kg = Math.sign(a - b) * Math.min(offered, Math.abs(a - b) / (RT * inverseVolume));
  }
  for (const p of ports) {
    if (p.kg > 0) p.kg = Math.min(p.kg, p.from.kg);
    if (p.kg < 0 && p.to instanceof Room) p.kg = -Math.min(-p.kg, p.to.kg);
    p.from.kg -= p.kg;
    if (p.to instanceof Room) p.to.kg += p.kg;
  }
}
