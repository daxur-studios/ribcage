/** Purpose: the Arcology page: cut a storey out of a stepped city block, drop a weight on it, or set off a charge. Value: storeys falling onto storeys on the shared crash code. */
import { ARCOLOGY_DT, ArcologyCrash, type Trial } from '../src/arcology-crash.ts';
import { ArcologyView } from './arcology-view.ts';
import { mountMegaPage } from './mega-page.ts';

type ViewName = 'whole' | 'base';

const SAID: Record<Trial, string> = {
  stand: '',
  storey: 'Every column of one low storey cut.',
  drop: 'A 150,000 t block, from 320 m up.',
  blast: 'A charge inside the lowest storey.',
  corner: 'A charge at the foot of one corner.',
};

mountMegaPage<ArcologyCrash, ArcologyView, ViewName, Trial>({
  dt: ARCOLOGY_DT,
  initialView: 'whole',
  create(core, trial = 'stand') {
    const sim = new ArcologyCrash(core, trial);
    return { sim, view: new ArcologyView(sim) };
  },
  look(next, wide, controls, camera) {
    if (next === 'base') {
      controls.target.set(0, 1.8, 0);
      camera.position.set(-9 * wide, 2.2, 10 * wide);
    } else {
      controls.target.set(0, 2.4, 0);
      camera.position.set(-14 * wide, 9, 19 * wide);
    }
  },
  onAction(button, { sim, reset }) {
    const trial = button.dataset['trial'] as Trial;
    // The block is built with the arcology, so dropping it starts afresh.
    if (trial === 'drop') reset(trial);
    else if (trial === 'storey') sim.demolish();
    else sim.fire(trial === 'corner');
    return SAID[trial];
  },
  readout(sim, el) {
    el('sag').textContent = sim.sag.toFixed(0) + ' m';
  },
});
