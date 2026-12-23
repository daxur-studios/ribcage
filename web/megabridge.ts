/** Purpose: the Mega bridge page: overload a 2 km suspension bridge, drop a block on it, or set off a charge. Value: strength, impact and blasts on the shared crash code. */
import { BRIDGE_DT, BridgeCrash, type Trial } from '../src/bridge-crash.ts';
import { BridgeView } from './bridge-view.ts';
import { formatExtraTonnes, mountMegaPage } from './mega-page.ts';

type ViewName = 'whole' | 'deck';

const SAID: Record<Trial, string> = {
  stand: '',
  overload: 'Weight piling on the middle.',
  drop: 'A 40,000 t block, from 270 m up.',
  blast: 'A charge on the middle of the deck.',
  pier: 'A charge at the foot of a tower.',
};

mountMegaPage<BridgeCrash, BridgeView, ViewName, Trial>({
  dt: BRIDGE_DT,
  initialView: 'whole',
  create(core, trial = 'stand') {
    const sim = new BridgeCrash(core, trial);
    return { sim, view: new BridgeView(sim) };
  },
  look(next, wide, controls, camera) {
    if (next === 'deck') {
      controls.target.set(0, 1.4, 0);
      camera.position.set(-4 * wide, 3.8, 8 * wide);
    } else {
      controls.target.set(0, 1.6, 0);
      camera.position.set(-10 * wide, 7, 23 * wide);
    }
  },
  onAction(button, { sim, reset }) {
    const trial = button.dataset['trial'] as Trial;
    // The block is built with the bridge, so dropping it starts afresh.
    if (trial === 'drop') reset(trial);
    else if (trial === 'overload') sim.trial = trial;
    else sim.fire(trial === 'pier');
    return SAID[trial];
  },
  readout(sim, el) {
    el('sag').textContent = sim.sag.toFixed(0) + ' m';
    el('extra').textContent = formatExtraTonnes(sim.extra);
  },
});
