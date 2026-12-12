/**
 * Purpose: plan 025, phase 25.6: the craft page's "Warp on rails" scene. The page plays the part a
 * consuming game plays: it packs the hopper out of the solve (`packVessel`), carries it along its
 * own path, a ballistic arc under the flat world's gravity, at 10×, 100× or 1000×, and unpacks it
 * live where the path has got to, with the path's velocity and the spin it packed with.
 * Value: the roadmap's rails check seen working: the core never propagates, the host's rails do,
 * and the craft leaves and comes back with its shape and its energy kept.
 *
 * How the page shows a craft on rails: each warp step moves the packed hopper to the arc's next
 * point in the core itself (a staged move, an unpack and a pack again in one command list), so the
 * picture, the camera and the readouts all read the core as usual. Every move is recorded, so a
 * saved flight replays to its hash. The core's own record of the pack (`World.packed()`) gives the
 * path its start, as it would a game.
 */

import { CommandBatch } from './commands.ts';
import type { PackedVessel, VesselProps } from './core.ts';
import { BEAM_BROKEN } from './core.ts';
import type { Scenario } from './craft-page.ts';
import { GRAVITY } from './design.ts';
import { prepareFlight } from './flight.ts';
import { placeCraft } from './landing.ts';
import type { Mech } from './mech-scenes.ts';
import type { Jump } from './scale-page.ts';
import type { WorldReads } from './world-view.ts';

type V3 = [number, number, number];

export const WARP_KIND = 'warp' as const;
/** Height the hopper starts at, metres above its pad placement: above nearly all the air (0.3% of sea-level density), so 1.4 km/s costs it little. */
export const WARP_START_HEIGHT = 50000;
/** The velocity it arrives with off the game's rails at step 0, m/s: straight up, so it comes down over the field. */
export const WARP_LAUNCH: V3 = [0, 1400, 0];
/** The spin it arrives with, rad/s: a slow tumble, so the turn on rails can be seen. */
export const WARP_SPIN: V3 = [0.04, 0, 0.25];
/** The warp rates the buttons offer: rails seconds per real second. */
export const WARP_RATES = [10, 100, 1000] as const;
/**
 * Falling through this height, the rails stop the warp and unpack, as a game drops out of warp
 * before the air: at 50 km a tumbling hopper falling at 1.4 km/s loses legs to the air within a
 * few steps; at 90 km the air is a millionth of sea level's and it falls whole.
 */
export const WARP_FLOOR = 90000;
const DT = 1 / 60;

/** What the status line shows about the warp. */
export interface WarpView {
  line(): string;
}

export interface WarpScenario extends Scenario {
  warp: WarpView;
}

const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The turn `spin · dt` as a rotation vector of at most π (the core refuses a longer one): the same rotation, the short way round. */
export function turnOf(spin: V3, dt: number): V3 {
  const r: V3 = [spin[0] * dt, spin[1] * dt, spin[2] * dt];
  const a = Math.sqrt(dot(r, r));
  if (a <= Math.PI) return r;
  let w = a % (2 * Math.PI);
  if (w > Math.PI) w -= 2 * Math.PI;
  const k = w / a;
  return [r[0] * k, r[1] * k, r[2] * k];
}

/** Specific energy, J/kg: the arc keeps it, the core must not add to it. */
const energyPerKg = (c: V3, v: V3): number => 0.5 * dot(v, v) + GRAVITY * c[1];

/** The rails: a ballistic arc from the pack, the spin held. Pure, so a test can step it as the page does. */
export class Rails {
  t = 0;
  centre: V3;
  velocity: V3;
  readonly spin: V3;
  constructor(rec: PackedVessel) {
    this.centre = [...rec.centre];
    this.velocity = [...rec.velocity];
    this.spin = [...rec.spin];
  }
  /** Rails seconds to the floor, falling, or Infinity. */
  toFloor(): number {
    const [, y] = this.centre;
    const vy = this.velocity[1];
    if (y <= WARP_FLOOR) return vy < 0 ? 0 : Infinity;
    // y + vy t - g t²/2 = floor: the later root.
    const d = vy * vy + 2 * GRAVITY * (y - WARP_FLOOR);
    return (vy + Math.sqrt(d)) / GRAVITY;
  }
  /** Moves `dt` rails seconds along the arc. */
  advance(dt: number): void {
    this.centre = add(add(this.centre, this.velocity, dt), [0, -GRAVITY, 0], 0.5 * dt * dt);
    this.velocity = add(this.velocity, [0, -GRAVITY, 0], dt);
    this.t += dt;
  }
}

/** Beam lengths of the intact beams, by beam. */
function lengths(world: WorldReads): Float64Array {
  const p = world.positions();
  const { ends, flags } = world.snapshot().beams;
  const out = new Float64Array(flags.length);
  for (let b = 0; b < flags.length; b++) {
    if (flags[b]! & BEAM_BROKEN) {
      out[b] = NaN;
      continue;
    }
    const i = ends[2 * b]! * 3;
    const j = ends[2 * b + 1]! * 3;
    out[b] = Math.hypot(p[i]! - p[j]!, p[i + 1]! - p[j + 1]!, p[i + 2]! - p[j + 2]!);
  }
  return out;
}

function brokenCount(world: WorldReads): number {
  let n = 0;
  for (const f of world.snapshot().beams.flags) if (f & BEAM_BROKEN) n++;
  return n;
}

const km = (m: number): string => `${(m / 1000).toFixed(1)} km`;
const sci = (x: number): string => (x === 0 ? '0' : x.toExponential(1));

/** The hopper high above the pad, arriving off rails at 1.4 km/s; Warp buttons carry it along its arc. */
export function warpScenario(hopperText: string): WarpScenario {
  const base = (JSON.parse(hopperText) as { place: { y: number } }).place;
  const flight = prepareFlight(placeCraft(hopperText, { x: 0, y: base.y + WARP_START_HEIGHT, z: 0, yaw: 0 }), undefined, { sleeping: false });
  let world: WorldReads | null = null;
  /** The node the core keys the pack by (the vessel's lowest), and the state of the rails. */
  let node = 0;
  let state: 'live' | 'packing' | 'rails' = 'live';
  let rate = 0;
  let rails: Rails | null = null;
  let packedAt: { rec: PackedVessel; lengths: Float64Array; broken: number } | null = null;
  let shapeGap = 0;
  let unpacked: { height: number; energy: number; vessel: number; broken: number } | null = null;
  let jump: V3 = [0, 0, 0];
  let jumped = false;

  const controls = [
    ...WARP_RATES.map((r) => ({ id: `warp${r}`, label: `Warp ${r}×`, title: `Pack the hopper and carry it along its arc at ${r} times real time (rails, as a game runs them)` })),
    { id: 'unwarp', label: 'Stop warp', title: 'Unpack the hopper where the arc has got to, with the arc’s velocity and its spin: it flies live again' },
  ];
  const mech: Mech = {
    controls,
    press(_batch, id) {
      if (id === 'unwarp') rate = 0;
      else rate = Number(id.slice(4));
    },
  };

  const packFirst = (b: CommandBatch): void => {
    b.packVessel(node);
    state = 'packing';
  };

  const raw = (step: number): Uint8Array | undefined => {
    const b = new CommandBatch();
    if (step === 0) {
      // The craft arrives off the game's rails: packed and unpacked with the arc's velocity and spin.
      b.packVessel(0);
      b.unpackVessel(0, WARP_LAUNCH, WARP_SPIN);
      return b.bytes.slice();
    }
    if (state === 'live') {
      if (rate === 0 || !world) return undefined;
      // Pack the vessel holding the hopper's first live node.
      const nv = world.vessels().nodeVessel;
      const v = nv[0];
      let first = -1;
      for (let i = 0; i < nv.length; i++) if (nv[i] === v) { first = i; break; }
      if (first < 0) return undefined;
      node = first;
      packFirst(b);
      return b.bytes.slice();
    }
    if (state === 'packing') {
      const rec = world?.packed().find((r) => r.node === node);
      if (!rec || !world) return undefined;
      rails = new Rails(rec);
      packedAt = { rec, lengths: lengths(world), broken: brokenCount(world) };
      shapeGap = 0;
      unpacked = null;
      state = 'rails';
    }
    if (state !== 'rails' || !rails) return undefined;
    if (rate === 0) {
      b.unpackVessel(node, rails.velocity, rails.spin);
      unpacked = { height: rails.centre[1], energy: energyPerKg(rails.centre, rails.velocity), vessel: packedAt!.rec.vessel, broken: packedAt!.broken };
      state = 'live';
      return b.bytes.slice();
    }
    let dt = rate * DT;
    const floor = rails.toFloor();
    if (floor <= dt) {
      dt = floor;
      rate = 0;
    }
    const from = rails.centre;
    rails.advance(dt);
    const shift = sub(rails.centre, from);
    // The step's move: about the centre it packed at last, turned by the spin over the step; then out and in again.
    b.setMove(shift, turnOf(rails.spin, dt));
    b.unpackVessel(node, rails.velocity, rails.spin);
    b.packVessel(node);
    jump = add(jump, shift);
    jumped = true;
    return b.bytes.slice();
  };

  const line = (): string => {
    if (!world) return '';
    if (state === 'rails' && rails && packedAt) {
      // The shape on rails: every intact beam's length against the pack's, read off the core.
      const now = lengths(world);
      for (let i = 0; i < now.length; i++) {
        const d = Math.abs(now[i]! - packedAt.lengths[i]!);
        if (d > shapeGap) shapeGap = d;
      }
      const v = Math.hypot(...rails.velocity);
      return ` · <b>${rate > 0 ? `warp ${rate}×` : 'packed'}</b> · rails ${rails.t.toFixed(0)} s · height ${km(rails.centre[1])} · speed ${(v / 1000).toFixed(2)} km/s · shape held to ${sci(shapeGap)} m`;
    }
    if (state === 'packing') return ' · packing…';
    if (unpacked && packedAt) {
      const p: VesselProps | undefined = (() => {
        try {
          return world!.vesselProps(unpacked!.vessel);
        } catch {
          return undefined;
        }
      })();
      const c = world.positions();
      let e = NaN;
      if (p && p.mass > 0) {
        // Height of the vessel's centre now, from the core's positions over its nodes.
        const nv = world.vessels().nodeVessel;
        let y = 0;
        let n = 0;
        for (let i = 0; i < nv.length; i++) if (nv[i] === unpacked.vessel) { y += c[3 * i + 1]!; n++; }
        const vel: V3 = [p.momentum[0] / p.mass, p.momentum[1] / p.mass, p.momentum[2] / p.mass];
        e = energyPerKg([0, n > 0 ? y / n : 0, 0], vel);
      }
      const e0 = energyPerKg(packedAt.rec.centre, packedAt.rec.velocity);
      const breaks = brokenCount(world) - unpacked.broken;
      return ` · <b>unpacked</b> at ${km(unpacked.height)} · energy per kg at pack ${(e0 / 1e6).toFixed(3)} MJ, now ${Number.isFinite(e) ? (e / 1e6).toFixed(3) : '?'} MJ · shape held to ${sci(shapeGap)} m on rails · beams broken since pack ${breaks}`;
    }
    return ' · live: press a Warp button';
  };

  const scenario: WarpScenario = {
    kind: WARP_KIND,
    flight,
    script: null,
    steps: null,
    raw,
    mech,
    bind(w) {
      world = w;
    },
    teleport: {
      take(): Jump | null {
        if (!jumped) return null;
        const j: Jump = { shift: jump, ground: false };
        jump = [0, 0, 0];
        jumped = false;
        return j;
      },
    },
    warp: { line },
    counts: 'the hopper on rails',
    view: [10, 5, 13],
  };
  return scenario;
}
