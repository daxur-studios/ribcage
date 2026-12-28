/** Purpose: shared Three.js WebGPU page shell for the megastructure collapse demos. Value: keeps renderer setup, camera controls, step loop, HUD wiring, and stepped capture in one place across Arcology, Mega dome, Mega bridge, and Tower fall. */
import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Core } from '../src/core.ts';
import { MegaCrash } from '../src/mega-crash.ts';
import { Skies } from './weather-view.ts';

const MAX_PIXEL_RATIO = 1.5;
const HAZE_COLOR = 0xb4c6d4;
const FOG_NEAR = 60;
const FOG_FAR = 260;
const CAMERA_FOV_DEG = 45;
const CAMERA_NEAR = 0.02;
const CAMERA_FAR = 700;
const CONTROLS_MIN_DISTANCE = 0.5;
const CONTROLS_MAX_DISTANCE = 90;
const SUN_COLOR = 0xffe2bd;
const SUN_INTENSITY = 3.6;
const SHADOW_MAP_SIZE = 2048;
const SHADOW_EXTENT = 20;
const SHADOW_NEAR = 1;
const SHADOW_FAR = 140;
const SHADOW_NORMAL_BIAS = 0.04;
const SUN_POS = [-30, 34, 38] as const;
const HEMI_SKY_COLOR = 0xcfe3f5;
const HEMI_GROUND_COLOR = 0x77705c;
const HEMI_INTENSITY = 1.5;
const WIDE_REFERENCE_ASPECT = 1.5;
const MAX_FRAME_DELTA_S = 0.1;
const COST_SMOOTHING = 0.05;
const REALTIME_STEP_BUDGET_MS = 30;
const HUD_REFRESH_MS = 150;
const FRAME_RATE_HZ = 60;
const NEWTONS_PER_TONNE = 9810;

/** Purpose: minimal simulation contract needed by the megastructure page shell. Value: decouples page plumbing from any single structure's crash class. */
export interface MegaSim {
  readonly tick: number;
  readonly brokenCount: number;
  readonly load: number;
  readonly hull: { readonly beams: { readonly length: number } };
  step(): void;
  blend(alpha: number): void;
  dispose(): void;
}

/** Purpose: minimal Three.js view contract needed by the megastructure page shell. Value: lets each megastructure supply its own mesh and stress visuals. */
export interface MegaView<S extends MegaSim> {
  readonly group: T.Object3D;
  structure: boolean;
  sample(sim: S): void;
  update(sim: S, camera: T.PerspectiveCamera, passed: number): void;
  dispose(): void;
}

/** Purpose: context passed to a megastructure action button handler. Value: lets actions mutate the active sim or rebuild it fresh (e.g. to drop a block). */
export interface MegaActionContext<S extends MegaSim, A> {
  readonly sim: S;
  reset(arg?: A): void;
}

/** Purpose: configuration for mounting a megastructure collapse page. Value: captures only what differs between Arcology, Mega dome, Mega bridge, and Tower fall. */
export interface MegaPageConfig<S extends MegaSim, V extends MegaView<S>, ViewName extends string, A = void> {
  readonly dt: number;
  readonly initialView: ViewName;
  create(core: Core, arg?: A): { sim: S; view: V };
  look(view: ViewName, wide: number, controls: OrbitControls, camera: T.PerspectiveCamera): void;
  /** Where a moving structure is now, in page units: the camera travels along with it. */
  follow?(sim: S): { x: number; y?: number; z: number };
  onAction(button: HTMLButtonElement, ctx: MegaActionContext<S, A>): string | void;
  /** Whether this action can still be used after another. By default none can until the next start. */
  open?(button: HTMLButtonElement, sim: S): boolean;
  readout(sim: S, el: (id: string) => HTMLElement): void;
  hint?(sim: S, doneTick: number, said: string): string;
}

/** Purpose: format added load in Newtons as whole metric tonnes for the HUD. Value: shared formatting for overloaded megastructures without negative-zero quirks. */
export function formatExtraTonnes(extraNewtons: number): string {
  return extraNewtons ? (extraNewtons / NEWTONS_PER_TONNE).toLocaleString('en', { maximumFractionDigits: 0 }) + ' t' : 'none';
}

const el = (id: string): HTMLElement => document.getElementById(id)!;
const button = (id: string): HTMLButtonElement => el(id) as HTMLButtonElement;

/** Purpose: mount a megastructure collapse page onto the document's canvas and HUD controls. Value: eliminates duplicated WebGPU, loop, HUD, and stepped-recorder boilerplate across megastructure demos. */
export function mountMegaPage<S extends MegaSim, V extends MegaView<S>, ViewName extends string, A = void>(
  config: MegaPageConfig<S, V, ViewName, A>,
): void {
  const canvas = document.querySelector('canvas')!;

  async function start(): Promise<void> {
    const renderer = new T.WebGPURenderer({ canvas, antialias: true, forceWebGL: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFShadowMap;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    await renderer.init();
    const res = await fetch('./beam_core.wasm');
    if (!res.ok) throw new Error('The physics file is missing.');
    const core = await Core.load(new Uint8Array(await res.arrayBuffer()));

    const scene = new T.Scene();
    const haze = new T.Color(HAZE_COLOR);
    scene.background = haze;
    scene.fog = new T.Fog(haze, FOG_NEAR, FOG_FAR);
    const camera = new T.PerspectiveCamera(CAMERA_FOV_DEG, 1, CAMERA_NEAR, CAMERA_FAR);
    const controls = new OrbitControls(camera, canvas);
    controls.enablePan = false;
    controls.minDistance = CONTROLS_MIN_DISTANCE;
    controls.maxDistance = CONTROLS_MAX_DISTANCE;
    const sun = new T.DirectionalLight(SUN_COLOR, SUN_INTENSITY);
    sun.castShadow = true;
    sun.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    Object.assign(sun.shadow.camera, {
      left: -SHADOW_EXTENT,
      right: SHADOW_EXTENT,
      top: SHADOW_EXTENT,
      bottom: -SHADOW_EXTENT,
      near: SHADOW_NEAR,
      far: SHADOW_FAR,
    });
    sun.shadow.normalBias = SHADOW_NORMAL_BIAS;
    sun.position.set(...SUN_POS);
    scene.add(sun, sun.target, new T.HemisphereLight(HEMI_SKY_COLOR, HEMI_GROUND_COLOR, HEMI_INTENSITY));

    let sim!: S;
    let view!: V;
    let name: ViewName = config.initialView;
    let said = '';
    let paused = false;
    let rate = Number(document.querySelector<HTMLButtonElement>('#rates [aria-pressed=true]')?.dataset['rate'] ?? 1);
    let carry = 0;
    let previous = 0;
    let cost = 0;
    let seen = 0;
    let shownAt = 0;
    let done = 0;
    let skies: Skies | null = null;
    const at = { x: 0, y: 0, z: 0 };

    function follow(): void {
      const to = config.follow?.(sim);
      if (!to) return;
      const x = to.x - at.x, y = (to.y ?? 0) - at.y, z = to.z - at.z;
      controls.target.x += x; controls.target.y += y; controls.target.z += z;
      camera.position.x += x; camera.position.y += y; camera.position.z += z;
      at.x = to.x; at.y = to.y ?? 0; at.z = to.z;
    }
    const cuts = [...document.querySelectorAll<HTMLButtonElement>('button.cut')];

    function look(next: ViewName): void {
      name = next;
      for (const b of document.querySelectorAll<HTMLButtonElement>('#views button')) {
        b.setAttribute('aria-pressed', String(b.dataset['view'] === next));
      }
      const wide = Math.max(1, WIDE_REFERENCE_ASPECT / camera.aspect);
      config.look(next, wide, controls, camera);
      at.x = at.y = at.z = 0;
      follow();
      controls.update();
    }

    function pause(value: boolean): void {
      paused = value;
      button('pause').textContent = value ? 'Resume' : 'Pause';
    }

    function reset(arg?: A): void {
      skies?.reset();
      sim?.dispose();
      view?.dispose();
      const built = config.create(core, arg);
      sim = built.sim;
      view = built.view;
      view.structure = button('structure').getAttribute('aria-pressed') === 'true';
      scene.add(view.group);
      carry = 0;
      seen = 0;
      shownAt = 0;
      previous = 0;
      done = 0;
      said = '';
      for (const b of cuts) b.disabled = false;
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

    if (sim instanceof MegaCrash && sim.exposed) skies = new Skies(scene, button('structure'), () => { pause(false); return sim as unknown as MegaCrash; });

    for (const b of cuts) {
      b.onclick = () => {
        const message = config.onAction(b, { sim, reset });
        done = sim.tick + 1;
        if (message !== undefined) {
          said = message;
          el('hint').textContent = message;
        }
        for (const o of cuts) o.disabled = !config.open?.(o, sim);
        pause(false);
      };
    }

    button('pause').onclick = () => pause(!paused);
    button('reset').onclick = () => reset();
    button('structure').onclick = () => {
      view.structure = !view.structure;
      button('structure').setAttribute('aria-pressed', String(view.structure));
    };
    for (const b of document.querySelectorAll<HTMLButtonElement>('#views button')) {
      b.onclick = () => look(b.dataset['view'] as ViewName);
    }
    for (const b of document.querySelectorAll<HTMLButtonElement>('#rates button')) {
      b.onclick = () => {
        rate = Number(b.dataset['rate']);
        for (const o of document.querySelectorAll('#rates button')) o.setAttribute('aria-pressed', String(o === b));
      };
    }

    function draw(now: number): void {
      if (!paused && previous) carry += Math.min(MAX_FRAME_DELTA_S, (now - previous) / 1000) * rate;
      previous = now;
      const began = performance.now();
      while (carry >= config.dt) {
        const t = performance.now();
        sim.step();
        cost += COST_SMOOTHING * (performance.now() - t - cost);
        view.sample(sim);
        carry -= config.dt;
        // Slow down rather than freeze when the machine cannot keep up.
        if (!stepped && performance.now() - began > REALTIME_STEP_BUDGET_MS) { carry = 0; break; }
      }
      sim.blend(carry / config.dt);
      const time = sim.tick * config.dt + carry;
      const passed = Math.max(0, time - shownAt);
      shownAt = time;
      follow();
      controls.update();
      view.update(sim, camera, passed);
      if (sim instanceof MegaCrash) skies?.update(sim, carry / config.dt, passed);
      renderer.render(scene, camera);

      if (now - seen > HUD_REFRESH_MS) {
        seen = now;
        el('load').textContent = sim.brokenCount > 0 ? 'Past breaking' : (sim.load * 100).toFixed(0) + '%';
        el('broken').textContent = `${sim.brokenCount.toLocaleString('en')} / ${sim.hull.beams.length.toLocaleString('en')}`;
        config.readout(sim, el);
        el('cost').textContent = (cost / (FRAME_RATE_HZ * config.dt)).toFixed(1) + ' ms per frame';
        const blowing = skies?.said ?? '';
        el('hint').textContent = blowing + (paused
          ? 'Paused. Drag to look around.'
          : blowing && sim.brokenCount && !done
            ? 'It is giving way.'
          : config.hint
            ? config.hint(sim, done, said)
            : done
              ? `${said} ${((sim.tick - done + 1) * config.dt).toFixed(0)} s ago.`
              : 'Standing. Try to bring it down.');
      }
      if (!stepped) requestAnimationFrame(draw);
    }

    // `?stepped=1`: a recorder draws each frame itself, `ms` of page time apart.
    const stepped = new URLSearchParams(location.search).has('stepped');
    let clock = 1;
    if (stepped) Object.assign(window, { stepColony: (ms: number) => draw(clock += ms), colonyTime: () => sim.tick * config.dt });
    requestAnimationFrame(draw);
    document.documentElement.dataset['ready'] = '1';
  }

  start().catch((error: Error) => {
    el('hint').textContent = 'Could not start: ' + error.message;
    console.error(error);
  });
}
