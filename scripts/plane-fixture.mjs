// Purpose: write the reference plane of phase 6.9 to test/fixtures/plane.craft.json: a pod nose, a
// square fuselage truss, a tail truss, an engine pointing aft, a wing pair with ailerons, a tailplane
// pair with elevators and a fin with a rudder, about 2 t, 10 m span.
// Value: the plane is a craft file like any other, so the tests, the reference model and the live
// flight of phase 6.10 all load the same bytes; this script is how the file is made and changed.
// Usage: node scripts/plane-fixture.mjs [outFile] [thin]   (prints the plane's numbers either way; "thin" writes the variant whose wings are 12% thick on the same wall, phase 14.4)
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => import(pathToFileURL(join(root, 'src', name)).href);
const { saveCraft, loadCraft } = await src('parts/craft-file.ts');

// The thickness of every lifting surface is the fuselage's wall width: a surface is welded to a wall quad as wide
// as it is thick and as long as its root chord.
// Phase 14.4: the thin variant stands on a 0.6 m wall (the wing's root rib is then not the wall's width).
const thin = process.argv[3] === 'thin';
const W = thin ? 0.6 : 0.5;
const R = W / Math.sqrt(2);
const al = 'aluminium';
// Phase 6.11: the wing is carbon, which snaps at its root instead of yielding into a hinge (see its record).
const cf = 'carbon';
/** The wing's own dials (see the engineering record of phase 6.9). */
export const WING = { span: 5, chord: 1.5, taper: 0.7, thickness: W, bays: 5, material: cf, mass: 300, sparArea: 2.4e-4, skinArea: 3.5e-4, control: 1, controlBays: 2 };
/** Phase 14.4: the same wing 12% thick at the root on the same 0.6 m wall (a root adapter), stiffened to the same 24 substeps; the plane that proves J5. */
export const THIN_WING = { span: 4.6, chord: 1.5, taper: 0.7, thicknessRatio: 0.12, mountThickness: W, bays: 3, material: cf, mass: 390, sparArea: 2.5e-3, skinArea: 1e-3, ribArea: 1e-4, adapterArea: 6e-4, control: 1, controlBays: 1 };
const TAILPLANE = { span: 1.6, chord: 0.8, taper: 0.8, thickness: W, bays: 2, material: al, mass: 100, control: 2, controlBays: 2 };
const FIN = { span: 1.2, chord: 0.8, taper: 0.7, thickness: W, bays: 2, material: al, mass: 100, control: 3, controlBays: 1 };

const parts = [
  { id: 'fuselage', type: 'truss', params: { section: 'square', length: 4.5, width: W, bays: 3, material: al, memberArea: 1.4e-3, mass: 500 } },
  { id: 'nose', type: 'pod', params: { ringNodes: 4, bottomRadius: R, topRadius: 0.2, height: 1, material: al, memberArea: 2e-4, mass: 410 } },
  { id: 'tail', type: 'truss', params: { section: 'square', length: 2.4, width: W, bays: 3, material: al, memberArea: 6e-4, mass: 200 } },
  { id: 'engine', type: 'engine', params: { ringNodes: 4, topRadius: R, nozzleRadius: 0.3, height: 0.8, material: al, memberArea: 6e-4, mass: 290, maxThrust: 8000 } },
  { id: 'wingR', type: 'wing', params: { ...(thin ? THIN_WING : WING) } },
  { id: 'wingL', type: 'wing', params: { ...(thin ? THIN_WING : WING), mirror: 1 } },
  { id: 'tailplaneR', type: 'wing', params: { ...TAILPLANE } },
  { id: 'tailplaneL', type: 'wing', params: { ...TAILPLANE, mirror: 1 } },
  { id: 'fin', type: 'wing', params: { ...FIN } },
];
const weld = (child, childPort, parent, parentPort) => ({ child, childPort, parent, parentPort, clock: 0 });
const joins = [
  weld('nose', 'bottom', 'fuselage', 'bottom'),
  weld('tail', 'bottom', 'fuselage', 'top'),
  weld('engine', 'top', 'tail', 'top'),
  weld('wingR', 'mount', 'fuselage', 'side-2-3'),
  weld('wingL', 'mount', 'fuselage', 'side-2-1'),
  weld('tailplaneR', 'mount', 'tail', 'side-0-3'),
  weld('tailplaneL', 'mount', 'tail', 'side-0-1'),
  weld('fin', 'mount', 'tail', 'side-2-0'),
];
// Pitch -1 lays the fuselage along -z: the nose forward at +z, the tail aft, as the wing flies.
const file = { root: 'fuselage', place: { x: 0, y: 20, z: 0, yaw: 0, pitch: -1 }, parts, joins };
const text = saveCraft(file);
const { craft } = loadCraft(text);

let mass = 0;
let mz = 0;
for (const n of craft.nodes) {
  mass += n.mass;
  mz += n.mass * n.z;
}
const b = craft.budget;
console.log(`mass ${mass.toFixed(1)} kg, ${craft.nodes.length} nodes, ${craft.beams.length} beams, ${craft.segments.length} segments`);
console.log(`substeps ${b.substeps}, node-mass ratio ${b.massRatio.toFixed(2)}, centre of mass z ${(mz / mass).toFixed(3)} m`);
const out = process.argv[2];
if (out) writeFileSync(out, text);
