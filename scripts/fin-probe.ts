// Plan 017, phase 17.0: reproduce the fin snap. The reference plane (and the gear plane) stand
// 10 s on flat rock with the L3 test's settings, self-collision off and on. Prints the first
// yield and break events with the part, the beam's ends, the beam's peak strain ratio by part,
// and the fin's beams' strain history around the snap. Usage:
//   node --experimental-strip-types scripts/fin-probe.ts [plane|plane-thin|gear] [off|on] [steps] [nopitch]
// `nopitch` drops the file's `place.pitch` first, which is what `placeCraft` did before 17.0: the
// plane then spawns upright on its nose, topples, and the fin snaps at about step 280.
import { readFileSync } from 'node:fs';
import { CommandBatch, SELF_ON } from '../src/commands.ts';
import { Core, EVENT_BREAK, EVENT_YIELD } from '../src/core.ts';
import { compileCraft } from '../src/parts/assemble.ts';
import { gearPlaneText } from '../src/mech-scenes.ts';
import { prepareDrop } from '../src/landing.ts';
import { compileTerrain, flatTerrain } from '../src/terrain.ts';
import { World } from '../src/world.ts';

const which = process.argv[2] ?? 'plane';
const mode = process.argv[3] ?? 'off';
const STEPS = Number(process.argv[4] ?? 600);
const fixture = (n: string) => readFileSync(new URL(`../test/fixtures/${n}.craft.json`, import.meta.url), 'utf8');
const raw = which === 'gear' ? gearPlaneText(fixture('plane')) : fixture(which);
const dropPitch = (t: string) => { const f = JSON.parse(t); delete f.place.pitch; return JSON.stringify(f); };
const text = process.argv[5] === 'nopitch' ? dropPitch(raw) : raw;
const core = await Core.load(new Uint8Array(readFileSync(new URL('../target/wasm32-unknown-unknown/release/beam_core.wasm', import.meta.url))));
const field = flatTerrain(2, 2, -100, -100, 200, 0.8);
const flight = prepareDrop(text, { name: 'rock', x: 0, z: 0, yaw: 0 }, 0, field, { stance: process.argv[5] !== 'nopitch' });
const craft = flight.loaded.craft;
const setup = new CommandBatch();
compileTerrain(setup, field);
compileCraft(setup, craft, { segments: true, rigid: true, aero: true, hull: false, wheelContact: false, collide: true, partTags: true, selfCollide: false });
setup.setSleeping(true);
const world = new World(core);
if (world.apply(setup).rejected) throw new Error('setup refused');
if (mode === 'on') { const b = new CommandBatch(); b.setSelfCollide(SELF_ON); world.apply(b); }

// Map core beam slots to craft beams by their ends.
const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
const craftBeam = new Map<string, number>();
craft.beams.forEach((b, i) => craftBeam.set(key(b.a, b.b), i));
const v0 = world.snapshot().beams;
const nb = v0.flags.length;
const partOfSlot = (s: number) => {
  const i = craftBeam.get(key(v0.ends[2 * s]!, v0.ends[2 * s + 1]!));
  return i === undefined ? '?' : `${craft.tree[craft.beams[i]!.part]!.id}${craft.beams[i]!.seam ? '*' : ''}`;
};
const peak = new Map<string, { r: number; step: number; slot: number }>();
const events: string[] = [];
let firstBreak = -1;
let yields = 0;
let breaks = 0;
const hist: string[] = [];
const watch = new Set<number>();
for (let s = 0; s < STEPS; s++) {
  world.step();
  for (const e of world.events()) {
    if (s > 260 && s < 286 && e.kind !== EVENT_YIELD && e.kind !== EVENT_BREAK) events.push(`step ${s} event kind ${e.kind} index ${e.index} value ${(e as { value?: number }).value}`);
    if (e.kind === EVENT_YIELD || e.kind === EVENT_BREAK) {
      if (events.length < 40 && s > 200) events.push(`step ${s} ${e.kind === EVENT_BREAK ? 'BREAK' : 'yield'} slot ${e.index} part ${partOfSlot(e.index)} ends ${v0.ends[2 * e.index]}-${v0.ends[2 * e.index + 1]}`);
      if (e.kind === EVENT_BREAK && firstBreak < 0) firstBreak = s;
      if (e.kind === EVENT_BREAK) breaks++; else yields++;
    }
  }
  const v = world.snapshot().beams;
  for (let k = 0; k < nb; k++) {
    const p = partOfSlot(k);
    const r = Math.abs(v.ratio[k]!);
    const cur = peak.get(p);
    if (!cur || r > cur.r) peak.set(p, { r, step: s, slot: k });
  }
  if (s % 20 === 0 || (s > 240 && s < 300 && s % 2 === 0)) {
    let worst = 0, ws = -1;
    for (let k = 0; k < nb; k++) if (Math.abs(v.ratio[k]!) > worst) { worst = Math.abs(v.ratio[k]!); ws = k; }
    const p = world.positions();
    let ymin = Infinity, vy = 0;
    for (let i = 0; i < craft.nodes.length; i++) ymin = Math.min(ymin, p[3 * i + 1]!);
    hist.push(`s${s} worst ${worst.toFixed(3)} slot ${ws} (${partOfSlot(ws)}) ymin ${ymin.toFixed(3)} hash ${world.stateHash.toString(16)}`);
  }
}
console.log(`${which} ${mode}: ${craft.nodes.length} nodes, ${craft.beams.length} craft beams, ${nb} core slots; ${yields} yields, ${breaks} breaks, first break at step ${firstBreak}`);
console.log(events.join('\n'));
console.log('peak |strain/yield| by part:');
for (const [p, x] of [...peak].sort((a, b) => b[1].r - a[1].r)) console.log(`  ${p.padEnd(14)} ${x.r.toFixed(3)} at step ${x.step} slot ${x.slot}`);
console.log(hist.join('\n'));
world.free();
