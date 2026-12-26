/**
 * Plan 034, 34.7: a floating base with four ways to stay somewhere, each at its own energy price.
 * Lift, hull drag and propellers are host loads. The anchor line is a cable (src/parts/cable.ts),
 * so the engine's own wind, ground contact and friction move it.
 */
import { CommandBatch } from './commands.ts';
import type { Core } from './core.ts';
import { addAnchorLine, type AnchorLineParts, cableSpec, chainSpec } from './parts/cable.ts';
import { World } from './world.ts';

export type HoldMode = 'drift' | 'zone' | 'hold' | 'anchor';
export type Triple = [number, number, number];

/** A small dense-air world, for feel. Air at the floating height is about as thick as Earth's. */
export const SKY = {
  floatM: 70, scaleHeightM: 40, floatDensity: 1.1, gravity: 9.81,
  massKg: 20_000,
  /** Drag area (coefficient times m²) sideways and up or down. */
  sideM2: 60, upM2: 300,
  /** Total propeller disc and the most they push. */
  discM2: 40, maxThrustN: 20_000, efficiency: 0.8,
  zoneM: 100,
  /** Gust strength, and the time the wind takes to turn once around. */
  gust: 0.3, turnS: 90,
  gridCells: 128, cellM: 16,
} as const;
const GROUND_DENSITY = SKY.floatDensity * Math.exp(SKY.floatM / SKY.scaleHeightM);
export const HALF_MAP_M = SKY.gridCells * SKY.cellM / 2;

/** Low hills, highest at 0. */
export const groundHeight = (x: number, z: number) =>
  2.5 * (Math.sin(x * 0.031 + 1) * Math.cos(z * 0.027) + 0.5 * Math.sin(x * 0.071 - z * 0.053) - 1.5);

/** Electrical power for a push against moving air. */
export function propellerPower(thrustN: number, airspeed: number, density: number): number {
  const induced = -airspeed / 2 + Math.sqrt(airspeed * airspeed / 4 + thrustN / (2 * density * SKY.discM2));
  return thrustN * (airspeed + induced) / SKY.efficiency;
}
/** Power to stay put in a steady wind. Grows with its cube. */
export const holdPower = (wind: number) =>
  propellerPower(0.5 * SKY.floatDensity * SKY.sideM2 * wind * wind, wind, SKY.floatDensity);

export interface SkyBaseOptions { mode?: HoldMode; windMps?: number; steady?: boolean; segments?: number }

// Node order: deck centre, six deck corners, keel weight, six lift cells.
const CORNERS = 1, KEEL = 7, CELLS = 8, NODES = 14;

export class SkyBase {
  readonly world: World;
  mode: HoldMode = 'drift';
  windMps: number;
  steady: boolean;
  tick = 0;
  /** Where hold and zone are centred, x and z. */
  target: [number, number] = [0, 0];
  thrust: Triple = [0, 0, 0];
  powerW = 0;
  /** Joules and seconds spent in each mode. */
  readonly used: Record<HoldMode, { joules: number; seconds: number }> = {
    drift: { joules: 0, seconds: 0 }, zone: { joules: 0, seconds: 0 }, hold: { joules: 0, seconds: 0 }, anchor: { joules: 0, seconds: 0 },
  };
  line: AnchorLineParts | undefined;
  /** Lines let go earlier. They stay where they fell. */
  readonly dropped: AnchorLineParts[] = [];
  p: Float64Array;
  private previous: Float64Array;
  private readonly batch = new CommandBatch();
  private readonly segments: number;

  constructor(core: Core, { mode = 'drift', windMps = 8, steady = false, segments = 8 }: SkyBaseOptions = {}) {
    this.world = new World(core);
    this.windMps = windMps;
    this.steady = steady;
    this.segments = segments;
    const b = this.batch, n = SKY.gridCells + 1, points: Triple[] = [];
    b.setTerrain(n, n, -HALF_MAP_M, -HALF_MAP_M, SKY.cellM, 0.8);
    b.allTerrainHeights(Float64Array.from({ length: n * n }, (_, i) =>
      groundHeight(i % n * SKY.cellM - HALF_MAP_M, Math.floor(i / n) * SKY.cellM - HALF_MAP_M)));
    b.setAir(GROUND_DENSITY, SKY.scaleHeightM, [0, 0, 0], 250);
    // Lines let go come to rest and stop costing anything.
    b.setSleeping('park');
    const node = (x: number, y: number, z: number, kg: number) => {
      b.addNode(x, SKY.floatM + y, z, 1 / kg, 0.3);
      points.push([x, y, z]);
    };
    const ring = (y: number, r: number, kg: number) => {
      for (let i = 0; i < 6; i++) node(r * Math.cos(i * Math.PI / 3), y, r * Math.sin(i * Math.PI / 3), kg);
    };
    node(0, 0, 0, 2000);
    ring(0, 10, 1500);
    node(0, -5, 0, 6000);
    ring(6, 8, 500);
    for (let i = 0; i < NODES; i++) for (let j = 0; j < i; j++) {
      const rest = Math.hypot(...points[i]!.map((v, k) => v - points[j]![k]!));
      b.addBeam(i, j, { rest, compliance: 2e-7, damping: 500, yieldStrain: 2, breakStrain: 2 });
    }
    this.weather(b);
    this.send(b);
    this.previous = this.p = this.world.positions().slice();
    this.setMode(mode);
  }

  get position(): Triple { return [this.p[0]!, this.p[1]!, this.p[2]!]; }
  get velocity(): Triple { return [0, 1, 2].map((k) => 60 * (this.p[k]! - this.previous[k]!)) as Triple; }
  get fromTarget(): number { return Math.hypot(this.p[0]! - this.target[0], this.p[2]! - this.target[1]); }
  get wind(): Triple { return this.world.windAt(...this.position); }
  /** Line points resting on the ground. */
  get lying(): number {
    return this.line?.nodes.filter((n) => this.p[3 * n + 1]! - groundHeight(this.p[3 * n]!, this.p[3 * n + 2]!) < 0.6).length ?? 0;
  }

  /** Hold and zone keep the current target. Anchor drops one here, and leaving it lets the line go. */
  setMode(mode: HoldMode): void {
    if (mode === this.mode) return;
    const b = this.batch;
    b.clear();
    if (this.line) {
      b.breakBeam(this.line.topBeam);
      this.dropped.push(this.line);
      this.line = undefined;
    }
    if (mode === 'anchor') {
      const k = 3 * KEEL;
      this.line = addAnchorLine(b, { nodes: this.world.nodeCount, beams: this.world.beamCount, elements: this.world.aeroCount },
        { node: KEEL, at: [this.p[k]!, this.p[k + 1]!, this.p[k + 2]!] },
        { ropeM: 55, chainM: 55, rope: cableSpec('nylon', 0.06), chain: chainSpec(25), segments: this.segments, anchorKg: 3000 });
    }
    this.send(b);
    this.mode = mode;
    // New nodes start at rest. The base keeps its speed.
    this.p = this.world.positions().slice();
    const previous = this.p.slice();
    previous.set(this.previous);
    this.previous = previous;
  }

  /** Centre hold and zone under the base. */
  targetHere(): void { this.target = [this.p[0]!, this.p[2]!]; }

  step(): void {
    const { batch: b, p, previous } = this;
    b.clear();
    this.weather(b);
    this.steer();
    const lift = SKY.massKg * SKY.gravity / 6;
    for (let i = 0; i < 6; i++) {
      const k = 3 * (CELLS + i), x = p[k]!, y = p[k + 1]!, z = p[k + 2]!;
      const thin = Math.exp(-(y - SKY.floatM - 6) / SKY.scaleHeightM);
      const air = this.world.windAt(x, y, z);
      const u = air[0] - 60 * (x - previous[k]!), v = air[1] - 60 * (y - previous[k + 1]!), w = air[2] - 60 * (z - previous[k + 2]!);
      const q = 0.5 * SKY.floatDensity * thin * Math.hypot(u, v, w) / 6;
      b.addForce(CELLS + i, q * SKY.sideM2 * u, q * SKY.upM2 * v + lift * thin, q * SKY.sideM2 * w);
      b.addForce(CORNERS + i, this.thrust[0] / 6, 0, this.thrust[2] / 6);
    }
    this.send(b);
    this.previous = p;
    this.world.step();
    this.p = this.world.positions().slice();
    this.tick++;
    const used = this.used[this.mode];
    used.joules += this.powerW / 60;
    used.seconds += 1 / 60;
  }

  free(): void { this.world.free(); }

  private weather(b: CommandBatch): void {
    const turn = this.steady ? 0 : 2 * Math.PI * this.tick / 60 / SKY.turnS;
    b.setWeather({ east: this.windMps * Math.cos(turn), north: this.windMps * Math.sin(turn), gust: SKY.gust, seed: 34 });
  }

  /** Sets the propellers' push and the power it costs. */
  private steer(): void {
    this.thrust = [0, 0, 0];
    this.powerW = 0;
    if (this.mode === 'drift' || this.mode === 'anchor') return;
    const [vx, , vz] = this.velocity, [wx, , wz] = this.wind, m = SKY.massKg;
    const dx = this.p[0]! - this.target[0], dz = this.p[2]! - this.target[1];
    const u = wx - vx, w = wz - vz;
    const drag = 0.5 * SKY.floatDensity * SKY.sideM2 * Math.hypot(u, w);
    let fx = 0, fz = 0;
    if (this.mode === 'hold') {
      fx = -drag * u - m * (0.04 * dx + 0.4 * vx);
      fz = -drag * w - m * (0.04 * dz + 0.4 * vz);
    } else {
      // Free inside. Only outward speed is taken off as the edge nears, so a wind that turns brings
      // the base back for nothing.
      const r = Math.max(1, Math.hypot(dx, dz)), ox = dx / r, oz = dz / r;
      const over = vx * ox + vz * oz - 0.07 * (SKY.zoneM - r);
      if (over < -1) return;
      const push = Math.max(0, drag * (u * ox + w * oz) + m * 0.5 * over);
      fx = -push * ox;
      fz = -push * oz;
    }
    const force = Math.hypot(fx, fz);
    if (force < 1) return;
    const share = Math.min(1, SKY.maxThrustN / force);
    this.thrust = [fx * share, 0, fz * share];
    // Air speed met by the propellers. A push along with the wind is charged as one in still air.
    const against = Math.max(0, -(fx * u + fz * w) / force);
    this.powerW = propellerPower(force * share, against, SKY.floatDensity);
  }

  private send(b: CommandBatch): void {
    if (this.world.apply(b).rejected) throw Error('Sky base command rejected');
  }
}
