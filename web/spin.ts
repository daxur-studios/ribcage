/** Purpose: the spin launcher page: throw the payload, let go early, overspeed it, cut its arm or blast it. Value: a very fast machine failing on the shared crash code. */
import { REACH_OUT, SPIN_DT, SpinCrash } from '../src/spin-crash.ts';
import { mountMegaPage } from './mega-page.ts';
import { SpinView } from './spin-view.ts';

type ViewName = 'whole' | 'far';
type Act = 'launch' | 'early' | 'over' | 'cut' | 'blast';

const SAID: Record<Act, string> = {
  launch: 'Letting go as the arm comes round to the exit.',
  early: 'Letting go a third of a turn early.',
  over: 'Speeding up past its limit.',
  cut: 'The arm cut near the hub.',
  blast: 'A charge beside one frame.',
};

mountMegaPage<SpinCrash, SpinView, ViewName>({
  dt: SPIN_DT,
  initialView: 'whole',
  create(core) {
    const sim = new SpinCrash(core);
    sim.spinUp();
    return { sim, view: new SpinView(sim) };
  },
  look(next, wide, controls, camera) {
    if (next === 'far') {
      controls.target.set(2.5, 3, 0);
      camera.position.set(0, 4, 19 * wide);
    } else {
      controls.target.set(0, 1.85, 0);
      camera.position.set(2.6 * wide, 2.3, 7.4 * wide);
    }
  },
  onAction(button, { sim }) {
    const act = button.dataset['act'] as Act;
    if (act === 'launch') sim.release();
    else if (act === 'early') sim.release(true);
    else if (act === 'over') sim.overspeed();
    else if (act === 'cut') sim.cutArm();
    else sim.blastFoot();
    return SAID[act];
  },
  readout(sim, el) {
    el('speed').textContent = (sim.speed * REACH_OUT).toFixed(0) + ' m/s';
    el('left').textContent = sim.released ? sim.launch.toFixed(0) + ' m/s' : '–';
  },
  hint(sim, done, said) {
    if (done) return `${said} ${((sim.tick - done + 1) * SPIN_DT).toFixed(0)} s ago.`;
    return sim.speed < sim.aim ? 'Spinning up…' : 'At launch speed. Let it go, or break it.';
  },
});
