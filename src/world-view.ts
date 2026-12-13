/**
 * Purpose: what a page's scripts see of a world that runs in a worker (plan 008, phase 8.11a): the
 * few reads a pilot, the load meter and the status line make, held as the copies the last frame
 * gathered.
 * Value: the scripts keep their synchronous signature (`commands(batch, world, step)`), and in Node
 * a real `World` still fits the same type, so the headless runs and the page read the same numbers.
 */

import type { AeroView, ErosionRow, PackedVessel, SleepView, VesselProps, VesselView } from './core.ts';
import type { Snapshot, World } from './world.ts';

/** The reads the page's scripts and status numbers make of a world. */
export type WorldReads = Pick<World, 'positions' | 'vessels' | 'vesselProps' | 'sleep' | 'snapshot' | 'packed' | 'erosion'>;

/** What a frame gathered, any part of it. */
export interface ViewData {
  positions?: Float64Array;
  vessels?: VesselView;
  /** Every vessel's props, in vessel order (`vesselPropsAll`). */
  props?: VesselProps[];
  sleep?: SleepView;
  snap?: Snapshot;
  aero?: AeroView;
  /** The packed vessels (`packed`, plan 025, 25.6). */
  packed?: PackedVessel[];
  /** The last step's erosion table (`erosion`, plan 030, 30.7). */
  erosion?: ErosionRow[];
}

/** A `WorldReads` over copies; `update` swaps in the newest. Reading what was never gathered throws. */
export class WorldView implements WorldReads {
  #d: ViewData = {};

  update(d: ViewData): void {
    this.#d = { ...this.#d, ...d };
  }

  #need<K extends keyof ViewData>(k: K): NonNullable<ViewData[K]> {
    const v = this.#d[k];
    if (v === undefined) throw new Error(`the page did not gather ${k} for this step`);
    return v as NonNullable<ViewData[K]>;
  }

  positions(): Float64Array {
    return this.#need('positions');
  }

  vessels(): VesselView {
    return this.#need('vessels');
  }

  vesselProps(vessel: number): VesselProps {
    const p = this.#need('props')[vessel];
    if (!p) throw new Error(`no vessel ${vessel}`);
    return p;
  }

  sleep(): SleepView {
    return this.#need('sleep');
  }

  snapshot(): Snapshot {
    return this.#need('snap');
  }

  aero(): AeroView {
    return this.#need('aero');
  }

  packed(): PackedVessel[] {
    return this.#need('packed');
  }

  erosion(): ErosionRow[] {
    return this.#need('erosion');
  }
}
