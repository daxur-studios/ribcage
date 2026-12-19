/**
 * Purpose: the propellant table of plan 022, phase 22.3: how much a tank of each fuel kind blasts
 * when it fails, and the numbers that decide whether it fails and whether it blasts or bursts.
 * Value: one place for the figures a craft's tanks are tagged with (`tagTank`), with their
 * sources, so a scene, a test and a game agree.
 *
 * **TNT equivalence** (kg of TNT per kg of propellant, fully mixed):
 *  - kerolox (RP-1 and liquid oxygen) 0.20, from the FAA's explosive-equivalent table for
 *    launch-site siting (14 CFR Part 420, Appendix E: LO2/RP-1, 20%);
 *  - hydrolox (liquid hydrogen and liquid oxygen) 0.60, from the same lineage of Department of
 *    Defense siting rules (DoD 6055.9-STD, built on the Project PYRO measurements: LO2/LH2, 60%
 *    for siting);
 *  - jet fuel 0.10, an **[assumption]**: a fuel with air for its oxidiser mixes far less on a
 *    crash than a stage with its own oxidiser; no single source gives one figure.
 *  Project PYRO (the 1960s Air Force and NASA tests of tanks of propellant dropped and ruptured on
 *  purpose) found that measured yields scale with how far fuel and oxidiser mix before they
 *  ignite, and that a hard impact mixes far more than a tank that only splits. The mixing curve
 *  below is that finding in its simplest form.
 *
 * **The rest are choices for a game** (the plan's "stated" numbers), each an **[assumption]**:
 *  - `ruptureSpeed` 10 m/s: a full tank hitting anything at this speed or more splits;
 *  - `mixLo` 20 and `mixHi` 40 m/s: the mixing share rises from 0 at 20 m/s to 1 at 40 m/s, so a
 *    tank crashing at 40 m/s always blasts with all its fuel and one at 20 m/s or less only bursts.
 *    Between them a deterministic spread hashed from the step and the tank decides;
 *  - `skin` 20 kg/m²: a thin metal wall plus the fuel just behind it. A blast's impulse over it is
 *    the speed the wall is thrown at, so 200 Pa·s ruptures a tank and 800 Pa·s blasts it fully. A
 *    200 kg TNT blast gives that within about 10 m and ruptures out to about 50 m (a full rocket
 *    tank's 300 kg, to about 70 m), so tanks standing together go up in a chain;
 *  - `share` 0.3: a tank with three tenths of its own beams broken in flight ruptures.
 *
 * **Fires** (plan 035, phase 35.2b; `TANK_FIRES`), all **[assumption]** drafts:
 *  - `heat`: the fuel's heat of combustion times the 5% of it taken to land on the craft. Kerosene
 *    gives 43 MJ/kg in air; with its own oxidiser in the same tank a kg of kerolox holds about
 *    0.28 kg of fuel and of hydrolox 0.14 kg at 120 MJ/kg;
 *  - `leakSpeed` 4 and `sparkSpeed` 7 m/s, both below `ruptureSpeed`, so a craft can land badly
 *    enough to leak, worse and burn, worse still and burst;
 *  - `ignition` 500 K and `cookOff` 900 K, where the fuel lights on a hot wall and where the wall
 *    gives way; a cook-off's `cookMix` 0.1 makes a small blast.
 */

import type { CommandBatch, TankExplosive, TankFire } from './commands.ts';

/** The propellant kinds. */
export type PropellantKind = 'kerolox' | 'hydrolox' | 'jet';

/** Rupture, mixing, skin and share shared by every kind (see the file note). */
const COMMON: Omit<TankExplosive, 'tnt'> = { ruptureSpeed: 10, mixLo: 20, mixHi: 40, skin: 20, share: 0.3 };

/** The table: each kind's numbers for `CommandBatch.setTankExplosive`. */
export const PROPELLANTS: Readonly<Record<PropellantKind, Readonly<TankExplosive>>> = {
  kerolox: { tnt: 0.2, ...COMMON },
  hydrolox: { tnt: 0.6, ...COMMON },
  jet: { tnt: 0.1, ...COMMON },
};

/** Tags world tank `tank` as holding propellant `kind` (plan 022, phase 22.3). */
export function tagTank(batch: CommandBatch, tank: number, kind: PropellantKind): number {
  return batch.setTankExplosive(tank, PROPELLANTS[kind]);
}

const FIRE: Omit<TankFire, 'heat' | 'leakRate'> = { leakSpeed: 4, sparkSpeed: 7, ignition: 500, cookOff: 900, cookMix: 0.1 };

/** Each kind's fire, for `CommandBatch.setTankFire`; the leak's rate is the caller's. */
export const TANK_FIRES: Readonly<Record<PropellantKind, Readonly<Omit<TankFire, 'leakRate'>>>> = {
  kerolox: { ...FIRE, heat: 0.28 * 43e6 * 0.05, ownOxidiser: true },
  hydrolox: { ...FIRE, heat: 0.14 * 120e6 * 0.05, ownOxidiser: true, specificHeat: 4000 },
  jet: { ...FIRE, heat: 43e6 * 0.05 },
};

/**
 * Lets world tank `tank` of propellant `kind` leak and burn, losing `leakRate` kg/s once it does.
 * With `tagTank` as well, a wall that gets too hot sets the rest off.
 */
export function tagTankFire(batch: CommandBatch, tank: number, kind: PropellantKind, leakRate: number): number {
  return batch.setTankFire(tank, { ...TANK_FIRES[kind], leakRate });
}

/** The blast a tank of `fuel` kg of `kind` gives with mixing share `mix`, kg of TNT. */
export function tankYield(fuel: number, kind: PropellantKind, mix = 1): number {
  return fuel * PROPELLANTS[kind].tnt * mix;
}
