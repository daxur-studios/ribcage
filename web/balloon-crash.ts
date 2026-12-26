// Plan 034, 34.7: the balloon base crash page. Drawing only. The physics is src/balloon-base.ts.
import * as T from 'three/webgpu';
import { BalloonBase, burns, type LiftGas, liftPerM3, type Place, PLACES } from '../src/balloon-base.ts';
import { BEAM_BROKEN, Core } from '../src/core.ts';

const $ = <E extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as E;
const stepped = new URLSearchParams(location.search).has('stepped');
const V = T.Vector3, UP = new V(0, 1, 0);
const AIM = { cell: 17.5, mount: 2.5, deck: -1.2 } as const;
type Aim = keyof typeof AIM;
const PUFFS = 240;
interface Skin { nodes: number[]; beams: number[] }

/** Every triangle of three joined beams, with the beams that hold it. */
function skins(beams: readonly [number, number][], first: number): Skin[] {
  const of = new Map<number, Map<number, number>>();
  const link = (a: number, b: number, i: number) => { if (!of.has(a)) of.set(a, new Map()); of.get(a)!.set(b, i); };
  beams.forEach(([a, b], i) => { link(a, b, first + i); link(b, a, first + i); });
  return beams.flatMap(([a, b], i) => [...of.get(a)!]
    .filter(([c]) => c > Math.max(a, b) && of.get(b)!.has(c))
    .map(([c, k]) => ({ nodes: [a, b, c], beams: [first + i, k, of.get(b)!.get(c)!] })));
}

async function start() {
  const [bytes, text] = await Promise.all([fetch('./beam_core.wasm').then((r) => r.arrayBuffer()), fetch('./plane.craft.json').then((r) => r.text())]);
  const core = await Core.load(new Uint8Array(bytes));
  const canvas = $<HTMLCanvasElement>('view');
  const renderer = new T.WebGPURenderer({ canvas, antialias: true, forceWebGL: true });
  await renderer.init();
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(44, 1, 1, 900);
  const sun = new T.DirectionalLight(0xfff0d0, 2.4);
  sun.position.set(60, 90, -50);
  scene.add(sun, new T.HemisphereLight(0xffe6bd, 0x9a5f38, 1.6));

  /** A mesh whose triangles are written again each frame. */
  function cloth(most: number, color: number) {
    const g = new T.BufferGeometry();
    const at = new T.BufferAttribute(new Float32Array(9 * most), 3), turn = new T.BufferAttribute(new Float32Array(9 * most), 3);
    g.setAttribute('position', at.setUsage(T.DynamicDrawUsage));
    g.setAttribute('normal', turn.setUsage(T.DynamicDrawUsage));
    const mesh = new T.Mesh(g, new T.MeshStandardMaterial({ color, roughness: 0.65, side: T.DoubleSide }));
    mesh.frustumCulled = false;
    scene.add(mesh);
    const corner = [new V(), new V(), new V()], flat = new V(), edge = new V(), out = new V();
    let used = 0;
    return {
      begin() { used = 0; },
      /** `round`: the middle of a ball, to shade it smoothly. */
      add(p: Float64Array, nodes: readonly number[], round?: T.Vector3) {
        if (used >= most) return;
        corner.forEach((v, i) => v.fromArray(p, 3 * nodes[i]!));
        flat.subVectors(corner[1]!, corner[0]!).cross(edge.subVectors(corner[2]!, corner[0]!)).normalize();
        corner.forEach((v, i) => {
          v.toArray(at.array, 9 * used + 3 * i);
          (round ? out.subVectors(v, round).normalize() : flat).toArray(turn.array, 9 * used + 3 * i);
        });
        used++;
      },
      end() { at.array.fill(0, 9 * used); at.needsUpdate = turn.needsUpdate = true; },
    };
  }
  const fabric = [cloth(400, 0xfff3dc), cloth(400, 0xf3a24f)], deck = cloth(600, 0xd8d2c4), plane = cloth(1200, 0xd8402e);
  const rods = new T.InstancedMesh(new T.CylinderGeometry(1, 1, 1, 6), new T.MeshStandardMaterial({ color: 0x4a4a52, roughness: 0.6 }), 300);
  const puffs = new T.InstancedMesh(new T.IcosahedronGeometry(1, 1), new T.MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false }), PUFFS);
  for (const mesh of [rods, puffs]) { mesh.frustumCulled = false; scene.add(mesh); }
  // Still clouds below, so sinking can be seen.
  const clouds = Array.from({ length: 30 }, (_, i) => {
    const cloud = new T.Mesh(new T.IcosahedronGeometry(1, 2), new T.MeshBasicMaterial({ transparent: true, opacity: 0.4, depthWrite: false }));
    cloud.scale.set(40 + 30 * (i * 0.618 % 1), 5 + 4 * (i * 0.37 % 1), 30);
    cloud.position.set((i * 0.7549 % 1 - 0.7) * 600, 40 - 170 * (i * 0.5698 % 1), 70 + 260 * (i * 0.311 % 1));
    scene.add(cloud);
    return cloud;
  });
  // Drawn only: four hangars and a runway stripe, riding the deck.
  const box = (w: number, h: number, d: number, color: number) => {
    const mesh = new T.Mesh(new T.BoxGeometry(w, h, d), new T.MeshStandardMaterial({ color, roughness: 0.7 }));
    mesh.matrixAutoUpdate = false;
    scene.add(mesh);
    return mesh;
  };
  const riders = [
    ...[[0, 0], [0, 1], [5, 0], [5, 1]].map(([i, j]) => ({ mesh: box(6, 4, 5, 0x5f8fa8), i: i!, j: j!, up: 2.1, side: j ? 2 : -2 })),
    ...[0, 1, 2, 3, 4, 5].map((i) => ({ mesh: box(5, 0.1, 0.7, 0xffffff), i, j: 1, up: 0.15, side: -4.75 })),
  ];

  const chosen: { aim: Aim; gas: LiftGas; place: Place } = { aim: 'cell', gas: 'helium', place: 'venus' };
  let s: BalloonBase, slow = false, debt = 0;
  let planeSkins: Skin[] = [], deckSkins: Skin[] = [];
  const smoke: { at: T.Vector3; go: T.Vector3; age: number; hot: boolean }[] = [];
  const looking = new V();

  function reset(launch: boolean) {
    s?.free();
    if (chosen.place === 'earth' && chosen.gas === 'air') chosen.gas = 'helium';
    const venus = chosen.place === 'venus', outside = PLACES[chosen.place];
    s = new BalloonBase(core, { gas: chosen.gas, place: chosen.place, ...(launch ? { plane: { text, at: [0, AIM[chosen.aim]] as const, rate: 7, range: 60 } } : {}) });
    debt = 0;
    smoke.length = 0;
    const inDeck = new Set(s.deck);
    planeSkins = skins(s.planeBeams, 0);
    deckSkins = skins(s.beams, s.planeBeams.length).filter((f) => f.nodes.every((n) => inDeck.has(n)));
    looking.set(0, 8, 0);
    scene.background = new T.Color(venus ? 0xe9b872 : 0x8fc4ea);
    scene.fog = new T.Fog(venus ? 0xe9b872 : 0x8fc4ea, 150, 480);
    for (const cloud of clouds) cloud.material.color.set(venus ? 0xf9e2b4 : 0xffffff);
    for (const key of ['aim', 'gas', 'place'] as const) for (const b of $(key).querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === chosen[key]));
    $('gas').querySelector<HTMLButtonElement>('[data-v=air]')!.disabled = !venus;
    $('go').textContent = launch ? 'Launch again' : 'Launch plane';
    $('hint').textContent = `1,000 m³ of this gas lifts ${Math.round(liftPerM3(chosen.gas, outside) / 9.81 * 1000)} kg here. `
      + (burns(chosen.gas, outside) ? 'It burns if a cell tears.' : 'It cannot burn here.');
    draw();
  }

  const q = new T.Quaternion(), m = new T.Matrix4(), a = new V(), b = new V(), c = new V(), x = new V(), y = new V(), z = new V(), hue = new T.Color();
  const node = (n: number, out: T.Vector3) => out.fromArray(s.p, 3 * n);
  const whole = (beam: number) => !(s.flags[beam]! & BEAM_BROKEN);
  const middle = (nodes: readonly number[], out: T.Vector3) => { out.set(0, 0, 0); for (const n of nodes) out.add(node(n, a)); return out.divideScalar(nodes.length); };

  /** Pale puffs where gas leaves, orange ones where it burns. Drawn only. */
  function emit(dt: number) {
    for (const f of smoke) {
      f.age += dt;
      f.at.addScaledVector(f.go, dt);
      f.go.multiplyScalar(1 - 1.5 * dt).y += (f.hot ? 12 : 6) * dt;
    }
    while (smoke.length && smoke[0]!.age > 1.6) smoke.shift();
    for (const cell of s.cells) {
      const leaking = cell.holds && cell.opening > 0 && cell.liftN > 0.05 * s.fullLiftN / 6;
      if (!leaking && !cell.burning) continue;
      middle(cell.nodes, c);
      const torn = cell.tris.filter((_, i) => !cell.triBeams[i]!.every(whole));
      for (let k = 0; k < Math.min(cell.burning ? 4 : 2, torn.length); k++) {
        const t = torn[(s.tick * 7 + k * 5) % torn.length]!, u = (s.tick * 0.618 + k * 0.37) % 1;
        const at = node(t[0], new V()).lerp(node(t[1], b), u).lerp(node(t[2], b), (u * 3.7) % 1);
        if (smoke.length < PUFFS) smoke.push({ at, go: at.clone().sub(c).normalize().multiplyScalar(cell.burning ? 7 : 16), age: 0, hot: cell.burning });
      }
    }
  }

  function draw() {
    const { p } = s;
    for (const f of fabric) f.begin();
    s.cells.forEach((cell, i) => {
      middle(cell.nodes, c);
      cell.tris.forEach((t, k) => { if (cell.triBeams[k]!.every(whole)) fabric[(i + (i >> 1)) % 2]!.add(p, t, c); });
    });
    for (const f of fabric) f.end();
    for (const [shape, list] of [[deck, deckSkins], [plane, planeSkins]] as const) {
      shape.begin();
      for (const f of list) if (f.beams.every(whole)) shape.add(p, f.nodes);
      shape.end();
    }

    let used = 0;
    const rod = (i: number, thick: number) => {
      if (!whole(i) || used >= rods.count) return;
      const [u, v] = s.ends(i), length = x.subVectors(node(v, b), node(u, a)).length();
      rods.setMatrixAt(used++, m.compose(a.add(b).multiplyScalar(0.5), q.setFromUnitVectors(UP, x.divideScalar(length)), z.set(thick, length, thick)));
    };
    for (const cell of s.cells) { for (const i of cell.mount) rod(i, 0.32); for (const i of cell.lines) rod(i, 0.1); }
    rods.instanceMatrix.array.fill(0, 16 * used);
    rods.instanceMatrix.needsUpdate = true;

    for (const { mesh, i, j, up, side } of riders) {
      const at = (r: number, k: number) => s.deck[2 * (r * 3 + k)]!, corners = [at(i, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1)];
      node(corners[0]!, a);
      x.subVectors(node(corners[1]!, b), a).normalize();
      y.crossVectors(node(corners[2]!, b).sub(a), x).normalize();
      z.crossVectors(x, y);
      middle(corners, c).addScaledVector(y, up).addScaledVector(z, side);
      mesh.matrix.makeBasis(x, y, z).setPosition(c);
      mesh.matrixWorldNeedsUpdate = true;
    }

    q.identity();
    puffs.instanceMatrix.array.fill(0);
    for (let i = 0; i < PUFFS; i++) {
      const f = smoke[i], old = Math.min(1, f?.age ?? 0);
      if (f) puffs.setMatrixAt(i, m.compose(f.at, q, z.setScalar((f.hot ? 1.4 : 0.5) + 1.6 * f.age)));
      puffs.setColorAt(i, f?.hot ? hue.setHSL(0.11 - 0.09 * old, 1, 0.6 - 0.35 * old) : hue.set(0xffffff));
    }
    puffs.instanceMatrix.needsUpdate = true;
    puffs.instanceColor!.needsUpdate = true;

    middle(s.deck, c).y += 9;
    looking.lerp(c, 0.1);
    const back = Math.max(1, 1.35 / camera.aspect);
    camera.position.set(looking.x + 58 * back, looking.y + 14 * back, looking.z - 62 * back);
    camera.lookAt(looking);
    renderer.render(scene, camera);
    panel();
  }

  $('cells').innerHTML = '<span><i></i><em></em></span>'.repeat(6);
  function panel() {
    let lift = 0;
    // As the camera sees them: far row on top, near row below.
    [5, 3, 1, 4, 2, 0].forEach((n, k) => {
      const cell = s.cells[n]!, on = s.attached(cell), share = on ? Math.max(0, 6 * cell.liftN / s.fullLiftN) : 0, card = $('cells').children[k]!;
      lift += share / 6;
      card.className = on ? '' : 'off';
      (card.children[0] as HTMLElement).style.height = `${100 * share}%`;
      card.children[1]!.textContent = on ? `${Math.round(100 * share)}%` : 'loose';
    });
    const sum = (of: (cell: BalloonBase['cells'][number]) => number[]) => String(s.cells.reduce((n, cell) => n + s.broken(of(cell)), 0));
    $('lift').textContent = `${Math.round(100 * lift)}%`;
    $('sink').textContent = `${Math.max(0, s.sinking).toFixed(1)} m/s`;
    $('torn').textContent = sum((cell) => cell.fabric);
    $('mounts').textContent = sum((cell) => cell.mount);
    $('deck').textContent = String(s.broken(s.deckBeams.map((_, i) => s.planeBeams.length + i)));
  }

  function advance(ms: number) {
    debt += Math.min(100, ms) * 0.06 * (slow ? 0.25 : 1);
    while (debt >= 1) { debt--; s.step(); emit(1 / 60); }
    draw();
  }
  function resize() {
    camera.aspect = canvas.clientWidth / canvas.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  }
  resize();
  reset(false);
  new ResizeObserver(() => { resize(); draw(); }).observe(canvas);
  for (const key of ['aim', 'gas', 'place'] as const) for (const button of $(key).querySelectorAll('button')) button.onclick = () => {
    Object.assign(chosen, { [key]: button.dataset.v });
    reset(false);
  };
  $('go').onclick = () => reset(true);
  $('slow').onclick = () => {
    slow = !slow;
    $('slow').setAttribute('aria-pressed', String(slow));
    $('rate').hidden = !slow;
  };
  if (stepped) Object.assign(window, { stepCrash: advance });
  else {
    let before = performance.now();
    renderer.setAnimationLoop((now: number) => { advance(now - before); before = now; });
  }
  document.documentElement.dataset.ready = '1';
}

start().catch((e) => { $('hint').textContent = String(e); console.error(e); });
