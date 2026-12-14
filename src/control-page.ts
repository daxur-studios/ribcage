/**
 * Purpose: the craft page's control-part scenes (plan 023, phase 23.9): "Gimbal hold" and "Grid fin
 * steering" in the Rockets group, "RCS turn" and "Moving surfaces" in the Control group, and
 * "Airbrake", "Chute landing" and "Chute torn" in the Flight group, each with a button for every
 * action its craft has.
 * Value: each scene is built by its own test's helpers and runs its timeline or controller step for
 * step as that test does, so the page shows what the tests checked; `test/control-page.test.ts`
 * runs every scene here in Node through the page's loop and lands on the headless runs' hashes.
 *
 * Every scene reads positions, so each binds the page's world view and the page sends it one step
 * at a time. The controllers read the positions after a step and send the next step's commands, as
 * in the headless runs. A button press is added after the scene's own commands; a press that takes
 * a part out of the controller's hands (a fin angle, a flap angle) stops the timeline for that part.
 *
 * Control parts add nodes the craft file's craft does not have (canopies, panels): the page checks
 * the world's node count against the craft's, so the scenes hand it the craft with those nodes
 * appended where a probe world puts them.
 */

import { AIRBRAKE_PLAN, prepareAirbrake } from './airbrake-scene.ts';
import { CHUTE_LANDING, CHUTE_TORN, chuteCraftFile, type ChutePlan } from './chute-scene.ts';
import { CommandBatch } from './commands.ts';
import { PHASE, prepareSurfaces, SURFACE_PANEL, SURFACE_PHASES } from './control-surface-scene.ts';
import type { Core } from './core.ts';
import type { Scenario } from './craft-page.ts';
import { prepareFlight, type Flight } from './flight.ts';
import { GimbalController, leanOf, prepareGimbalRocket } from './gimbal-scene.ts';
import { GRID_DROP, pdSteer, prepareGridFinDrop, type GridReading, type GridSteer } from './grid-fin-scene.ts';
import { partNodes } from './landing.ts';
import type { Mech } from './mech-scenes.ts';
import type { Craft } from './parts/assemble.ts';
import { driveControlPanel, type ControlPanelSpec } from './parts/control-surface.ts';
import { buildControls, sendControlAction, type BuiltControls } from './parts/controls.ts';
import { saveCraft, type LoadedCraft } from './parts/craft-file.ts';
import { headingOf, prepareRcsCraft, RcsController } from './rcs-scene.ts';
import { landingField, type Terrain } from './terrain.ts';
import { World } from './world.ts';
import type { WorldReads } from './world-view.ts';

export type ControlKind = 'gimbalhold' | 'gridfin' | 'rcsturn' | 'surfaces' | 'airbrake' | 'chuteland' | 'chutetorn';
export const CONTROL_KINDS: readonly ControlKind[] = ['gimbalhold', 'gridfin', 'rcsturn', 'surfaces', 'airbrake', 'chuteland', 'chutetorn'];

export function isControlKind(value: string): value is ControlKind {
  return (CONTROL_KINDS as readonly string[]).includes(value);
}

/** The craft files the scenes start from. */
export interface ControlTexts {
  hopperText?: string;
  planeText?: string;
  rocketText?: string;
}

const DEG = Math.PI / 180;
const deg = (r: number): string => (r / DEG).toFixed(1);

/**
 * The craft the page draws: `craft` with the nodes the setup adds past it appended, where a probe
 * world puts them (the page checks the world's node count against the craft's).
 */
function withSetupNodes(core: Core, craft: Craft, setup: CommandBatch): Craft {
  const w = new World(core);
  try {
    w.apply(setup);
    const n = w.nodeCount;
    if (n <= craft.nodes.length) return craft;
    const pos = w.positions();
    const extra = [];
    for (let i = craft.nodes.length; i < n; i++) extra.push({ x: pos[3 * i]!, y: pos[3 * i + 1]!, z: pos[3 * i + 2]!, mass: 1, radius: 0.05, segment: 0, surface: false });
    return { ...craft, nodes: [...craft.nodes, ...extra] } as Craft;
  } finally {
    w.free();
  }
}

function flightOf(core: Core, craft: Craft, field: Terrain, setup: CommandBatch): Flight {
  const drawn = withSetupNodes(core, craft, setup);
  return { loaded: { craft: drawn } as unknown as LoadedCraft, field, setup, thrusterCount: craft.thrusters.length, segmentOf: [] };
}

/** A bound world and the positions it stood at after the last step (`null` before the world is made). */
class Bound {
  world: WorldReads | null = null;
  bind = (w: WorldReads): void => {
    this.world = w;
  };
  pos(): Float64Array | null {
    return this.world ? this.world.positions() : null;
  }
}

const mean = (pos: Float64Array, ns: readonly number[], c: number): number => {
  let s = 0;
  for (const i of ns) s += pos[3 * i + c]!;
  return s / ns.length;
};

/** "Gimbal hold": the tall rocket lifts off in a 15 m/s side wind; the gimbal's controller holds it upright. */
function gimbalHold(core: Core, rocketText: string): Scenario {
  const rocket = prepareGimbalRocket(core, rocketText, true);
  const ctl = new GimbalController(rocket);
  const b = new Bound();
  let on = true;
  let centre = false;
  return {
    kind: 'gimbalhold',
    flight: flightOf(core, rocket.flight.loaded.craft, rocket.flight.field, rocket.flight.setup),
    script: (batch) => {
      const pos = b.pos();
      if (!pos) return;
      if (on) ctl.commands(pos, batch);
      else if (centre) {
        batch.setGimbal(0, 0, 0);
        ctl.last = [0, 0];
        centre = false;
      }
    },
    steps: null,
    bind: b.bind,
    mech: {
      controls: [{ id: 'gimbal', label: 'Gimbal off/on', title: 'Turn the gimbal controller off (the engine centres and the wind tips the rocket) or back on' }],
      press(_batch, id) {
        if (id !== 'gimbal') return;
        on = !on;
        if (!on) centre = true;
      },
    },
    keys: { g: () => 'gimbal' },
    line: () => {
      const pos = b.pos();
      if (!pos) return '';
      return `gimbal ${on ? 'on' : 'off'} · tilt ${deg(leanOf(rocket, pos).tilt)}° · engine ${deg(ctl.last[0])}°, ${deg(ctl.last[1])}° · height ${pos[3 * rocket.tip + 1]!.toFixed(0)} m`;
    },
    view: [30, 8, 30],
  };
}

/** "RCS turn": the hopper with four RCS blocks, in empty space, turns 90° on pulses and stops. */
function rcsTurn(core: Core, hopperText: string): Scenario {
  const craft = prepareRcsCraft(hopperText);
  const ctl = new RcsController(craft);
  const b = new Bound();
  let on = true;
  return {
    kind: 'rcsturn',
    flight: flightOf(core, craft.flight.loaded.craft, craft.flight.field, craft.flight.setup),
    script: (batch) => {
      const pos = b.pos();
      if (!pos) return;
      if (on) ctl.commands(pos, batch);
      else if (ctl.last !== 0) {
        for (const t of craft.thrusters) batch.setThrottle(t, 0);
        ctl.last = 0;
      }
    },
    steps: null,
    bind: b.bind,
    mech: {
      controls: [
        { id: 'left', label: 'Turn +90°', title: 'Move the heading the controller turns to by +90°' },
        { id: 'right', label: 'Turn −90°', title: 'Move the heading the controller turns to by −90°' },
        { id: 'rcs', label: 'RCS off/on', title: 'Stop every RCS nozzle (the craft keeps turning) or hand the craft back to the controller' },
      ],
      press(_batch, id) {
        if (id === 'left') ctl.target += Math.PI / 2;
        if (id === 'right') ctl.target -= Math.PI / 2;
        if (id === 'rcs') on = !on;
      },
    },
    keys: { q: () => 'left', e: () => 'right', r: () => 'rcs' },
    line: () => {
      const pos = b.pos();
      if (!pos) return '';
      return `RCS ${on ? 'on' : 'off'} · turned ${deg(ctl.yaw)}° of ${deg(ctl.target)}° · rate ${deg(ctl.rate)}°/s · heading ${deg(headingOf(craft, pos))}° · pulses ${ctl.pulses}`;
    },
    view: [10, 6, 10],
    slowMo: false,
  };
}

/** "Chute landing" and "Chute torn": the hopper with a packed chute on its pod, staged on the test's timeline. */
export function chute(core: Core, kind: 'chuteland' | 'chutetorn', hopperText: string, plan: ChutePlan = kind === 'chuteland' ? CHUTE_LANDING : CHUTE_TORN): Scenario {
  const file = chuteCraftFile(hopperText, plan);
  const flight = prepareFlight(saveCraft(file));
  const built = buildControls(core, flight.setup, flight.loaded.file, flight.loaded.craft);
  const pod = partNodes(flight.loaded.craft, 'pod');
  const fired = plan.stages.map(() => false);
  const b = new Bound();
  let last = NaN;
  let fall = 0;
  const fire = (batch: CommandBatch, k: number): void => {
    if (fired[k]) return;
    fired[k] = true;
    sendControlAction(batch, built, `stage${k}`, 1);
  };
  const labels = kind === 'chuteland' ? ['Reef', 'Open'] : ['Open'];
  return {
    kind,
    flight: flightOf(core, flight.loaded.craft, flight.field, flight.setup),
    script: (batch, step) => {
      plan.stages.forEach(([at], k) => {
        if (at === step) fire(batch, k);
      });
      const pos = b.pos();
      if (!pos) return;
      const y = mean(pos, pod, 1);
      if (!Number.isNaN(last)) fall = (last - y) * 60;
      last = y;
    },
    steps: null,
    bind: b.bind,
    mech: {
      controls: plan.stages.map(([, target, seconds], k) => ({
        id: `stage${k}`,
        label: labels[k]!,
        title: `Deploy the chute to ${Math.round(target * 100)}% over ${seconds} s (once; the timeline fires it at step ${plan.stages[k]![0]} if not pressed)`,
      })),
      press(batch, id) {
        const k = Number(id.replace('stage', ''));
        if (Number.isInteger(k) && k >= 0 && k < fired.length) fire(batch, k);
      },
    },
    keys: { c: () => `stage${Math.max(0, fired.indexOf(false))}` },
    line: () => {
      const pos = b.pos();
      if (!pos) return '';
      const state = fired.every(Boolean) ? 'chute open' : fired.some(Boolean) ? 'chute reefed' : 'chute packed';
      return `${state} · pod ${mean(pos, pod, 1).toFixed(0)} m up · falling ${fall.toFixed(1)} m/s`;
    },
    // The landing frames its open 70 m canopy from far off; the torn chute's canopy leaves, so it stays close.
    view: kind === 'chutetorn' ? [14, 6, 14] : [64, 22, 64],
    ...(kind === 'chutetorn' ? { slowMo: false as const } : {}),
  };
}

/** "Airbrake": the reference plane in level flight opens its airbrake at 1 s and stows it at 2.5 s. */
function airbrake(core: Core, planeText: string): Scenario {
  const a = prepareAirbrake(core, planeText);
  const b = new Bound();
  let open = false;
  let manual = false;
  let last: [number, number, number] | null = null;
  let speed = 0;
  const tail = a.flight.marks.tail;
  const nose = a.flight.marks.nose;
  const send = (batch: CommandBatch, v: 0 | 1): void => {
    sendControlAction(batch, a.built, 'airbrake', v);
    open = v === 1;
  };
  return {
    kind: 'airbrake',
    flight: flightOf(core, a.flight.craft, landingField(), a.setup),
    script: (batch, step) => {
      if (!manual && step === AIRBRAKE_PLAN.deploy) send(batch, 1);
      if (!manual && step === AIRBRAKE_PLAN.stow) send(batch, 0);
      const pos = b.pos();
      if (!pos) return;
      const p: [number, number, number] = [(pos[3 * tail]! + pos[3 * nose]!) / 2, (pos[3 * tail + 1]! + pos[3 * nose + 1]!) / 2, (pos[3 * tail + 2]! + pos[3 * nose + 2]!) / 2];
      if (last) speed = Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) * 60;
      last = p;
    },
    steps: null,
    bind: b.bind,
    mech: {
      controls: [
        { id: 'open', label: 'Open brake', title: 'Open the airbrake (the servo swings the panel into the flow)' },
        { id: 'stow', label: 'Stow brake', title: 'Stow the airbrake flat' },
      ],
      press(batch, id) {
        manual = true;
        if (id === 'open') send(batch, 1);
        if (id === 'stow') send(batch, 0);
      },
    },
    keys: { b: () => (open ? 'stow' : 'open') },
    line: () => `airbrake ${open ? 'open' : 'stowed'} · speed ${speed.toFixed(1)} m/s`,
    view: [-14, 4, 10],
    slowMo: false,
  };
}

/** "Moving surfaces": a wing on a stand in a 50 m/s wind; its flap and aileron run the test's timeline, then the flap tears off. */
function surfaces(core: Core): Scenario {
  const s = prepareSurfaces(true);
  // The servo joints are the probe world's results: a fresh world makes them in the same order.
  const probe = new World(core);
  let joints: (readonly [number, number])[];
  try {
    const applied = probe.apply(s.setup);
    joints = s.panels.map((p) => [applied.results[p.jointRecord]!, applied.results[p.farJointRecord]!] as const);
  } finally {
    probe.free();
  }
  const spec: ControlPanelSpec = { ...SURFACE_PANEL, aspect: s.part.aero[0]!.coef[1]! };
  const angles = [0, 0];
  const manual = [false, false];
  let torn = false;
  const drive = (batch: CommandBatch, k: number, a: number): void => {
    angles[k] = Math.max(-30, Math.min(30, a));
    driveControlPanel(batch, joints[k]!, spec, angles[k]! * DEG);
  };
  const tear = (batch: CommandBatch): void => {
    if (torn) return;
    torn = true;
    for (const j of joints[0]!) batch.setJointPinBreak(j, 1);
  };
  const craft = { ...s.part, tree: [], thrusters: [] } as unknown as Craft;
  return {
    kind: 'surfaces',
    flight: flightOf(core, craft, landingField(), s.setup),
    script: (batch, step) => {
      if (step % PHASE !== 0) return;
      const ph = SURFACE_PHASES[step / PHASE];
      if (!ph) return;
      if (!manual[0]) drive(batch, 0, ph.flap);
      if (!manual[1]) drive(batch, 1, ph.aileron);
      if (ph.tear) tear(batch);
    },
    steps: null,
    mech: {
      controls: [
        { id: 'flapdown', label: 'Flap +5°', title: 'Flap trailing edge 5° further down (to 30°)' },
        { id: 'flapup', label: 'Flap −5°', title: 'Flap trailing edge 5° further up (to −30°)' },
        { id: 'aildown', label: 'Aileron +5°', title: 'Aileron trailing edge 5° further down (to 30°)' },
        { id: 'ailup', label: 'Aileron −5°', title: 'Aileron trailing edge 5° further up (to −30°)' },
        { id: 'tear', label: 'Tear flap', title: "Break the flap's hinge pins: the flap tears off in the wind" },
      ],
      press(batch, id) {
        if (id === 'tear') return tear(batch);
        const k = id.startsWith('flap') ? 0 : 1;
        manual[k] = true;
        drive(batch, k, angles[k]! + (id.endsWith('down') ? 5 : -5));
      },
    },
    line: () => `flap ${torn ? 'torn off' : `${angles[0]}°`} · aileron ${angles[1]}°`,
    view: [4, 3, -8],
    subject: s.part.nodes.map((_, i) => i),
    slowMo: false,
  };
}

/** "Grid fin steering": a booster dropped from 1500 m steers on four grid fins to a point 40 m aside. */
export function gridFin(core: Core, hopperText: string, opts: { height?: number } = {}): Scenario {
  const steer = pdSteer();
  const { flight, pilot } = prepareGridFinDrop(core, hopperText, steer, { height: opts.height ?? GRID_DROP.height });
  const b = new Bound();
  let started = false;
  let mode: 'steer' | 'manual' = 'steer';
  let fins = 0;
  let sent: number[] = [0, 0, 0, 0];
  let read: GridReading | null = null;
  const hold: GridSteer = (s) => s.turn.map(() => fins);
  return {
    kind: 'gridfin',
    flight: flightOf(core, flight.loaded.craft, flight.field, flight.setup),
    script: (batch, step) => {
      const pos = b.pos();
      if (!pos) return;
      // The pilot reads the positions after step `step - 1` and sends the fins for step `step`, as the headless drop does.
      if (!started) {
        started = true;
        pilot.start(pos);
        return;
      }
      pilot.steer = mode === 'steer' ? steer : hold;
      read = pilot.after(pos, step - 1, batch);
      if (read.angles) sent = read.angles;
    },
    steps: null,
    bind: b.bind,
    mech: {
      controls: [
        { id: 'steer', label: 'Steer', title: 'Hand the fins to the controller, which steers for the target 40 m aside' },
        { id: 'up', label: 'Fins +10°', title: 'Take the fins from the controller and set all four 10° further one way (the booster rolls)' },
        { id: 'down', label: 'Fins −10°', title: 'Take the fins from the controller and set all four 10° further the other way' },
        { id: 'hold', label: 'Fins 0°', title: 'Take the fins from the controller and hold them straight' },
      ],
      press(_batch, id) {
        if (id === 'steer') return void (mode = 'steer');
        mode = 'manual';
        fins = id === 'hold' ? 0 : Math.max(-20 * DEG, Math.min(20 * DEG, fins + (id === 'up' ? 10 : -10) * DEG));
      },
    },
    keys: { f: () => (mode === 'steer' ? 'hold' : 'steer') },
    line: () => {
      if (!read) return '';
      const [x, y, z] = read.now;
      const state = read.touched ? 'landed' : mode === 'steer' ? 'steering' : 'by hand';
      return `fins ${state} ${sent.map(deg).join('/')}° · ${y.toFixed(0)} m up · off target ${Math.hypot(pilot.target - x, z).toFixed(1)} m · lean ${read.lean.toFixed(1)}° · falling ${(-read.vel[1]).toFixed(0)} m/s`;
    },
    view: [13, 5, 13],
  };
}

/** The control scene of `kind`, prepared on `core` (the page's main-thread core). */
export function controlScenario(kind: ControlKind, core: Core, texts: ControlTexts): Scenario {
  const need = (t: string | undefined, name: string): string => {
    if (!t) throw new Error(`the ${name} craft file has not loaded`);
    return t;
  };
  switch (kind) {
    case 'gimbalhold':
      return { ...gimbalHold(core, need(texts.rocketText, 'tall rocket')), slowMo: false };
    case 'rcsturn':
      return rcsTurn(core, need(texts.hopperText, 'hopper'));
    case 'chuteland':
    case 'chutetorn':
      return chute(core, kind, need(texts.hopperText, 'hopper'));
    case 'airbrake':
      return airbrake(core, need(texts.planeText, 'plane'));
    case 'surfaces':
      return surfaces(core);
    case 'gridfin':
      return gridFin(core, need(texts.hopperText, 'hopper'));
  }
}
