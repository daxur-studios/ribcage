/**
 * Purpose: the RCS block (plan 023, phase 23.2): a four-way cluster of small thrusters on a mount
 * patch the size of a hopper leg's, written as custom-part data the way the grid fin is. Four
 * nozzles stand round a hub; each thruster pushes from its nozzle toward the hub, so the block
 * pushes the craft away from the nozzle that fires, as a real one's exhaust does.
 * Value: the part a host fires in short pulses to turn a craft without its main engine; it uses
 * the core's thrusters and throttle as they are, so it needs no command of its own (ER 023, 23.0).
 *
 * Frame (the leg's and the grid fin's): the mount patch is in the plane x = 0 centred on the
 * origin, outward is +x, the tangent from the first mount point to the second is +z, up is +y. The
 * hub and the four nozzles are in the plane x = `OUT`, the nozzles `ARM` from the hub along ±z
 * and ±y. Thruster order: nozzle +z, −z, +y, −y, so thruster 0 pushes toward −z.
 */

import type { CustomMember, CustomParams, CustomPoint } from './custom.ts';
import type { CraftFile, CraftPartSpec } from './craft-file.ts';
import { GRID_FIN_MOUNT } from './grid-fin.ts';
import type { V3 } from './part.ts';

/** How far the block's hub stands out from the wall, metres. */
const OUT = 0.25;
/** Hub to nozzle, metres. */
const ARM = 0.15;
/** Each nozzle's thrust, newtons **[assumption]**: a small cold-gas or monopropellant thruster. */
export const RCS_THRUST = 200;
/** The nozzles in thruster order, and the way each pushes in the block's frame. */
export const RCS_NOZZLES = ['zp', 'zn', 'yp', 'yn'] as const;

/** The block's params: member area in m², point masses in kg (63 kg in all, propellant included; no point lighter than the craft budget allows beside a tank). */
export function rcsParams(thrust = RCS_THRUST, memberArea = 0.0001, mountMass = 7, hubMass = 7, nozzleMass = 7): CustomParams {
  const w = GRID_FIN_MOUNT.width / 2;
  const h = GRID_FIN_MOUNT.height / 2;
  const points: CustomPoint[] = [];
  const add = (id: string, at: V3, mass: number): void => {
    points.push({ id, at, mass });
  };
  add('m0', [0, -h, -w], mountMass);
  add('m1', [0, -h, w], mountMass);
  add('m2', [0, h, w], mountMass);
  add('m3', [0, h, -w], mountMass);
  add('hub', [OUT, 0, 0], hubMass);
  add('zp', [OUT, 0, ARM], nozzleMass);
  add('zn', [OUT, 0, -ARM], nozzleMass);
  add('yp', [OUT, ARM, 0], nozzleMass);
  add('yn', [OUT, -ARM, 0], nozzleMass);

  const members: CustomMember[] = [];
  const m = (a: string, b: string): void => {
    members.push({ a, b, area: memberArea });
  };
  // The mount's square and one diagonal.
  m('m0', 'm1');
  m('m1', 'm2');
  m('m2', 'm3');
  m('m3', 'm0');
  m('m0', 'm2');
  // The hub to every mount corner, and every nozzle to the hub, its two neighbours and every corner.
  for (const c of ['m0', 'm1', 'm2', 'm3']) m('hub', c);
  const ring = ['zp', 'yp', 'zn', 'yn'];
  for (const [k, n] of ring.entries()) {
    m('hub', n);
    m(n, ring[(k + 1) % ring.length]!);
    for (const c of ['m0', 'm1', 'm2', 'm3']) m(n, c);
  }
  return {
    material: 'aluminium',
    points,
    members,
    patches: [{ id: 'mount', points: ['m0', 'm1', 'm3', 'm2'] }],
    thrusters: RCS_NOZZLES.map((n) => ({ tail: n, head: 'hub', maxThrust: thrust })),
  };
}

/** Where the four blocks stand: the top bay of the hopper's tank, a quarter turn apart (the grid fins' ports). */
export const RCS_PORTS = ['side-3-0', 'side-3-2', 'side-3-4', 'side-3-6'] as const;

/** The hopper with four RCS blocks on the top bay of its tank, `rcs0` to `rcs3` after its own parts. */
export function rcsHopper(hopper: CraftFile): CraftFile {
  return {
    ...hopper,
    parts: [...hopper.parts, ...RCS_PORTS.map((_, k): CraftPartSpec => ({ id: `rcs${k}`, type: 'custom', params: rcsParams() }))],
    joins: [...hopper.joins, ...RCS_PORTS.map((port, k) => ({ child: `rcs${k}`, childPort: 'mount', parent: hopper.root, parentPort: port, clock: 0 }))],
  };
}
