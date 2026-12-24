/** Purpose: the mass driver page: launch the sled, overdrive it, drop a span ahead of it or blast a pylon. Value: a long fast machine failing on the shared crash code. */
import { DRIVER_DT, DriverCrash, OVERTHRUST } from '../src/driver-crash.ts';
import { mountMegaPage } from './mega-page.ts';
import { DriverView } from './driver-view.ts';

type ViewName = 'follow' | 'whole';
type Act = 'launch' | 'over' | 'cut' | 'blast';

const SAID: Record<Act, string> = {
  launch: 'The coils drive the sled down the track.',
  over: 'Far more thrust than the curve was built to turn.',
  cut: 'A 200 m span cut out of the track ahead.',
  blast: 'A charge at the foot of a pylon ahead.',
};

let shown: DriverView;
let seen: ViewName = 'follow';

mountMegaPage<DriverCrash, DriverView, ViewName>({
  dt: DRIVER_DT,
  initialView: 'follow',
  create(core) {
    const sim = new DriverCrash(core);
    shown = new DriverView(sim);
    shown.follow = seen === 'follow';
    return { sim, view: shown };
  },
  look(next, wide, controls, camera) {
    seen = next;
    shown.follow = next === 'follow';
    // Following, the view places the camera itself each frame.
    controls.enabled = next === 'whole';
    controls.target.set(-2, 1, 0);
    camera.position.set(-6, 4, 21 * wide);
  },
  onAction(button, { sim }) {
    const act = button.dataset['act'] as Act;
    if (act === 'cut') sim.cutTrack(225);
    if (act === 'blast') sim.blastPylon(200);
    sim.drop(act === 'over' ? OVERTHRUST : undefined);
    return SAID[act];
  },
  readout(sim, el) {
    el('speed').textContent = sim.speed.toFixed(0) + ' m/s';
    el('left').textContent = sim.away ? sim.launch.toFixed(0) + ' m/s' : '–';
  },
  hint(sim, done, said) {
    return done ? `${said} ${((sim.tick - done + 1) * DRIVER_DT).toFixed(0)} s ago.` : 'The sled is parked. Launch it, or set it a trap.';
  },
});
