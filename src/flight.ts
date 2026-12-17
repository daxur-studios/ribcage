/**
 * Purpose: the flight scenario for a craft: put a craft file on the landing pad and play a
 * throttle script into it as commands, step by step, the way `liveBridgeCommands` plays a truck.
 * Value: the headless lift-off (milestone 4.7) and the craft page (4.9) run the same code, so
 * what a test measures is what the page shows, and a recorded flight is just the command lists.
 *
 * A script is a list of "from this step, set this throttle" keys. Every thruster of the craft gets
 * the key's throttle (a craft with two engines can be given a script per engine later). The
 * commands carry numbers only, so the same script always gives the same bytes.
 */

import { CommandBatch } from './commands.ts';
import { loadCraft, type LoadedCraft } from './parts/craft-file.ts';
import { compileCraft, type CompileCraftOptions } from './parts/assemble.ts';
import { compileTerrain, landingField, type Terrain } from './terrain.ts';

/** From step `step` (0-based, applied before that step) every thruster is set to `throttle`, 0 to 1. */
export interface ThrottleKey {
  step: number;
  throttle: number;
}

/** A script is keys in increasing step order; between keys the throttle stays as last set. */
export type ThrottleScript = readonly ThrottleKey[];

/** Checks a script: whole steps in strictly increasing order, throttles from 0 to 1. Throws saying which key is wrong. */
export function checkScript(script: ThrottleScript): void {
  let last = -1;
  for (const [i, k] of script.entries()) {
    if (!Number.isInteger(k.step) || k.step < 0) throw new Error(`throttle key ${i}: step ${k.step} is not a whole number from 0`);
    if (k.step <= last) throw new Error(`throttle key ${i}: step ${k.step} is not after step ${last}`);
    if (!(k.throttle >= 0 && k.throttle <= 1)) throw new Error(`throttle key ${i}: throttle ${k.throttle} is not from 0 to 1`);
    last = k.step;
  }
}

/** A craft placed for flight: its commands for step 0 and what a test or the page needs to read it. */
export interface Flight {
  loaded: LoadedCraft;
  field: Terrain;
  /** The setup commands (list 0): the landing field, then the craft with its thrusters. */
  setup: CommandBatch;
  /** How many thrusters the craft has (the throttle commands set thrusters `0 .. thrusterCount - 1`). */
  thrusterCount: number;
  /** The core's segment number for each craft segment, when the setup carries segment commands. */
  segmentOf: number[] | null;
}

/** Options of the flight and landing scenarios. */
export interface FlightOptions {
  /**
   * Make the craft's never-live segments (the engine and pod) rigid bodies at spawn (default true
   * from plan 005, phase 5.4). `false` rebuilds the all-live craft: no segment commands, so the
   * setup is byte for byte the one the committed all-live hard landing was recorded from.
   */
  rigid?: boolean;
  /** Send the segment commands (default: the same as `rigid`). `rigid` needs them. */
  segments?: boolean;
  /**
   * Let barely loaded segments sleep (`CMD_SET_SLEEPING`, plan 005, phase 5.8). Default: the
   * same as `rigid`, from phase 5.9, where the equivalence test (`test/equivalence.test.ts`)
   * showed it tells the same story as all-live. Needs the segment commands; ignored without them.
   */
  sleeping?: boolean;
  /**
   * Send the air and the body stations (`compileCraft`'s `aero`; plan 006, phase 6.3). Default: the
   * same as `rigid`, so the all-live rebuild (`rigid: false`) stays the committed all-live
   * scenario; `aero: false` keeps the 5.10 hop. Use 'world' to inherit air.
   */
  aero?: CompileCraftOptions['aero'];
  /**
   * Send the hull (`compileCraft`'s `hull`; plan 007, phase 7.5). Default false, so every earlier
   * flight sets up byte for byte as before; water scenes turn it on.
   */
  hull?: boolean;
  /**
   * Send the wheels (`compileCraft`'s `wheelContact`; plan 014, phase 14.3): each wheel meets the ground as a
   * true circle. Default false, so every earlier flight sets up byte for byte as before. Needs `rigid`.
   */
  wheelContact?: boolean;
  /**
   * Send the collision surface, the part tags and self-collision on (`compileCraft`'s `collide`, plan
   * 016, 16.7). Default false, so every earlier flight sets up byte for byte as before.
   */
  collide?: boolean;
  /** With `collide`: `false` leaves self-collision off (the page's toggle). Default: on with `collide`. */
  selfCollide?: boolean;
  /**
   * `prepareDrop` only: check the craft can stand as placed (`assertStance`, src/pose.ts) and throw
   * a `StanceError` with its pose if not. Default true; `false` for a scene that means to drop a
   * craft on its side or its nose. Sends nothing, so no setup changes.
   */
  stance?: boolean;
}

/** Loads a craft file and builds its setup on the landing field. Throws what `loadCraft` throws. */
export function prepareFlight(craftText: string, field: Terrain = landingField(), options: FlightOptions = {}): Flight {
  const loaded = loadCraft(craftText);
  const setup = new CommandBatch();
  compileTerrain(setup, field);
  const rigid = options.rigid ?? true;
  const segments = options.segments ?? rigid;
  const segmentOf = compileCraft(setup, loaded.craft, { segments, rigid, aero: options.aero ?? rigid, hull: options.hull ?? false, wheelContact: options.wheelContact ?? false, ...(options.collide ? { collide: true, selfCollide: options.selfCollide ?? true } : {}) });
  if (segments && (options.sleeping ?? rigid)) setup.setSleeping(true);
  return { loaded, field, setup, thrusterCount: loaded.craft.thrusters.length, segmentOf };
}

/**
 * Appends the commands for step `step` of a flight: the throttle of the key that starts on this
 * step, if there is one, set on every thruster. Nothing else is added, so a step with no key
 * adds no records.
 */
export function flightCommands(batch: CommandBatch, flight: Flight, script: ThrottleScript, step: number): void {
  for (const k of script) {
    if (k.step === step) {
      for (let t = 0; t < flight.thrusterCount; t++) batch.setThrottle(t, k.throttle);
      return;
    }
    if (k.step > step) return;
  }
}
