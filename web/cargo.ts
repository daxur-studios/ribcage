/** Purpose: the Cargo fall page: hit a loaded cargo ship high above a world and follow it down. Value: shows material leaving a ship, burning, and joining the ground. */
import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CargoShip, LOAD, PIECES, type Material, type World } from '../src/cargo-ship.ts';
import { Core } from '../src/core.ts';
import { scatter } from '../src/mega-crash.ts';

const el = (id: string): HTMLElement => document.getElementById(id)!;
const button = (id: string): HTMLButtonElement => el(id) as HTMLButtonElement;
const canvas = document.querySelector('canvas')!;
type ViewName = 'ship' | 'wide' | 'ground' | 'above';
const press = (group: string, key: string, value: string): void => {
  for (const b of document.querySelectorAll<HTMLButtonElement>(`#${group} button`)) b.setAttribute('aria-pressed', String(b.dataset[key] === value));
};
const KM = 0.001;
/** Water, soil, metal. */
const TINT = [new T.Color(0x4fb8ff), new T.Color(0xa0713f), new T.Color(0xc4ced8)];
const FIRE = new T.Color(0xff7a22);
/** Most heaps drawn. */
const HEAPS = 4096;

/** The ship, its pieces and the ground under them, in kilometres. */
class CargoView {
  readonly group = new T.Group();
  readonly #beams: T.LineSegments;
  readonly #joints: T.InstancedMesh;
  readonly #pieces: T.InstancedMesh;
  readonly #trails: T.LineSegments;
  readonly #heaps: T.InstancedMesh;
  readonly #colour = new T.Color();
  readonly #matrix = new T.Matrix4();

  constructor(s: CargoShip) {
    const lines = (count: number, additive: boolean): T.LineSegments => {
      const g = new T.BufferGeometry();
      for (const name of ['position', 'color']) g.setAttribute(name, new T.BufferAttribute(new Float32Array(count * 6), 3).setUsage(T.DynamicDrawUsage));
      const o = new T.LineSegments(g, new T.LineBasicMaterial({ vertexColors: true, ...(additive && { blending: T.AdditiveBlending, transparent: true, depthWrite: false }) }));
      o.frustumCulled = false;
      return o;
    };
    this.#beams = lines(s.crash.hull.beams.length, false);
    this.#trails = lines(PIECES, true);
    const solid = (shape: T.BufferGeometry, count: number): T.InstancedMesh => {
      const o = new T.InstancedMesh(shape, new T.MeshBasicMaterial(), count);
      o.frustumCulled = false;
      o.instanceMatrix.setUsage(T.DynamicDrawUsage);
      for (let i = 0; i < count; i++) o.setColorAt(i, this.#colour.set(0xffffff));
      return o;
    };
    this.#joints = solid(new T.IcosahedronGeometry(1, 0), s.crash.hull.mass.length);
    this.#pieces = solid(new T.IcosahedronGeometry(1, 0), PIECES);

    this.#heaps = solid(new T.ConeGeometry(1, 0.7, 7).translate(0, 0.35, 0), HEAPS);
    // Fields of slightly different shade, so height and speed can be judged.
    const fields = 256, land = new T.PlaneGeometry(512, 512, fields, fields).rotateX(-Math.PI / 2);
    const flat = s.world === 'moon' ? [0.21, 0.2, 0.19] : [0.07, 0.11, 0.06];
    const shades = new Float32Array((fields + 1) ** 2 * 3);
    for (let k = 0; k < (fields + 1) ** 2; k++) for (let c = 0; c < 3; c++) shades[k * 3 + c] = flat[c]! * (0.8 + 0.4 * scatter(k));
    land.setAttribute('color', new T.BufferAttribute(shades, 3));
    const ground = new T.Mesh(land, new T.MeshBasicMaterial({ vertexColors: true }));
    this.group.add(ground, this.#beams, this.#trails, this.#joints, this.#pieces, this.#heaps);
  }

  /** `far`: km from the eye, so things stay at least a speck. */
  update(s: CargoShip, eye: T.Vector3): void {
    const { shown: p, hull, broken } = s.crash, at = (n: number, k: number): number => p[n * 3 + k]! * KM;
    const place = (mesh: T.InstancedMesh, i: number, x: number, y: number, z: number, r: number, colour: T.Color): void => {
      const least = Math.hypot(x - eye.x, y - eye.y, z - eye.z) * 0.0016;
      mesh.setMatrixAt(i, this.#matrix.makeScale(1, 1, 1).multiplyScalar(Math.max(r, least)).setPosition(x, y, z));
      mesh.setColorAt(i, colour);
    };

    const line = this.#beams.geometry.getAttribute('position') as T.BufferAttribute, tint = this.#beams.geometry.getAttribute('color') as T.BufferAttribute;
    let n = 0;
    hull.beams.forEach((b, k) => {
      if (broken[k]) return;
      for (const end of [b.a, b.b]) {
        line.setXYZ(n, at(end, 0), at(end, 1), at(end, 2));
        this.#colour.set(0x9fb0c2).lerp(FIRE, s.glow[end]!);
        tint.setXYZ(n++, this.#colour.r, this.#colour.g, this.#colour.b);
      }
    });
    this.#beams.geometry.setDrawRange(0, n);
    line.needsUpdate = tint.needsUpdate = true;

    for (let j = 0; j < hull.mass.length; j++) place(this.#joints, j, at(j, 0), at(j, 1), at(j, 2), 0.004, this.#colour.set(0x6d7f93).lerp(FIRE, s.glow[j]!));
    this.#joints.instanceMatrix.needsUpdate = this.#joints.instanceColor!.needsUpdate = true;

    const trail = this.#trails.geometry.getAttribute('position') as T.BufferAttribute, warm = this.#trails.geometry.getAttribute('color') as T.BufferAttribute;
    let t = 0;
    for (let i = 0; i < s.flying; i++) {
      const x = s.at[i * 3]! * KM, y = s.at[i * 3 + 1]! * KM, z = s.at[i * 3 + 2]! * KM, hot = s.hot[i]!;
      const size = Math.cbrt(s.kg[i]!) * 0.0004 * (0.7 + 0.6 * s.seed[i]!);
      place(this.#pieces, i, x, y, z, size, this.#colour.copy(TINT[s.stuff[i]!]!).lerp(FIRE, hot));
      if (hot < 0.05) continue;
      trail.setXYZ(t, x, y, z);
      warm.setXYZ(t++, hot, 0.55 * hot, 0.15 * hot);
      trail.setXYZ(t, x - s.speed[i * 3]! * 0.00025, y - s.speed[i * 3 + 1]! * 0.00025, z - s.speed[i * 3 + 2]! * 0.00025);
      warm.setXYZ(t++, 0, 0, 0);
    }
    this.#pieces.count = s.flying;
    this.#pieces.instanceMatrix.needsUpdate = this.#pieces.instanceColor!.needsUpdate = true;
    this.#trails.geometry.setDrawRange(0, t);
    trail.needsUpdate = warm.needsUpdate = true;

    // Far larger than life, or nothing would show from here.
    const marks = s.landed, count = Math.min(HEAPS, marks.length / 4);
    for (let i = 0; i < count; i++) {
      const x = marks[i * 4]! * KM, z = marks[i * 4 + 1]! * KM, m = marks[i * 4 + 3]!;
      place(this.#heaps, i, x, 0.002, z, Math.cbrt(marks[i * 4 + 2]!) * 0.0025, this.#colour.copy(TINT[m]!).multiplyScalar(0.8));
      // Water lies flat.
      if (m === 0) this.#heaps.setMatrixAt(i, this.#matrix.multiply(new T.Matrix4().makeScale(1.6, 0.12, 1.6)));
    }
    this.#heaps.count = count;
    this.#heaps.instanceMatrix.needsUpdate = this.#heaps.instanceColor!.needsUpdate = true;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.traverse(o => {
      const { geometry, material } = o as T.Mesh;
      geometry?.dispose();
      if (material) (material as T.Material).dispose();
      if (o instanceof T.InstancedMesh) o.dispose();
    });
  }
}

async function start(): Promise<void> {
  const renderer = new T.WebGPURenderer({ canvas, antialias: true, forceWebGL: true, logarithmicDepthBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  await renderer.init();
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw new Error('The physics file is missing.');
  const core = await Core.load(new Uint8Array(await res.arrayBuffer()));

  const scene = new T.Scene(), sky = new T.Color(), space = new T.Color(0x020308), blue = new T.Color(0x6f9fd0);
  scene.background = sky;
  const camera = new T.PerspectiveCamera(45, 1, 0.002, 4000);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  const sun = new T.DirectionalLight(0xfff1dc, 3);
  sun.position.set(-0.6, 0.8, 0.5);
  scene.add(sun, new T.HemisphereLight(0x9db4d6, 0x5a554c, 1));
  const starAt = new Float32Array(1500 * 3);
  for (let k = 0; k < 1500; k++) {
    const up = scatter(k), a = 6.283 * scatter(k + 3000), r = Math.sqrt(1 - up * up);
    starAt.set([1500 * r * Math.cos(a), 1500 * up, 1500 * r * Math.sin(a)], k * 3);
  }
  const starShape = new T.BufferGeometry();
  starShape.setAttribute('position', new T.BufferAttribute(starAt, 3));
  const stars = new T.Points(starShape, new T.PointsMaterial({ color: 0xffffff }));
  stars.frustumCulled = false;
  scene.add(stars);

  let sim: CargoShip, view: CargoView, name: ViewName = 'ship', world: World = 'planet';
  let paused = false, rate = 1, carry = 0, previous = 0, cost = 0, seen = 0;
  const centre = new T.Vector3(), last = new T.Vector3();

  /** The middle of what is left of the ship, km. */
  const find = (): T.Vector3 => {
    const { live, shown: p } = sim.crash;
    if (!live.length) return centre;
    centre.set(0, 0, 0);
    for (const n of live) { centre.x += p[n * 3]!; centre.y += p[n * 3 + 1]!; centre.z += p[n * 3 + 2]!; }
    return centre.multiplyScalar(KM / live.length);
  };
  /** The middle of the wreckage that has come to rest, km. */
  const wreck = (): T.Vector3 | null => {
    const { settled, pos } = sim.crash, at = new T.Vector3();
    let count = 0;
    settled.forEach((v, n) => { if (v) { at.x += pos[n * 3]!; at.y += pos[n * 3 + 1]!; at.z += pos[n * 3 + 2]!; count++; } });
    return count ? at.multiplyScalar(KM / count) : null;
  };
  function look(next: ViewName): void {
    name = next;
    press('views', 'view', next);
    find();
    last.copy(centre);
    const wide = Math.max(1, 1.4 / camera.aspect);
    if (next === 'ship') { controls.target.copy(centre); camera.position.copy(centre).add(new T.Vector3(0.25, 0.18, 0.75).multiplyScalar(wide)); }
    else if (next === 'wide') { controls.target.copy(centre); camera.position.copy(centre).add(new T.Vector3(1.5, 2, 7).multiplyScalar(wide)); }
    else if (next === 'ground') {
      const spot = wreck() ?? centre;
      controls.target.set(spot.x, Math.max(0, spot.y), spot.z);
      camera.position.set(spot.x + 0.7 * wide, 0.18, spot.z + 1.3 * wide);
    }
    else { controls.target.set(centre.x - 25, 0, centre.z); camera.position.set(centre.x - 25, 95 * wide, centre.z + 60 * wide); }
    controls.update();
  }
  function pause(value: boolean): void { paused = value; button('pause').textContent = value ? 'Resume' : 'Pause'; }
  function reset(): void {
    sim?.dispose();
    view?.dispose();
    sim = new CargoShip(core, { world });
    view = new CargoView(sim);
    scene.add(view.group);
    carry = 0; seen = 0;
    button('go').disabled = false;
    press('places', 'place', world);
    pause(false);
    look(name);
  }
  function resize(): void {
    camera.aspect = canvas.clientWidth / canvas.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  }
  window.addEventListener('resize', resize);
  resize();
  reset();

  button('go').onclick = () => { sim.strike(); button('go').disabled = true; pause(false); };
  button('pause').onclick = () => pause(!paused);
  button('reset').onclick = reset;
  for (const b of document.querySelectorAll<HTMLButtonElement>('#places button')) b.onclick = () => { world = b.dataset['place'] as World; reset(); };
  for (const b of document.querySelectorAll<HTMLButtonElement>('#views button')) b.onclick = () => look(b.dataset['view'] as ViewName);
  for (const b of document.querySelectorAll<HTMLButtonElement>('#rates button')) b.onclick = () => { rate = Number(b.dataset['rate']); press('rates', 'rate', b.dataset['rate']!); };

  function draw(now: number): void {
    if (!paused && previous) carry += Math.min(0.1, (now - previous) / 1000) * rate;
    previous = now;
    const began = performance.now();
    while (carry >= sim.dt) {
      const t = performance.now();
      sim.step();
      cost += (sim.crash.tick < 20 ? 1 / sim.crash.tick : 0.05) * (performance.now() - t - cost);
      carry -= sim.dt;
      // Slow down rather than freeze when the machine cannot keep up.
      if (!stepped && performance.now() - began > 30) { carry = 0; break; }
    }
    sim.crash.blend(carry / sim.dt);
    canvas.dataset['time'] = (sim.time + carry).toFixed(2);
    find();
    const follow = centre.clone().sub(last);
    if (name === 'ship' || name === 'wide') { controls.target.add(follow); camera.position.add(follow); }
    // The eye on the ground stays put and watches.
    else if (name === 'ground' && !wreck()) controls.target.copy(centre);
    last.copy(centre);
    camera.position.y = Math.max(0.05, camera.position.y);
    controls.update();
    stars.position.copy(camera.position);
    const thick = sim.world === 'planet' ? Math.exp(-Math.max(0, camera.position.y) / 12) : 0;
    sky.copy(space).lerp(blue, thick);
    stars.visible = thick < 0.3;
    view.update(sim, camera.position);
    renderer.render(scene, camera);

    if (now - seen > 150) {
      seen = now;
      const { crash } = sim, total = LOAD.reduce((a, v) => a + v, 0);
      const sum = { aboard: 0, flying: 0, ground: 0, burnt: 0, gone: 0 };
      for (const m of [0, 1, 2] as Material[]) { const q = sim.share(m); for (const k of Object.keys(sum) as (keyof typeof sum)[]) sum[k] += q[k]; }
      const share = (v: number): string => Math.round(100 * v / total) + '%';
      const first = crash.live[0];
      const speed = first === undefined ? 0 : Math.hypot(...[0, 1, 2].map(k => crash.pos[first * 3 + k]! - crash.was[first * 3 + k]!)) / sim.dt;
      el('height').textContent = first === undefined ? 'down' : `${Math.max(0, centre.y).toFixed(1)} km`;
      el('speed').textContent = `${Math.round(speed).toLocaleString('en')} m/s`;
      el('broken').textContent = `${crash.brokenCount} / ${crash.hull.beams.length}`;
      el('aboard').textContent = share(sum.aboard);
      el('flying').textContent = share(sum.flying);
      el('landed').textContent = share(sum.ground);
      el('burnt').textContent = share(sum.burnt);
      el('cost').textContent = (cost / (60 * sim.dt)).toFixed(1) + ' ms per frame';
      el('hint').textContent = (rate > 1 && !paused ? `${rate}× speed. ` : '') + (paused ? 'Paused. Drag to look around.' :
        crash.impact ? `The wreck hit the ground at ${crash.impact.speed.toFixed(0)} m/s.` :
        sim.hit ? (world === 'planet' ? 'Broken open. Small pieces burn, the rest keeps falling.' : 'Broken open. With no air, nothing burns.') :
        `${(total / 1000).toLocaleString('en')} tonnes of water, soil and metal aboard.`);
    }
    if (!stepped) requestAnimationFrame(draw);
  }
  // `?stepped=1`: a recorder draws each frame itself, `ms` of page time apart, so its pace cannot matter.
  const stepped = new URLSearchParams(location.search).has('stepped');
  let clock = 1;
  if (stepped) Object.assign(window, { stepCargo: (ms: number) => draw(clock += ms) });
  if (stepped) draw(clock); else requestAnimationFrame(draw);
  document.documentElement.dataset['ready'] = '1';
}

start().catch((error: Error) => { el('hint').textContent = 'Could not start: ' + error.message; console.error(error); });
