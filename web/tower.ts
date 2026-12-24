/** Purpose: the Tower fall page: cut the supports of a 1.6 km skyscraper. Value: the second megastructure on the shared crash code. */
import { ROUND, STOREYS, TOWER_DT, TowerCrash, at, type Cut } from '../src/tower-crash.ts';
import { TowerView } from './tower-view.ts';
import { mountMegaPage } from './mega-page.ts';

const tough = document.getElementById('tough') as HTMLButtonElement;
// A structure is glazed once, so changing the glass builds it afresh.
tough.onclick = () => {
  tough.setAttribute('aria-pressed', String(tough.getAttribute('aria-pressed') !== 'true'));
  document.getElementById('reset')!.click();
};

type ViewName = 'whole' | 'ground';

mountMegaPage<TowerCrash, TowerView, ViewName>({
  dt: TOWER_DT,
  initialView: 'whole',
  create(core) {
    const sim = new TowerCrash(core, tough.getAttribute('aria-pressed') === 'true' ? { glass: Infinity } : {});
    return { sim, view: new TowerView(sim) };
  },
  look(next, wide, controls, camera) {
    if (next === 'ground') {
      controls.target.set(2, 3, 0);
      camera.position.set(3, 0.3, 11 * wide);
    } else {
      controls.target.set(3.5, 6, 0);
      camera.position.set(3.5 - 5 * wide, 11, 30 * wide);
    }
  },
  onAction(button, { sim }) {
    sim.cut(sim.supports(button.dataset['cut'] as Cut));
  },
  readout(sim, el) {
    let roof = 0;
    for (let k = 0; k < ROUND; k++) roof += sim.pos[at(STOREYS, k) * 3 + 1]! / ROUND;
    el('glass').textContent = Math.floor(100 * (1 - sim.clad!.goneCount / sim.clad!.gone.length)) + '%';
    el('height').textContent = Math.max(0, roof).toFixed(0) + ' m';
  },
  hint(sim, done) {
    return done && sim.impact
      ? `Cut ${((sim.tick - sim.impact.tick) * TOWER_DT).toFixed(0)} s ago.`
      : 'Standing. Cut its supports.';
  },
});
