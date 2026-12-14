/**
 * Purpose: plan 023, phase 23.8: builds the control parts a craft file names (`controls`, version
 * 5) onto a flight's setup, and sends its control actions. The gimbal, the chute, the airbrake and
 * the control panel (a flap, an aileron or a grid fin's lattice) are the builders of 23.2 to 23.7;
 * this module only turns the file's part points into nodes and positions and calls them.
 * Value: a craft with its control parts is one file that the editor, the tests and a consuming game
 * share, and a recording of it replays with no host code: what is built is plain records, and an
 * action is plain joint and chute commands.
 *
 * The parts are built in file order after the craft's own records. Their node, beam, element and
 * joint numbers come from a dry run on a probe world, which also gives each hinge and anchor its
 * position as the craft stands (after any host pose, such as a plane's trim), so the file says
 * points, never coordinates. Each panel and airbrake is held at 0 from the start; a gimbal's
 * reference node is the first node of its engine part off the thrust line.
 */

import { CommandBatch, JOINT_SERVO } from '../commands.ts';
import type { Core } from '../core.ts';
import { World } from '../world.ts';
import { addAirbrake, driveAirbrake, type AirbrakeParts } from './airbrake.ts';
import type { Craft } from './assemble.ts';
import { addChute, chuteBase, type ChuteBase, type ChuteParts } from './chute.ts';
import { addControlPanel, driveControlPanel, type ControlPanelMount, type ControlPanelParts } from './control-surface.ts';
import type { CraftControl, CraftControlAction, CraftFile, CraftHinged } from './craft-file.ts';

type V3 = readonly [number, number, number];

/** A built airbrake: its parts and the core's number for its joint. */
export interface BuiltAirbrake extends AirbrakeParts {
  joint: number;
}

/** A built panel: its parts and the core's numbers for its two servo joints. */
export interface BuiltPanel extends ControlPanelParts {
  joints: [number, number];
}

/** What `buildControls` built, by control id. */
export interface BuiltControls {
  controls: readonly CraftControl[];
  actions: readonly CraftControlAction[];
  chutes: Map<string, ChuteParts>;
  airbrakes: Map<string, BuiltAirbrake>;
  panels: Map<string, BuiltPanel>;
  /** Each gimbal's thruster. */
  gimbals: Map<string, number>;
  /** Every node the control parts added, in order (for a host that gives the craft a starting speed). */
  nodes: number[];
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** The craft node of part `id`'s point `point`. */
export function pointNode(craft: Craft, id: string, point: number): number {
  const entry = craft.tree.find((t) => t.id === id);
  if (!entry) throw new Error(`the craft has no part ${id}`);
  const n = entry.nodeOf[point];
  if (n === undefined) throw new Error(`part ${id} has no point ${point}`);
  return n;
}

/**
 * Appends the control parts of `file` to `setup`, whose records build `craft` (the file's craft, or
 * the host's posed copy of it). Throws if a record is refused.
 */
export function buildControls(core: Core, setup: CommandBatch, file: CraftFile, craft: Craft): BuiltControls {
  const built: BuiltControls = { controls: file.controls ?? [], actions: file.controlActions ?? [], chutes: new Map(), airbrakes: new Map(), panels: new Map(), gimbals: new Map(), nodes: [] };
  if (built.controls.length === 0) return built;
  // The probe is made at the first part with nodes (a gimbal needs none).
  let probe: World | null = null;
  let base: ChuteBase = { nodes: 0, beams: 0, elements: 0, groups: 0 };
  try {
    for (const c of built.controls) {
      if (c.type === 'gimbal') {
        const entry = craft.tree.find((t) => t.id === c.engine)!;
        const own = new Set(entry.nodeOf);
        const thruster = craft.thrusters.findIndex((t) => own.has(t.tail));
        if (thruster < 0) throw new Error(`gimbal ${c.id}: engine ${c.engine} has no thruster`);
        const t = craft.thrusters[thruster]!;
        const ref = [...own].find((i) => i !== t.tail && i !== t.head);
        if (ref === undefined) throw new Error(`gimbal ${c.id}: engine ${c.engine} has no node off its thrust line`);
        setup.setupGimbal(thruster, c.limit, c.rate, ref);
        built.gimbals.set(c.id, thruster);
        continue;
      }
      if (probe === null) {
        probe = new World(core);
        const first = probe.apply(setup);
        if (first.rejected > 0) throw new Error(`${first.rejected} craft records refused`);
        base = chuteBase(probe, setup, first);
      }
      const pos = probe.positions();
      const at = (i: number): V3 => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!];
      // Built twice from the same counts: once on the probe for the core's numbers, once into the setup.
      const add = (batch: CommandBatch) => {
        if (c.type === 'chute') {
          const anchor = pointNode(craft, c.at.part, c.at.point);
          return addChute(batch, base, anchor, at(anchor), c.spec, built.chutes.size);
        }
        const mount = mountOf(craft, c, at);
        return c.type === 'airbrake' ? addAirbrake(batch, base, mount, c.spec) : addControlPanel(batch, base, mount, c.spec);
      };
      const extra = new CommandBatch();
      const parts = add(extra);
      const result = probe.apply(extra);
      if (result.rejected > 0) throw new Error(`control ${c.id}: ${result.rejected} records refused`);
      add(setup);
      const counted = chuteBase(probe, extra, result);
      base = { nodes: counted.nodes, beams: counted.beams, elements: base.elements + counted.elements, groups: base.groups + counted.groups };
      built.nodes.push(...parts.nodes);
      if (c.type === 'chute') built.chutes.set(c.id, parts as ChuteParts);
      else if (c.type === 'airbrake') {
        const p = parts as AirbrakeParts;
        const joint = result.results[p.jointRecord]!;
        driveAirbrake(setup, joint, c.spec, false);
        built.airbrakes.set(c.id, { ...p, joint });
      } else {
        const p = parts as ControlPanelParts;
        const joints: [number, number] = [result.results[p.jointRecord]!, result.results[p.farJointRecord]!];
        driveControlPanel(setup, joints, c.spec, 0);
        built.panels.set(c.id, { ...p, joints });
      }
    }
  } finally {
    probe?.free();
  }
  return built;
}

/** A hinged control's mount as the craft stands: `up` is cross(hinge[1] - hinge[0], aft), so the file's hinge order says the side. */
function mountOf(craft: Craft, c: CraftHinged, at: (i: number) => V3): ControlPanelMount {
  const hinge = c.hinge.map((p) => pointNode(craft, c.part, p)) as [number, number];
  const [from, to] = c.aft.map((p) => at(pointNode(craft, c.part, p)));
  const aft = unit(sub(to!, from!));
  const p0 = at(hinge[0]);
  const p1 = at(hinge[1]);
  return { hinge, ref: pointNode(craft, c.part, c.ref), at: [p0, p1], aft, up: cross(sub(p1, p0), aft) };
}

/**
 * Appends the commands of control action `name` at `value`, in target order: a panel's two joints
 * or an airbrake's joint to an angle of value times scale at the spec's rate and cap, a chute to
 * open to value times scale over the target's seconds. Throws for an action the craft does not have.
 */
export function sendControlAction(batch: CommandBatch, built: BuiltControls, name: string, value: number): void {
  const action = built.actions.find((a) => a.name === name);
  if (action === undefined) throw new Error(`the craft has no control action ${JSON.stringify(name)}; it has ${built.actions.map((a) => a.name).join(', ') || 'none'}`);
  for (const t of action.targets) {
    const c = built.controls.find((k) => k.id === t.control)!;
    const v = value * t.scale;
    if (c.type === 'chute') batch.deployChute(built.chutes.get(c.id)!.chute, v, t.seconds!);
    else if (c.type === 'airbrake') batch.setJointTarget(built.airbrakes.get(c.id)!.joint, JOINT_SERVO, v, c.spec.rate, c.spec.cap);
    else if (c.type === 'panel') driveControlPanel(batch, built.panels.get(c.id)!.joints, c.spec, v);
  }
}
