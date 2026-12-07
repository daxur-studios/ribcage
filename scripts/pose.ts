// The spawn pose of a craft as text (Plan 017 pose guard): where its centre of mass is, which parts
// are lowest and how far it must tip to fall over, as `prepareDrop` places it on flat rock. Agents
// cannot see a scene; run this before blaming a structure for a stand that fails. Usage:
//   node --experimental-strip-types scripts/pose.ts [craft ...] [nopitch]
// Craft names: the fixtures (hopper, plane, plane-thin, raft, rover, tall-rocket) and gear, compact.
// `nopitch` drops `place.pitch` first, which is what `placeCraft` did before 17.0.
import { readFileSync } from 'node:fs';
import { compactHopperText, gearPlaneText } from '../src/mech-scenes.ts';
import { prepareDrop } from '../src/landing.ts';
import { poseOf, poseText } from '../src/pose.ts';
import { flatTerrain } from '../src/terrain.ts';

const args = process.argv.slice(2);
const nopitch = args.includes('nopitch');
const names = args.filter((a) => a !== 'nopitch');
const all = ['hopper', 'compact', 'plane', 'plane-thin', 'gear', 'raft', 'rover', 'tall-rocket'];
const fixture = (n: string) => readFileSync(new URL(`../test/fixtures/${n}.craft.json`, import.meta.url), 'utf8');
const textOf = (n: string) => (n === 'gear' ? gearPlaneText(fixture('plane')) : n === 'compact' ? compactHopperText(fixture('hopper')) : fixture(n));
const dropPitch = (t: string) => { const f = JSON.parse(t); delete f.place.pitch; return JSON.stringify(f); };
const field = flatTerrain(2, 2, -100, -100, 200, 0.8);
for (const name of names.length ? names : all) {
  const text = nopitch ? dropPitch(textOf(name)) : textOf(name);
  const craft = prepareDrop(text, { name: 'rock', x: 0, z: 0, yaw: 0 }, 0, field, { stance: false }).loaded.craft;
  const pos = craft.nodes.flatMap((n) => [n.x, n.y, n.z]);
  console.log(`== ${name}${nopitch ? ' (pitch dropped)' : ''}\n${poseText(poseOf(craft, pos, field))}`);
}
