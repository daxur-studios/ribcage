/** Purpose: the Liner page: steam a 269 m ship into an iceberg, side-on or head-on, or with a stronger hull. Value: floating, flooding and breaking on the shared crash code. */
import { LENGTH, SEA, SHIP_DT, ShipCrash, type Trial } from '../src/ship-crash.ts';
import { mountMegaPage } from './mega-page.ts';
import { ShipView } from './ship-view.ts';

type ViewName = 'whole' | 'bow' | 'below';

const SAID: Record<Trial, string> = {
  sail: '',
  side: 'Full speed, and the ice scrapes along the starboard bow. It takes about three minutes to go down.',
  strong: 'The same course, with a hull equally strong all over.',
  ram: 'Full speed, straight into the ice.',
};
/** The sea it lies in, so the water is not a mirror. */
const RIPPLE = [{ x: 0.8, z: 0.6, length: 70, height: 0.8, steepness: 0.5 }, { x: -0.3, z: 1, length: 43, height: 0.5, steepness: 0.5 }];
const ROOMS = 16, TOP = SEA / 100;

mountMegaPage<ShipCrash, ShipView, ViewName, Trial>({
  dt: SHIP_DT,
  initialView: 'whole',
  create(core, trial = 'sail') {
    const sim = new ShipCrash(core, { trial });
    sim.flood(SEA, RIPPLE, 1);
    return { sim, view: new ShipView(sim) };
  },
  look(next, wide, controls, camera) {
    if (next === 'bow') {
      controls.target.set(-2.1, TOP + 0.02, 0.1);
      camera.position.set(-0.7 * wide, TOP + 0.6, 1.9 * wide);
    } else if (next === 'below') {
      controls.target.set(-0.2, TOP - 0.55, 0);
      camera.position.set(-0.6 * wide, TOP - 0.75, 3.4 * wide);
    } else {
      controls.target.set(0, TOP - 0.1, 0);
      camera.position.set(-0.9 * wide, TOP + 0.8, 3.3 * wide);
    }
  },
  follow(sim) {
    // The middle of the whole hull, so it holds steady when the ship parts.
    let x = 0, z = 0, n = 0;
    for (const frame of sim.hull.frames) for (const j of frame) { x += sim.pos[j * 3]!; z += sim.pos[j * 3 + 2]!; n++; }
    return { x: x / n / 100, z: z / n / 100 };
  },
  onAction(button, { reset }) {
    const trial = button.dataset['trial'] as Trial;
    reset(trial);
    return SAID[trial];
  },
  readout(sim, el) {
    let open = 0;
    for (let r = 0; r < ROOMS; r++) if (sim.flooded(r) > 0) open++;
    el('torn').textContent = String(sim.torn);
    el('speed').textContent = `${Math.max(0, sim.ahead * 1.944).toFixed(0)} knots`;
    el('open').textContent = `${open} of ${ROOMS}`;
    // The stern may still be up when the bow is far down.
    const low = Math.max(sim.draft(0), sim.draft(ROOMS));
    el('deep').textContent = `${low.toFixed(0)} m`;
  },
  hint(sim, done, said) {
    if (!done) return `Afloat, ${LENGTH} m long. Pick a course.`;
    const gone = [0, ROOMS / 2, ROOMS].every(i => sim.draft(i) > 45);
    return said + (gone ? ' It has gone under.' : sim.brokenCount ? ' It is holed.' : '');
  },
});
