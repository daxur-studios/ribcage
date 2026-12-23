/** Purpose: the Mega dome page: overload a 1.2 km dome over a city, drop a block on it, or set off a charge. Value: a shell caving in on the shared crash code. */
import { DOME_DT, DomeCrash, type Trial } from '../src/dome-crash.ts';
import { DomeView } from './dome-view.ts';
import { formatExtraTonnes, mountMegaPage } from './mega-page.ts';

type ViewName = 'whole' | 'inside';

const SAID: Record<Trial, string> = {
  stand: '',
  overload: 'Ash piling on the crown.',
  drop: 'A 30,000 t block, from 260 m up.',
  blast: 'A charge in the city under the dome.',
  wall: 'A charge at the foot of the dome.',
};

mountMegaPage<DomeCrash, DomeView, ViewName, Trial>({
  dt: DOME_DT,
  initialView: 'whole',
  create(core, trial = 'stand') {
    const sim = new DomeCrash(core, trial);
    return { sim, view: new DomeView(sim) };
  },
  look(next, wide, controls, camera) {
    if (next === 'inside') {
      controls.target.set(0, 2.6, 0);
      camera.position.set(-2.6 * wide, 0.9, 3.2 * wide);
    } else {
      controls.target.set(0, 1.4, 0);
      camera.position.set(-8 * wide, 7, 15 * wide);
    }
  },
  onAction(button, { sim, reset }) {
    const trial = button.dataset['trial'] as Trial;
    // The block is built with the dome, so dropping it starts afresh.
    if (trial === 'drop') reset(trial);
    else if (trial === 'overload') sim.trial = trial;
    else sim.fire(trial === 'wall');
    return SAID[trial];
  },
  readout(sim, el) {
    el('sag').textContent = sim.sag.toFixed(0) + ' m';
    el('extra').textContent = formatExtraTonnes(sim.extra);
  },
});
