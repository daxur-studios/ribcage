// Plan 018, phase 18.5: a custom part (its skeleton as data in a version 4 craft file) loads,
// builds with the same compiler and budget as a generated part, joins a tank like a leg, and flies
// on a rocket; a bad export is refused with a reason; the file round-trips and earlier files keep
// their versions and bytes.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CommandBatch } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_FREEZE, EVENT_YIELD } from '../src/core.ts';
import { flightCommands, prepareFlight, type Flight } from '../src/flight.ts';
import { generatePart } from '../src/parts/contract.ts';
import { CraftFileError, loadCraft, parseCraft, saveCraft, type CraftFile } from '../src/parts/craft-file.ts';
import { customPart, type CustomParams } from '../src/parts/custom.ts';
import { GRID_FIN_MOUNT, GRID_FIN_PORTS, gridFinParams, gridFinRocket } from '../src/parts/grid-fin.ts';
import { PART_EXAMPLES } from '../src/parts/part-examples.ts';
import { RCS_NOZZLES, RCS_PORTS, RCS_THRUST, rcsHopper, rcsParams } from '../src/parts/rcs.ts';
import { partBudget, partMass } from '../src/parts/part.ts';
import { World } from '../src/world.ts';

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const ROCKET = fixture('grid-fin-rocket.craft.json');
const HOPPER = fixture('hopper.craft.json');
const WASM_PATH = new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url);

/** The rocket file with fin 0's params changed by `edit`, as text. */
function withFin(edit: (p: CustomParams) => void, version?: number): string {
  const raw = JSON.parse(ROCKET) as { version: number; parts: { id: string; params: CustomParams }[] };
  edit(raw.parts.find((p) => p.id === 'fin0')!.params);
  if (version !== undefined) raw.version = version;
  return JSON.stringify(raw);
}

function refused(text: string, code: string, reason: RegExp): void {
  assert.throws(
    () => loadCraft(text),
    (e: unknown) => {
      assert.ok(e instanceof CraftFileError, String(e));
      assert.equal(e.code, code, e.message);
      assert.match(e.message, reason);
      return true;
    },
  );
}

test('the grid fin builds from data within the part budget, with a mount patch the size of a leg\'s', () => {
  const { part, contract } = generatePart({ id: 'fin', type: 'custom', params: gridFinParams() });
  assert.equal(part.nodes.length, 28);
  assert.equal(part.beams.length, 104);
  const budget = partBudget(part);
  assert.ok(budget.withinBudget, budget.problems.join('; '));
  assert.ok(budget.substeps <= 24);
  assert.equal(partMass(part), 196);
  assert.deepEqual(contract.datums.map((d) => d.id), ['mount']);
  const mount = contract.datums[0]!;
  // The same patch as a leg's mount, so a fin stands wherever a leg can.
  const leg = generatePart(PART_EXAMPLES.leg).contract.datums.find((d) => d.id === 'mount')!;
  assert.ok(Math.abs(mount.size - leg.size) < 1e-12, `mount ${mount.size} against the leg's ${leg.size}`);
  assert.equal(GRID_FIN_MOUNT.width, (PART_EXAMPLES.leg.params as { mountWidth: number }).mountWidth);
  // Away from the centre of mass, which is out along +x: the patch faces back to the wall.
  assert.ok(mount.axis[0] < -0.99, `mount normal ${mount.axis.join(', ')}`);
});

test('the rocket file is version 4, is what the fixture script writes, and round-trips byte for byte', () => {
  const file = parseCraft(ROCKET);
  assert.match(ROCKET, /"version": 4,/);
  assert.equal(saveCraft(gridFinRocket(parseCraft(HOPPER))), ROCKET);
  assert.equal(saveCraft(file), ROCKET);
  assert.deepEqual(parseCraft(saveCraft(file)), file);
  const fins = file.parts.filter((p) => p.type === 'custom');
  assert.equal(fins.length, 4);
  for (const f of fins) assert.deepEqual(f.params, gridFinParams());
  // A file with no custom part is still written at its own version, byte for byte.
  assert.equal(saveCraft(parseCraft(HOPPER)), HOPPER);
  for (const name of ['plane.craft.json', 'tall-rocket.craft.json']) assert.equal(saveCraft(parseCraft(fixture(name))), fixture(name), name);
});

test('the fins join the tank on its top bay and send their air to the core', () => {
  const { craft } = loadCraft(ROCKET);
  const flight = prepareFlight(ROCKET);
  for (const [k, port] of GRID_FIN_PORTS.entries()) {
    assert.ok(craft.joints.every((j) => craft.tree[j.child]!.id !== `fin${k}`), `fin${k} is welded, not hinged`);
    assert.ok(loadCraft(ROCKET).file.joins.some((j) => j.child === `fin${k}` && j.parentPort === port));
  }
  // Every fin's declared station is in the craft's air, on its own nodes.
  const finAir = craft.aero.filter((e) => e.coef[1] === 0.6);
  assert.equal(finAir.length, 4);
  assert.equal(flight.thrusterCount, 1);
});

test('a bad export is refused with a reason', () => {
  // A member that names a point the part does not have.
  refused(withFin((p) => (p.members[7]!.b = 's9lo1')), 'bad-part', /fin0 \(custom\).*names point "s9lo1", which the part does not have/);
  // One point far heavier than the rest: the node mass ratio budget.
  refused(withFin((p) => (p.points[10]!.mass = 500)), 'bad-part', /over budget: the heaviest node is .* times the lightest/);
  // A skin quad over a whole grid cell: the gap rule.
  refused(
    withFin((p) => {
      for (const id of ['s0lo0', 's0lo2', 's1lo0', 's1lo2']) p.points.find((q) => q.id === id)!.surface = true;
      p.quads = [['s0lo0', 's0lo2', 's1lo2', 's1lo0']];
    }),
    'bad-part',
    /over budget: the surface net has an opening .* m wide/,
  );
  // A mount patch whose four points are not flat.
  refused(withFin((p) => (p.points[2]!.at = [0.05, p.points[2]!.at[1], p.points[2]!.at[2]])), 'bad-part', /patch "mount" is not flat/);
  // A ring that is not round.
  refused(withFin((p) => (p.rings = [{ id: 'r', points: ['s0lo0', 's0lo2', 's0hi2', 's0hi0'] }])), 'bad-part', /ring "r" is not round|ring "r" is not evenly spaced/);
  // A point no member reaches.
  refused(withFin((p) => p.points.push({ id: 'loose', at: [2, 0, 0], mass: 7 })), 'bad-part', /point "loose" is not joined/);
  // The file's shape: an unknown key, and a custom part in a version 3 file.
  refused(withFin((p) => ((p.points[0] as unknown as Record<string, unknown>).colour = 'red')), 'unknown-field', /points\[0\] has a field "colour"/);
  refused(withFin(() => undefined, 3), 'unknown-part-type', /fin0\) is a custom, which needs version 4/);
});

test('custom part refusals stand on their own, without a craft', () => {
  const good = gridFinParams();
  assert.doesNotThrow(() => customPart(good));
  assert.throws(() => customPart({ ...good, points: [...good.points, { ...good.points[0]! }] }), /point "m0" is named twice/);
  assert.throws(() => customPart({ ...good, members: [...good.members, { a: 'm1', b: 'm0', area: 1e-4 }] }), /second member between the same two points/);
  assert.throws(() => customPart({ ...good, points: good.points.map((q, i) => (i === 3 ? { ...q, segment: 2 } : q)) }), /segment 1 has no point/);
  assert.throws(() => customPart({ ...good, points: good.points.map((q) => ({ ...q, mass: 0.01 })) }), /less than their members' own/);
});

test('the RCS block builds from data within the part budget: four thrusters, each from a nozzle to the hub', () => {
  const params = rcsParams();
  const part = customPart(params);
  assert.equal(part.thrusters.length, RCS_NOZZLES.length);
  // A custom part's nodes are its points, in order.
  const id = (i: number): string => params.points[i]!.id;
  for (const [k, t] of part.thrusters.entries()) {
    assert.equal(id(t.head), 'hub', `thruster ${k} pushes toward the hub`);
    assert.equal(id(t.tail), RCS_NOZZLES[k], `thruster ${k} starts at nozzle ${RCS_NOZZLES[k]}`);
    assert.equal(t.maxThrust, RCS_THRUST);
  }
  const budget = partBudget(part);
  assert.ok(budget.withinBudget, budget.problems.join('; '));
});

test('the hopper with four RCS blocks round-trips and loads their thrusters after its own', () => {
  const file = rcsHopper(parseCraft(HOPPER));
  const text = saveCraft(file);
  assert.equal(saveCraft(parseCraft(text)), text);
  const plain = loadCraft(HOPPER).craft.thrusters.length;
  const craft = loadCraft(text).craft;
  assert.equal(craft.thrusters.length, plain + RCS_PORTS.length * RCS_NOZZLES.length);
});

test('a custom thruster is refused with a reason', () => {
  const good = rcsParams();
  const bad = (t: Partial<CustomParams['thrusters'] extends (infer T)[] | undefined ? T : never>) => ({ ...good, thrusters: [{ ...good.thrusters![0]!, ...t }] });
  assert.throws(() => customPart(bad({ tail: 'nope' })), /thruster 0 \(nope to hub\).*names point "nope"/);
  assert.throws(() => customPart(bad({ head: 'zp' })), /thruster 0 \(zp to zp\) has its tail and head 0 m apart/);
  assert.throws(() => customPart(bad({ maxThrust: 0 })), /maximum thrust 0 N; it must be finite and above zero/);
  assert.throws(() => customPart(bad({ maxThrust: Infinity })), /maximum thrust Infinity N/);
  const raw = { ...good, thrusters: [{ ...good.thrusters![0]!, angle: 3 }] };
  const file = rcsHopper(parseCraft(HOPPER));
  (file.parts.find((x) => x.id === 'rcs0')!.params as unknown) = raw;
  assert.throws(() => parseCraft(saveCraft(file)), (e: unknown) => e instanceof CraftFileError && e.code === 'unknown-field' && /thrusters\[0\] has a field "angle"/.test(e.message));
});

async function fly(steps: number): Promise<{ hash: bigint; bad: number; top: number; finDrift: number; maxSubsteps: number }> {
  const flight: Flight = prepareFlight(ROCKET);
  const world = new World(await Core.load(new Uint8Array(readFileSync(WASM_PATH))));
  assert.equal(world.apply(flight.setup).rejected, 0);
  const nodesOf = (id: string): number[] => [...new Set(flight.loaded.craft.tree.find((t) => t.id === id)!.nodeOf)];
  const pod = nodesOf('pod');
  const fins = GRID_FIN_PORTS.map((_, k) => nodesOf(`fin${k}`));
  const meanY = (ids: number[], pos: Float64Array): number => ids.reduce((s, n) => s + pos[3 * n + 1]!, 0) / ids.length;
  const offsets = (pos: Float64Array): number[] => fins.map((f) => meanY(pod, pos) - meanY(f, pos));
  const start = offsets(world.positions());
  const script = [{ step: 60, throttle: 1 }, { step: 240, throttle: 0 }];
  let bad = 0;
  let top = 0;
  let finDrift = 0;
  let maxSubsteps = 0;
  for (let s = 0; s < steps; s++) {
    const cmds = new CommandBatch();
    flightCommands(cmds, flight, script, s);
    if (cmds.count > 0) assert.equal(world.apply(cmds).rejected, 0);
    maxSubsteps = Math.max(maxSubsteps, world.step());
    for (const e of world.events()) if (e.kind === EVENT_YIELD || e.kind === EVENT_BREAK || e.kind === EVENT_FREEZE) bad++;
    const pos = world.positions();
    top = Math.max(top, meanY(pod, pos));
    for (const [k, o] of offsets(pos).entries()) finDrift = Math.max(finDrift, Math.abs(o - start[k]!));
  }
  const run = { hash: world.stateHash, bad, top, finDrift, maxSubsteps };
  world.free();
  return run;
}

test('the four-fin rocket flies: three seconds of thrust, up past 35 m and over the top, fins on, nothing yielding, the same every time', async () => {
  const a = await fly(420);
  assert.equal(a.bad, 0, 'no yield, break or freeze');
  assert.ok(a.top > 35, `the pod reached ${a.top} m`);
  assert.ok(a.finDrift < 0.05, `a fin moved ${a.finDrift} m against the pod`);
  assert.ok(a.maxSubsteps <= 24, `${a.maxSubsteps} substeps`);
  const b = await fly(420);
  assert.equal(b.hash, a.hash);
});

test('a craft file is the data, not code: the loaded fins are the file\'s points', () => {
  const file: CraftFile = parseCraft(ROCKET);
  const fin = file.parts.find((p) => p.id === 'fin2')!;
  assert.equal(fin.type, 'custom');
  const part = customPart(fin.params as CustomParams);
  const p = fin.params as CustomParams;
  for (const [i, q] of p.points.entries()) assert.deepEqual([part.nodes[i]!.x, part.nodes[i]!.y, part.nodes[i]!.z], q.at);
});
