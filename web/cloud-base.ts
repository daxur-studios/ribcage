/** Purpose: the Cloud base page: a floating runway over Venus, and bags to pop. Value: floating, balancing and breaking in the air on the shared crash code. */
import { CLOUD_DT, CloudCrash, DECK, type Trial } from '../src/cloud-crash.ts';
import { CloudView, LIFTED } from './cloud-view.ts';
import { mountMegaPage } from './mega-page.ts';

type ViewName = 'whole' | 'runway' | 'below';

const SAID: Record<Trial, string> = {
  one: 'One bag is torn. The base sheds ballast on that side to stay up.',
  side: 'Four bags in a row are torn on one side.',
  middle: 'The four bags over the middle are torn.',
};

mountMegaPage<CloudCrash, CloudView, ViewName>({
  dt: CLOUD_DT,
  initialView: 'whole',
  create(core) {
    const sim = new CloudCrash(core);
    return { sim, view: new CloudView(sim) };
  },
  look(next, wide, controls, camera) {
    if (next === 'runway') {
      controls.target.set(0.5, LIFTED + 0.25, 0);
      camera.position.set(-3.3 * wide, LIFTED + 0.55, 0.12);
    } else if (next === 'below') {
      controls.target.set(0, LIFTED + 0.5, 0);
      camera.position.set(-3.6 * wide, LIFTED - 1.5, 3.4 * wide);
    } else {
      controls.target.set(0, LIFTED + 0.45, 0);
      camera.position.set(-4.6 * wide, LIFTED + 2, 5 * wide);
    }
  },
  follow(sim) {
    let x = 0, y = 0, z = 0, n = 0;
    for (const { deck } of sim.hull.frames) for (const j of deck) { x += sim.shown[j * 3]!; y += sim.shown[j * 3 + 1]! - DECK; z += sim.shown[j * 3 + 2]!; n++; }
    return { x: x / n / 100, y: y / n / 100, z: z / n / 100 };
  },
  onAction(button, { sim }) {
    const trial = button.dataset['trial'] as Trial;
    sim.start(trial);
    return SAID[trial];
  },
  readout(sim, el) {
    const bags = sim.hull.hung.length;
    el('bags').textContent = `${sim.holding} of ${bags}`;
    el('ballast').textContent = `${(sim.ballast.reduce((a, b) => a + b, 0) / 1e3).toFixed(0)} t`;
    el('lean').textContent = `${Math.max(Math.abs(sim.lean()), Math.abs(sim.slope)).toFixed(0)}°`;
    el('sunk').textContent = `${Math.max(0, sim.sunk).toFixed(0)} m`;
  },
  hint(sim, done, said) {
    if (!done) return 'Hanging from twelve bags of helium. Pop some.';
    return said + (sim.sunk > 300 ? ' It is sinking into the clouds.' : sim.holding === 11 && sim.tick - done > 60 / CLOUD_DT ? ' It is still up.' : '');
  },
});
