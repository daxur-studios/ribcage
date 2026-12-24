/** Purpose: the City fall page: topple skyscrapers into a hundred others. Value: shows that only what is reached costs anything. */
import { BLOCKS, CITY_DT, CityCrash } from '../src/city-crash.ts';
import { CityView } from './city-view.ts';
import { mountMegaPage } from './mega-page.ts';

type ViewName = 'whole' | 'ground';

mountMegaPage<CityCrash, CityView, ViewName>({
  dt: CITY_DT,
  initialView: 'whole',
  create(core) {
    const sim = new CityCrash(core);
    return { sim, view: new CityView(sim) };
  },
  look(next, wide, controls, camera) {
    if (next === 'ground') {
      controls.target.set(0, 4, 0);
      camera.position.set(1.5, 0.4, 17 * wide);
    } else {
      controls.target.set(0, 3.5, 1);
      camera.position.set(-15 * wide, 20, 19 * wide);
    }
  },
  onAction(button, { sim }) {
    const what = button.dataset['cut']!;
    // The street through the middle. Everything falls towards the viewer.
    if (what === 'street') sim.cut(Array.from({ length: BLOCKS }, (_, i) => sim.supports(i + BLOCKS * (BLOCKS / 2), 0, 1)).flat());
    else sim.cut(sim.tallest(Number(what)).flatMap(i => sim.supports(i, 0, 1)));
  },
  readout(sim, el) {
    el('awake').textContent = `${sim.awake} of ${sim.blocks.length}`;
    el('down').textContent = String(sim.down);
  },
  hint(sim, done) {
    return done ? `Cut ${((sim.tick - done + 1) * CITY_DT).toFixed(0)} s ago.` : 'Standing. Nothing is being worked out until something is touched.';
  },
});
