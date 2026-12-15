import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Core } from '../src/core.ts';
import { DEPTH, HEIGHT, RADIUS, SHOTS, frame, launch, masonry, type Shot } from '../src/masonry.ts';
import { writeNav } from './nav.ts';

writeNav();
const $ = (id: string) => document.getElementById(id)!;
const plain = $('plain');
const stage = $('stage');
const play = $('play') as HTMLButtonElement;
const seek = $('seek') as HTMLInputElement;
const speed = $('speed') as HTMLSelectElement;
const duration = 180;

// Chamfer the edges, keeping a flat face on each side of the stone.
function block(width: number) {
  const box = new T.BoxGeometry(1, 1, 1, 3, 3, 3);
  const p = box.attributes.position;
  const bevel = 0.054;
  const extent = new T.Vector3(width, HEIGHT, DEPTH).multiplyScalar(0.5).subScalar(bevel + 0.009);
  for (let i = 0; i < p.count; i++) {
    const v = new T.Vector3().fromBufferAttribute(p, i).multiplyScalar(6).round();
    const corner = v.clone().clampScalar(-1, 1);
    const normal = v.sub(corner).normalize();
    const offset = corner.multiply(extent).addScaledVector(normal, bevel);
    p.setXYZ(i, offset.x, offset.y, offset.z);
  }
  const shape = box.toNonIndexed();
  shape.computeVertexNormals();
  return shape;
}

function landscape(scene: T.Scene) {
  scene.background = new T.Color(0xc0e0e5);
  scene.fog = new T.Fog(0xc0e0e5, 16, 49);
  scene.add(new T.HemisphereLight(0xe2f1ff, 0xf1d5af, 1.65));
  const sun = new T.DirectionalLight(0xffedc2, 2.5);
  sun.position.set(-8, 12, 6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, near: 0.5, far: 42 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = 0.018;
  scene.add(sun);
  function prop(geometry: T.BufferGeometry, color: number, x: number, y: number, z: number) {
    const mesh = new T.Mesh(geometry, new T.MeshStandardMaterial({ color, flatShading: true }));
    mesh.position.set(x, y, z);
    mesh.receiveShadow = mesh.castShadow = true;
    scene.add(mesh);
    return mesh;
  }
  // A sun-bleached strip of earth beneath the wall helps show where pieces land.
  const field = new T.PlaneGeometry(160, 160, 160, 160).toNonIndexed();
  const vertices = field.attributes.position;
  const colors = new T.BufferAttribute(new Float32Array(vertices.count * 3), 3);
  const grass = new T.Color(0x85994e), earth = new T.Color(0xc09b6b);
  for (let i = 0; i < vertices.count; i += 3) {
    const x = vertices.getX(i), z = vertices.getY(i);
    const shade = Math.sin(i * 123.71);
    const edge = Math.max(Math.abs(x) - 5, Math.abs(z) - 0.7) + 0.25 * shade;
    const color = grass.clone().lerp(earth, T.MathUtils.clamp(0.76 - edge * 0.4, 0, 1))
      .multiplyScalar(0.97 + 0.06 * shade);
    for (let j = i; j < i + 3; j++) colors.setXYZ(j, color.r, color.g, color.b);
  }
  field.setAttribute('color', colors);
  const ground = prop(field, 0xffffff, 0, -0.01, 0);
  ground.material.vertexColors = true;
  ground.rotation.x = -Math.PI / 2;
  ground.castShadow = false;
  const hill = new T.IcosahedronGeometry(1, 1);
  const canopy = new T.ConeGeometry(1, 2.7, 7);
  const trunk = new T.CylinderGeometry(0.13, 0.18, 1.5, 6);
  for (let i = 0; i < 24; i++) {
    const angle = i * Math.PI / 12;
    const x = Math.cos(angle), z = Math.sin(angle);
    prop(hill, i % 2 ? 0x568175 : 0x698e6b, x * 33, -3, z * 33).scale.set(10, 6 + i * 7 % 9, 11);
    const d = 13 + i * 3 % 7;
    const size = 0.7 + i * 5 % 8 / 10;
    prop(trunk, 0x755337, d * x, 0.7, d * z);
    for (let j = 0; j < 2; j++) {
      const r = size * (1 - j * 0.24);
      prop(canopy, j ? 0x407250 : 0x265947, d * x, 0.65 + size * (1.2 + j * 0.96), d * z).scale.setScalar(r);
    }
  }
}

async function start() {
  const renderer = new T.WebGPURenderer({ canvas: document.querySelector('canvas')!, antialias: true, forceWebGL: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  await renderer.init();
  const response = await fetch('./beam_core.wasm');
  if (!response.ok) throw new Error('Missing physics build');
  const core = await Core.load(new Uint8Array(await response.arrayBuffer()));
  let wall = masonry(core);
  const scene = new T.Scene();
  landscape(scene);
  const camera = new T.PerspectiveCamera(38, 1, 0.1, 110);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.maxDistance = 29;
  controls.minDistance = 3;
  const blocks = wall.stones.map(({ width }, i) => {
    const color = [0xb69a7c, 0xc3ac8a, 0xbaa284, 0xaf967e, 0xcbb89c][i * 13 % 5];
    const mesh = new T.Mesh(block(width), new T.MeshStandardMaterial({ color }));
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  });
  const rock = new T.Mesh(new T.IcosahedronGeometry(RADIUS, 1),
    new T.MeshStandardMaterial({ color: 0x39373c, flatShading: true }));
  rock.castShadow = true;
  scene.add(rock);

  let frames = [frame(wall)];
  let cursor = 0;
  let running = false;
  let dirty = true;
  let previous = 0;
  function view() {
    controls.target.set(0, 1.9, 0.55);
    camera.position.set(5, 6, 13).multiplyScalar(Math.max(1, 1.36 / camera.aspect));
    if (scene.fog instanceof T.Fog) {
      scene.fog.near = camera.position.length() + 1;
      scene.fog.far = scene.fog.near + 32;
    }
    controls.update();
    dirty = true;
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = stage;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(w, h, false);
    view();
  }
  resize();
  new ResizeObserver(resize).observe(stage);
  controls.addEventListener('change', () => { dirty = true; });
  $('view').onclick = view;

  // Read a rigid pose from the simulated corners. Only the solver moves the stones.
  function show(index: number) {
    const { positions, broken, detached } = frames[index];
    const at = (n: number) => new T.Vector3().fromArray(positions, n * 3);
    rock.position.copy(at(wall.rock));
    blocks.forEach((mesh, i) => {
      const n = wall.stones[i].node;
      const origin = at(n);
      const x = at(n + 1).sub(origin).normalize();
      const z = x.clone().cross(at(n + 2).sub(origin)).normalize();
      const y = z.clone().cross(x);
      mesh.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, z));
      mesh.position.setScalar(0);
      for (let c = 0; c < 8; c++) mesh.position.addScaledVector(at(n + c), 1 / 8);
    });
    $('broken').textContent = String(broken);
    $('detached').textContent = String(detached);
    $('unit').textContent = detached === 1 ? 'loose stone' : 'loose stones';
    $('time').textContent = (index / 60).toFixed(2) + ' s';
    seek.value = String(index);
    dirty = true;
  }

  function playback(on: boolean) {
    running = on;
    previous = performance.now();
    play.textContent = on ? 'Pause' : cursor >= duration ? 'Replay' : 'Play';
  }
  function tick(now: number) {
    if (running) {
      const elapsed = Math.max(0, Math.min(80, now - previous));
      previous = now;
      cursor = Math.min(duration, cursor + elapsed * 0.06 * Number(speed.value));
      const index = Math.floor(cursor);
      while (index >= frames.length) {
        wall.world.step();
        frames.push(frame(wall));
      }
      seek.max = String(frames.length - 1);
      show(index);
      if (cursor === duration) playback(false);
    }
    if (dirty) {
      renderer.render(scene, camera);
      dirty = false;
    }
    requestAnimationFrame(tick);
  }
  play.onclick = () => {
    if (cursor === duration) cursor = 0;
    playback(!running);
  };
  seek.oninput = () => {
    cursor = Number(seek.value);
    playback(false);
    show(cursor);
  };
  const choices = Object.keys(SHOTS) as Shot[];
  for (const shot of choices) {
    const button = $(shot) as HTMLButtonElement;
    button.querySelector('span')!.textContent = SHOTS[shot] + ' m/s';
    button.disabled = false;
    button.onclick = () => {
      wall.world.free();
      wall = masonry(core);
      frames = [frame(wall)];
      launch(wall, shot);
      cursor = 0;
      seek.max = '0';
      play.disabled = seek.disabled = false;
      for (const key of choices) $(key).setAttribute('aria-pressed', String(key === shot));
      plain.textContent = 'Drag the timeline to inspect the impact. Each throw starts with a fresh wall.';
      show(0);
      playback(true);
    };
  }
  plain.textContent = 'Choose a throw. Drag the scene to orbit or scroll to zoom.';
  show(0);
  requestAnimationFrame(tick);
}

start().catch(error => { plain.textContent = 'Could not start the wall. ' + String(error); });
