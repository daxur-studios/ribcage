/**
 * Purpose: plan 025, phase 25.6 (Plan 013, 13.7's demo): the craft page's "Stability" group. Two of
 * Plan 013's scenes, each with structural damping off (before Plan 013) and on (the default since
 * 13.5): the owner's pinned wing, plucked at the tip, and a 20 m lattice tower pinned at its foot,
 * knocked sideways at its top. The status line shows how far the watched node still moves.
 * Value: the before-and-after the roadmap's 13.7 check asks to see: the same knock rings on for
 * tens of seconds without the damping pass and dies within a few seconds with it.
 *
 * Both are live beam craft (no rigid parts on the wing), so a knock that broke something would show.
 * Off sends a structural damping rate of 0 for every node at step 0; on keeps the assembler's default.
 */

import { CommandBatch } from './commands.ts';
import type { Scenario } from './craft-page.ts';
import { prepareFlight, type Flight } from './flight.ts';
import type { WorldReads } from './world-view.ts';

export const STABILITY_KINDS = ['ring-off', 'ring-on', 'tower-off', 'tower-on'] as const;
export type StabilityKind = (typeof STABILITY_KINDS)[number];
export const isStabilityKind = (k: string): k is StabilityKind => (STABILITY_KINDS as readonly string[]).includes(k);

/** The step the knock starts at: 2 s for the wing's release from rest under gravity to show first. */
export const KNOCK_AT = 120;
/** Steps the knock lasts, as a half sine. */
export const KNOCK_STEPS = 6;
/** Total upward force on the wing's outer bay, N: lifts the tip about 20 cm, inside the spar's elastic range. */
export const WING_PLUCK_N = 6000;
/** Total sideways force on the tower's top, N. */
export const TOWER_KNOCK_N = 8000;
/** The window the status line measures movement over, in steps (1 s). */
const WINDOW = 60;

/** The owner's wing of Plan 013 (span 5 m, 5 bays, aluminium, spar 3e-5 m², 600 kg) on a 4.5 m fuselage truss. */
export const PINNED_WING_CRAFT = JSON.stringify({
  format: 'ribcage-craft',
  version: 1,
  root: 'fuselage',
  place: { x: 0, y: 6, z: 0, yaw: 0, pitch: 0 },
  parts: [
    { id: 'fuselage', type: 'truss', params: { section: 'square', length: 4.5, width: 0.5, bays: 3, material: 'aluminium', memberArea: 0.0014, mass: 500 } },
    { id: 'wing', type: 'wing', params: { span: 5, chord: 1.5, taper: 0.7, thickness: 0.5, bays: 5, material: 'aluminium', sparArea: 3e-5, skinArea: 0.00004, mass: 600 } },
  ],
  joins: [{ child: 'wing', childPort: 'mount', parent: 'fuselage', parentPort: 'side-2-3', clock: 0 }],
});

/**
 * A 20 m lattice tower (one truss part, 10 bays, aluminium), its foot pinned to the ground: Plan 013's
 * standing tower as a craft. The sway is the lattice bending, which the damping pass is for (a free
 * stack rocking on the pad as a whole is rigid motion, which it leaves alone by design).
 */
export const TOWER_CRAFT = JSON.stringify({
  format: 'ribcage-craft',
  version: 1,
  root: 'tower',
  place: { x: 0, y: 0.5, z: 0, yaw: 0 },
  parts: [{ id: 'tower', type: 'truss', params: { section: 'square', length: 20, width: 1.5, bays: 10, material: 'aluminium', memberArea: 0.0002, mass: 2000 } }],
  joins: [],
});

export interface StabilityScenario extends Scenario {
  line(): string;
  /** The watched node's half peak-to-peak movement over the last second, metres (the status line's number). */
  movement(): number;
}

interface Setup {
  flight: Flight;
  /** Nodes held still: the wing's fuselage, the tower's foot. */
  pinned: number[];
  /** Node, force share and direction of the knock. */
  knock: { node: number; share: number }[];
  axis: 0 | 1;
  force: number;
  /** The node whose movement the status line reports, and along which axis. */
  watch: number;
  what: string;
}

function wingSetup(): Setup {
  const flight = prepareFlight(PINNED_WING_CRAFT, undefined, { rigid: false, segments: false, aero: false, sleeping: false });
  const craft = flight.loaded.craft;
  const fus = new Set(craft.tree.find((t) => t.id === 'fuselage')!.nodeOf);
  const own = [...new Set(craft.tree.find((t) => t.id === 'wing')!.nodeOf)].filter((n) => !fus.has(n));
  const reach = (i: number): number => Math.hypot(craft.nodes[i]!.x, craft.nodes[i]!.z);
  const far = Math.max(...own.map(reach));
  const tip = own.reduce((a, b) => (reach(b) > reach(a) ? b : a));
  const outer = own.filter((i) => reach(i) > far - 0.6);
  return { flight, pinned: [...fus], knock: outer.map((node) => ({ node, share: 1 / outer.length })), axis: 1, force: WING_PLUCK_N, watch: tip, what: 'wing tip' };
}

function towerSetup(): Setup {
  const flight = prepareFlight(TOWER_CRAFT, undefined, { rigid: false, segments: false, aero: false, sleeping: false });
  const craft = flight.loaded.craft;
  const ys = craft.nodes.map((n) => n.y);
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const foot = ys.flatMap((y, i) => (y < lo + 1e-3 ? [i] : []));
  const top = ys.flatMap((y, i) => (y > hi - 1e-3 ? [i] : []));
  return { flight, pinned: foot, knock: top.map((node) => ({ node, share: 1 / top.length })), axis: 0, force: TOWER_KNOCK_N, watch: top[0]!, what: 'tower top' };
}

/** The pinned wing or the pinned tower, structural damping off (`-off`) or at its default (`-on`). */
export function stabilityScenario(kind: StabilityKind): StabilityScenario {
  const s = kind.startsWith('ring') ? wingSetup() : towerSetup();
  const damped = kind.endsWith('-on');
  const nodes = s.flight.loaded.craft.nodes.length;
  let world: WorldReads | null = null;
  /** The watched coordinate per step, a ring of the last second. */
  const seen = new Float64Array(WINDOW);
  let count = 0;
  let step = -1;
  let peak = 0;

  const raw = (st: number): Uint8Array | undefined => {
    step = st;
    // The page asks for each step's commands once, before the step: sample the state the last step left.
    if (world && st > 0) {
      seen[count % WINDOW] = world.positions()[3 * s.watch + s.axis]!;
      count++;
    }
    const b = new CommandBatch();
    if (st === 0) {
      for (const n of s.pinned) b.setInvMass(n, 0);
      if (!damped) b.setStructDamp(0, nodes, 0);
    }
    if (st >= KNOCK_AT && st < KNOCK_AT + KNOCK_STEPS) {
      const shape = Math.sin((Math.PI * (st - KNOCK_AT + 0.5)) / KNOCK_STEPS);
      for (const { node, share } of s.knock) {
        const f = s.force * share * shape;
        b.addForce(node, s.axis === 0 ? f : 0, s.axis === 1 ? f : 0, 0);
      }
    }
    return b.count > 0 ? b.bytes.slice() : undefined;
  };

  const movement = (): number => {
    const n = Math.min(count, WINDOW);
    if (n === 0) return 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < n; i++) {
      lo = Math.min(lo, seen[i]!);
      hi = Math.max(hi, seen[i]!);
    }
    return (hi - lo) / 2;
  };

  const mm = (m: number): string => (m >= 0.1 ? `${(m * 100).toFixed(1)} cm` : `${(m * 1000).toFixed(m >= 0.001 ? 1 : 3)} mm`);
  const line = (): string => {
    const m = movement();
    if (step >= KNOCK_AT) peak = Math.max(peak, m);
    const label = damped ? 'damping <b>on</b>' : 'damping <b>off</b>';
    if (step < KNOCK_AT) return ` · ${label} · knock at ${(KNOCK_AT / 60).toFixed(0)} s · ${s.what} moving ±${mm(m)}`;
    const t = (step - KNOCK_AT) / 60;
    return ` · ${label} · ${t.toFixed(1)} s after the knock · ${s.what} moving ±${mm(m)} (peak ±${mm(peak)})`;
  };

  return {
    kind,
    flight: s.flight,
    script: null,
    steps: null,
    raw,
    bind(w) {
      world = w;
    },
    line,
    movement,
    counts: kind.startsWith('ring') ? 'the pinned wing' : 'the pinned tower',
    view: kind.startsWith('ring') ? [3, 4, 14] : [22, 4, 30],
    slowMo: false,
  };
}
