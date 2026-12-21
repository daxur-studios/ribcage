// Purpose: plan 039, phase 39.4: fly the two helicopters on a page. Every beam is drawn from the
// live node positions, so a cut boom or pylon falls away as the solver moves it; the rotor discs sit
// on their hubs and slow to a stop when their drive is lost.
// Value: the owner can watch the hover, cut the tail or stop a rotor at any moment, and see the
// loss of control the headless tests measure.
import * as T from 'three/webgpu';
import { Core } from '../src/core.ts';
import { HeliSim, HOVER_HEIGHT, poseOf, type HeliKind } from '../src/helicopter.ts';

const el = (id: string) => document.getElementById(id)!;
const checked = (id: string) => (el(id) as HTMLInputElement).checked;
const play = el('play') as HTMLButtonElement;
const cutButton = el('cut') as HTMLButtonElement;
const driveButton = el('drive') as HTMLButtonElement;
const V = T.Vector3, up = new V(0, 1, 0);
const deg = 180 / Math.PI;
/** Seconds a page flight lasts before it stops. */
const SECONDS = 30;

async function start() {
  const core = await fetch('./beam_core.wasm').then((r) => r.arrayBuffer()).then((b) => Core.load(b));
  const canvas = el('view') as HTMLCanvasElement;
  const renderer = new T.WebGPURenderer({ canvas, antialias: true, forceWebGL: true });
  await renderer.init();
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  const scene = new T.Scene();
  scene.background = new T.Color(0x9cc3d8);
  scene.fog = new T.Fog(0x9cc3d8, 60, 140);
  const camera = new T.PerspectiveCamera(42, 1, 0.1, 300);
  const sun = new T.DirectionalLight(0xffedce, 2.6);
  sun.position.set(-8, 20, 10);
  scene.add(sun, new T.HemisphereLight(0xe3f4ff, 0x5d6f5a, 1.6));
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  addEventListener('resize', resize);
  resize();

  const ground = new T.Mesh(new T.PlaneGeometry(400, 400), new T.MeshStandardMaterial({ color: 0x5f7a58 }));
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);
  const grid = new T.GridHelper(80, 40, 0x86a07c, 0x6d8a66);
  grid.position.y = 0.01;
  scene.add(grid);
  const pad = new T.Mesh(new T.CircleGeometry(6, 48), new T.MeshStandardMaterial({ color: 0x5b6670 }));
  pad.rotation.x = -Math.PI / 2;
  pad.position.y = 0.02;
  scene.add(pad);
  const shadow = new T.Mesh(new T.CircleGeometry(3, 32), new T.MeshBasicMaterial({ color: 0x2c3a2a, transparent: true, opacity: 0.35, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.03;
  scene.add(shadow);

  let kind: HeliKind = new URLSearchParams(location.search).get('kind') === 'tandem' ? 'tandem' : 'single';
  let sim: HeliSim;
  let beams: T.InstancedMesh | null = null;
  let rotors: { group: T.Group; blades: T.Group; disc: T.Mesh; spin: number; rate: number }[] = [];
  const craftGroup = new T.Group();
  scene.add(craftGroup);
  let running = false, debt = 0, last = 0;
  let prevHeading = 0, turned = 0, yawRate = 0;
  const camTarget = new V(0, 3, 0);

  /** Beam colours by what they hold: cabin yellow, the cut piece red, the rest steel. */
  function build() {
    craftGroup.clear();
    beams?.dispose();
    const craft = sim.h.flight.loaded.craft;
    const cabin = new Set(sim.h.cabin), cut = new Set(sim.h.cut);
    const geometry = new T.CylinderGeometry(0.045, 0.045, 1, 6);
    beams = new T.InstancedMesh(geometry, new T.MeshStandardMaterial({ color: 0xffffff }), craft.beams.length);
    const c = new T.Color();
    craft.beams.forEach((b, i) => {
      const colour = cabin.has(b.a) && cabin.has(b.b) ? 0xffc23a : cut.has(b.a) || cut.has(b.b) ? 0xe2553a : 0xc9d3da;
      beams!.setColorAt(i, c.setHex(colour));
    });
    craftGroup.add(beams);
    rotors = sim.h.rotors.map((r) => {
      const group = new T.Group();
      const radius = r.spec.radius;
      const disc = new T.Mesh(new T.CircleGeometry(radius, 48), new T.MeshBasicMaterial({ color: 0xe9f4fa, transparent: true, opacity: 0.22, side: T.DoubleSide, depthWrite: false }));
      disc.rotation.x = -Math.PI / 2;
      const blades = new T.Group();
      const count = r.spec.sense === 0 ? 2 : 4;
      for (let k = 0; k < count; k++) {
        const blade = new T.Mesh(new T.BoxGeometry(radius * 2 * 0.98, 0.04, r.spec.sense === 0 ? 0.12 : 0.28), new T.MeshStandardMaterial({ color: 0x23313b }));
        blade.rotation.y = (k * Math.PI) / count;
        blades.add(blade);
      }
      const hub = new T.Mesh(new T.CylinderGeometry(0.18, 0.18, 0.3, 16), new T.MeshStandardMaterial({ color: 0x23313b }));
      group.add(disc, blades, hub);
      craftGroup.add(group);
      return { group, blades, disc, spin: 0, rate: 1 };
    });
  }

  function reset() {
    sim?.free();
    sim = new HeliSim(core, kind);
    running = false;
    debt = 0;
    turned = 0;
    yawRate = 0;
    prevHeading = sim.home.heading;
    play.textContent = 'Take off';
    el('single').setAttribute('aria-pressed', String(kind === 'single'));
    el('tandem').setAttribute('aria-pressed', String(kind === 'tandem'));
    cutButton.textContent = kind === 'single' ? 'Cut tail boom' : 'Cut rear pylon';
    driveButton.textContent = kind === 'single' ? 'Stop tail rotor' : 'Stop rear rotor';
    cutButton.disabled = driveButton.disabled = true;
    build();
    camTarget.set(0, 3, 0);
    draw();
  }

  const a = new V(), b = new V(), m = new T.Matrix4(), q = new T.Quaternion(), s = new V();
  function draw() {
    const { pos, h } = sim;
    const craft = h.flight.loaded.craft;
    craft.beams.forEach((beam, i) => {
      if (sim.broken.has(i)) {
        m.makeScale(0, 0, 0);
      } else {
        a.fromArray(pos, 3 * beam.a);
        b.fromArray(pos, 3 * beam.b);
        const len = a.distanceTo(b);
        q.setFromUnitVectors(up, b.clone().sub(a).normalize());
        s.set(1, len, 1);
        m.compose(a.clone().lerp(b, 0.5), q, s);
      }
      beams!.setMatrixAt(i, m);
    });
    beams!.instanceMatrix.needsUpdate = true;
    beams!.computeBoundingSphere();
    h.rotors.forEach((r, i) => {
      const v = rotors[i]!;
      a.fromArray(pos, 3 * r.tail);
      b.fromArray(pos, 3 * r.head);
      v.group.position.copy(b);
      v.group.quaternion.setFromUnitVectors(up, b.clone().sub(a).normalize());
      v.blades.rotation.y = v.spin;
      (v.disc.material as T.MeshBasicMaterial).opacity = 0.22 * v.rate;
    });
    const p = poseOf(h, pos);
    const height = p.centre[1] - sim.home.centre[1];
    shadow.position.set(p.centre[0], 0.03, p.centre[2]);
    shadow.scale.setScalar(1 + Math.max(0, p.centre[1]) * 0.05);
    el('height').textContent = Math.max(0, height).toFixed(1) + ' m';
    el('tilt').textContent = (p.tilt * deg).toFixed(0) + '°';
    el('yaw').textContent = Math.abs(yawRate * deg).toFixed(0) + '°/s';
    el('turned').textContent = Math.abs(turned * deg).toFixed(0) + '°';
    el('breaks').textContent = String(sim.broken.size);
    el('time').textContent = (sim.tick / 60).toFixed(1) + ' s';
    const lost = sim.lossStep >= 0;
    const dead = h.rotors.some((r) => !r.powered);
    el('hint').textContent = sim.tick === 0 ? (kind === 'single'
      ? 'One main rotor. Its torque would spin the cabin, so the tail rotor pushes sideways to cancel it.'
      : 'Two large rotors turning opposite ways. Their torques cancel, so no tail rotor is needed.')
      : !lost ? (height < HOVER_HEIGHT - 1 ? 'Climbing to a ten metre hover.' : 'Hovering. Try a failure below.')
      : kind === 'single' && sim.broken.size > 0 ? 'Tail gone: nothing cancels the main rotor torque and the balance is lost.'
      : kind === 'single' ? 'Tail rotor stopped: the main rotor torque spins the cabin, faster and faster.'
      : dead && sim.broken.size > 0 && !h.rotors[1]!.powered ? 'Rear rotor gone: the front rotor alone lifts the nose and it pitches over.'
      : 'Rear rotor stopped: the tail drops and the front rotor cannot hold it level.';
    // Follow the craft: a slow camera so a spin or a fall stays readable.
    camTarget.lerp(new V(p.centre[0], Math.max(2, p.centre[1]), p.centre[2]), sim.tick === 0 ? 1 : 0.06);
    camera.position.set(camTarget.x + 12, camTarget.y + 7, camTarget.z + 16);
    camera.lookAt(camTarget);
    renderer.render(scene, camera);
  }

  function stepOnce() {
    sim.step();
    const p = poseOf(sim.h, sim.pos);
    let dh = p.heading - prevHeading;
    if (dh > Math.PI) dh -= 2 * Math.PI;
    if (dh < -Math.PI) dh += 2 * Math.PI;
    prevHeading = p.heading;
    yawRate = dh * 60;
    if (sim.lossStep >= 0) turned += dh;
    sim.h.rotors.forEach((r, i) => {
      const v = rotors[i]!;
      v.rate = r.powered ? 1 : Math.max(0, v.rate - 0.6 / 60);
      v.spin += (r.spec.sense === 0 ? 1.1 : 0.35) * v.rate * (r.spec.sense < 0 ? -1 : 1);
    });
  }

  el('single').onclick = () => { kind = 'single'; reset(); };
  el('tandem').onclick = () => { kind = 'tandem'; reset(); };
  el('reset').onclick = reset;
  cutButton.onclick = () => { sim.cut(); cutButton.disabled = driveButton.disabled = true; };
  driveButton.onclick = () => { sim.stopDrive(); cutButton.disabled = driveButton.disabled = true; };
  play.onclick = () => {
    if (sim.tick >= SECONDS * 60) reset();
    running = !running;
    play.textContent = running ? 'Pause' : 'Resume';
    if (running && sim.lossStep < 0) cutButton.disabled = driveButton.disabled = false;
  };
  function frame(now: number) {
    if (running) {
      debt += Math.min((now - last) * 0.06, 6) * (checked('slow') ? 0.5 : 1);
      while (debt >= 1 && sim.tick < SECONDS * 60) {
        stepOnce();
        debt--;
      }
      if (sim.tick >= SECONDS * 60) {
        running = false;
        play.textContent = 'Replay';
      }
      draw();
    }
    last = now;
    requestAnimationFrame(frame);
  }
  addEventListener('resize', draw);
  reset();
  play.disabled = false;
  requestAnimationFrame(frame);
}
start().catch((e) => { el('hint').textContent = e.message; console.error(e); });
