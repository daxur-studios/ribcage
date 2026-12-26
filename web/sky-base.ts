// Plan 034, 34.7: the floating base page. Drawing only. The physics is src/sky-base.ts.
import * as T from 'three/webgpu';
import { Core } from '../src/core.ts';
import type { AnchorLineParts } from '../src/parts/cable.ts';
import { groundHeight, HALF_MAP_M, type HoldMode, holdPower, SKY, SkyBase } from '../src/sky-base.ts';

const $ = <E extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as E;
const speed = $<HTMLInputElement>('speed'), steady = $<HTMLInputElement>('steady');
const buttons = [...document.querySelectorAll<HTMLButtonElement>('#modes button')];
const stepped = new URLSearchParams(location.search).has('stepped');
const V = T.Vector3, UP = new V(0, 1, 0);
const HINTS: Record<HoldMode, string> = {
  drift: 'Drift: the wind decides where the base goes. The propellers are off.',
  zone: 'Zone: floats freely inside the circle. The propellers only push at the edge.',
  hold: 'Hold point: the propellers fight the wind all the time.',
  anchor: 'Anchor: the chain on the ground takes the gusts. In a strong wind the anchor drags.',
};
/** Drawn pieces for each physics length, so a few points still look like a curve. */
const SMOOTH = 6;

async function start() {
  const core = await Core.load(new Uint8Array(await (await fetch('./beam_core.wasm')).arrayBuffer()));
  const canvas = $<HTMLCanvasElement>('view');
  const renderer = new T.WebGPURenderer({ canvas, antialias: true, forceWebGL: true });
  await renderer.init();
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(46, 1, 1, 1600);
  scene.background = new T.Color(0xe9b872);
  scene.fog = new T.Fog(0xe9b872, 160, 900);
  const sun = new T.DirectionalLight(0xfff0d0, 2.4);
  sun.position.set(-60, 90, 40);
  scene.add(sun, new T.HemisphereLight(0xffe6bd, 0x9a5f38, 1.7));
  addGround(scene);

  const base = new T.Group(), props: T.Object3D[] = [];
  buildBase(base, props);
  const marker = new T.Mesh(new T.TorusGeometry(1, 0.004, 6, 120).rotateX(Math.PI / 2), new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75 }));
  const pole = new T.Mesh(new T.CylinderGeometry(0.35, 0.35, SKY.floatM), new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45 }));
  scene.add(base, marker, pole);

  const ropes = new T.InstancedMesh(new T.CylinderGeometry(0.32, 0.32, 1, 6), new T.MeshBasicMaterial({ color: 0xfffaf0 }), 250);
  const links = new T.InstancedMesh(new T.TorusGeometry(0.8, 0.28, 5, 9).scale(0.65, 1, 1), new T.MeshStandardMaterial({ color: 0x35373d, metalness: 0.4, roughness: 0.5 }), 1200);
  const anchors = new T.InstancedMesh(new T.ConeGeometry(2.2, 3.4, 5), new T.MeshStandardMaterial({ color: 0xc7432f }), 8);
  const streaks = new T.InstancedMesh(new T.BoxGeometry(1, 0.06, 0.06), new T.MeshBasicMaterial({ color: 0xfff8e6, transparent: true, opacity: 0.5 }), 160);
  // Rope and chain are drawn thicker than they are, to be seen from the camera.
  for (const mesh of [ropes, links, anchors, streaks]) { mesh.frustumCulled = false; scene.add(mesh); }

  let s: SkyBase, running = true, rate = 1, debt = 0, ended = false;
  let trail: [number, number][] = [];
  const drift = Array.from({ length: streaks.count }, (_, i) => new V((i * 71) % 180 - 90, (i * 37) % 80 - 50, (i * 113) % 180 - 90));

  function reset() {
    s?.free();
    s = new SkyBase(core, { windMps: +speed.value, steady: steady.checked });
    trail = [];
    ended = false;
    choose('drift');
  }
  function choose(mode: HoldMode) {
    s.setMode(mode);
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    $('hint').textContent = HINTS[mode];
    draw();
  }

  const q = new T.Quaternion(), roll = new T.Quaternion(), m = new T.Matrix4(), one = new V(1, 1, 1);
  const points: T.Vector3[] = [], along = new V(), at = new V();
  /** A smooth curve through the physics points, drawn as rope or chain. */
  function drawLine(line: AnchorLineParts, count: { rope: number; link: number; anchor: number }) {
    const half = (line.nodes.length - 1) / 2;
    line.nodes.forEach((n, i) => (points[i] ??= new V()).set(s.p[3 * n]!, s.p[3 * n + 1]!, s.p[3 * n + 2]!));
    const get = (i: number) => points[Math.max(0, Math.min(line.nodes.length - 1, i))]!;
    const curve = (i: number, t: number, out: T.Vector3) => {
      const [a, b, c, d] = [get(i - 1), get(i), get(i + 1), get(i + 2)], u = t * t, w = u * t;
      return out.set(0, 0, 0).addScaledVector(a, (-w + 2 * u - t) / 2).addScaledVector(b, (3 * w - 5 * u + 2) / 2)
        .addScaledVector(c, (-3 * w + 4 * u + t) / 2).addScaledVector(d, (w - u) / 2);
    };
    const from = new V(), to = new V();
    // A line let go is not joined to the base any more.
    const lengths = line === s.line ? 2 * half : 2 * half - 1;
    for (let i = 0; i < lengths; i++) {
      const pieces = i < half ? Math.max(1, Math.round(get(i).distanceTo(get(i + 1)) / 2)) : SMOOTH;
      curve(i, 0, from);
      for (let k = 1; k <= pieces; k++) {
        curve(i, k / pieces, to);
        along.subVectors(to, from);
        const length = along.length();
        q.setFromUnitVectors(UP, along.normalize());
        at.addVectors(from, to).multiplyScalar(0.5);
        if (i < half) {
          at.y = Math.max(at.y, groundHeight(at.x, at.z) + 0.2);
          if (k % 2) q.multiply(roll.setFromAxisAngle(UP, Math.PI / 2));
          if (count.link < links.count) links.setMatrixAt(count.link++, m.compose(at, q, one));
        } else if (count.rope < ropes.count) ropes.setMatrixAt(count.rope++, m.compose(at, q, along.set(1, length, 1)));
        from.copy(to);
      }
    }
    if (count.anchor < anchors.count) anchors.setMatrixAt(count.anchor++, m.compose(at.copy(points[0]!).setY(points[0]!.y + 0.5), q.identity(), one));
  }

  const x = new V(), y = new V(), z = new V();
  /** Camera aim from the base, east and south, then its distance. Eased, so a mode change does not jump. */
  const shot = new V(0, 0, 1);
  function draw() {
    const { p } = s, node = (i: number, out: T.Vector3) => out.set(p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!);
    node(0, base.position);
    node(1, x).sub(base.position).normalize();
    node(7, y).sub(base.position).negate().normalize();
    z.crossVectors(x, y).normalize();
    base.quaternion.setFromRotationMatrix(m.makeBasis(x, y, z));

    const push = Math.hypot(s.thrust[0], s.thrust[2]), heading = Math.atan2(-s.thrust[2], s.thrust[0]);
    for (const prop of props) {
      if (push > 1) prop.rotation.y = heading;
      prop.children[0]!.rotation.x = s.tick * 0.9 * Math.min(1, push / 2000);
      prop.children[1]!.scale.set(1, push / SKY.maxThrustN * 14 + 0.001, 1);
    }

    const [tx, tz] = s.target, zone = s.mode === 'zone', hold = s.mode === 'hold';
    marker.visible = zone || hold;
    marker.position.set(tx, SKY.floatM - 6, tz);
    marker.scale.setScalar(zone ? SKY.zoneM : 14);
    pole.visible = marker.visible;
    pole.position.set(tx, SKY.floatM / 2 - 6, tz);

    const count = { rope: 0, link: 0, anchor: 0 };
    if (s.line) drawLine(s.line, count);
    for (const line of s.dropped.slice(-3)) drawLine(line, count);
    // Unused pieces are drawn at no size. The renderer sizes its buffer by the count at the first draw,
    // so a count that starts at 0 and grows later shows nothing.
    for (const [mesh, used] of [[ropes, count.rope], [links, count.link], [anchors, count.anchor]] as const) {
      mesh.instanceMatrix.array.fill(0, 16 * used);
      mesh.instanceMatrix.needsUpdate = true;
    }

    const wind = s.wind, blow = Math.hypot(wind[0], wind[2]);
    q.setFromAxisAngle(UP, Math.atan2(-wind[2], wind[0]));
    drift.forEach((d, i) => streaks.setMatrixAt(i, m.compose(at.copy(d).add(base.position), q, along.set(0.2 + blow * 0.35, 1, 1))));
    streaks.instanceMatrix.needsUpdate = true;

    // Frame the base and the ground end of its line, or of one just let go.
    const last = s.line ?? s.dropped.at(-1), n = last && 3 * last.anchor;
    const ax = n ? p[n]! - base.position.x : 0, az = n ? p[n + 2]! - base.position.z : 0, apart = Math.hypot(ax, az);
    const share = n && apart < 170 ? 0.5 : 0;
    shot.lerp(at.set(ax * share, az * share, share ? 0.95 + apart / 220 : 1), 0.06);
    const back = Math.max(1, 1.25 / camera.aspect) * shot.z, cx = base.position.x + shot.x, cz = base.position.z + shot.y;
    camera.position.set(cx + 30 * back, 74 * back, cz + 125 * back);
    camera.lookAt(cx, 40, cz);
    renderer.render(scene, camera);

    const kW = (w: number) => w >= 999_500 ? (w / 1e6).toFixed(1) + ' MW' : Math.round(w / 1000) + ' kW';
    $('now').textContent = kW(s.powerW);
    $<HTMLMeterElement>('bar').value = s.powerW / 1000;
    $('wind').textContent = blow.toFixed(1) + ' m/s';
    $('far').textContent = Math.round(s.fromTarget) + ' m';
    $('need').textContent = kW(holdPower(+speed.value));
    $('need2').textContent = kW(holdPower(2 * +speed.value));
    $('speedOut').textContent = speed.value + ' m/s';
    $('play').textContent = running ? 'Pause' : 'Play';
    $('fast').setAttribute('aria-pressed', String(rate > 1));
    $('rate').hidden = rate === 1;
    for (const b of buttons) {
      const used = s.used[b.dataset.mode as HoldMode];
      b.querySelector('span')!.textContent = used.seconds < 1 ? 'not tried yet' : `average ${kW(used.joules / used.seconds)}`;
    }
    drawMap(blow);
  }

  const map = $<HTMLCanvasElement>('map').getContext('2d')!;
  function drawMap(blow: number) {
    const [bx, , bz] = s.position, [tx, tz] = s.target, span = Math.max(150, Math.abs(bx - tx) + 40, Math.abs(bz - tz) + 40), k = 190 / span;
    const px = (a: number) => 190 + (a - tx) * k, pz = (a: number) => 190 + (a - tz) * k;
    const dot = (a: number, b: number, r: number, colour: string) => { map.fillStyle = colour; map.beginPath(); map.arc(px(a), pz(b), r, 0, 7); map.fill(); };
    map.clearRect(0, 0, 380, 380);
    map.lineWidth = 3;
    map.strokeStyle = s.mode === 'zone' ? '#ffc46b' : '#7d5c40';
    map.beginPath(); map.arc(190, 190, SKY.zoneM * k, 0, 7); map.stroke();
    map.strokeStyle = '#fff4e2aa';
    map.beginPath();
    for (const [a, b] of trail) map.lineTo(px(a), pz(b));
    map.stroke();
    dot(tx, tz, 5, '#fff');
    if (s.line) {
      const n = 3 * s.line.anchor;
      map.strokeStyle = '#c7432f';
      map.beginPath(); map.moveTo(px(bx), pz(bz)); map.lineTo(px(s.p[n]!), pz(s.p[n + 2]!)); map.stroke();
      dot(s.p[n]!, s.p[n + 2]!, 7, '#e05b45');
    }
    dot(bx, bz, 10, '#ffc46b');
    // Wind arrow in the corner.
    const [wx, , wz] = s.wind;
    if (blow < 0.1) return;
    map.save();
    map.translate(48, 48); map.rotate(Math.atan2(wz, wx));
    map.strokeStyle = map.fillStyle = '#9fd8ff'; map.lineWidth = 5;
    map.beginPath(); map.moveTo(-26, 0); map.lineTo(14, 0); map.stroke();
    map.beginPath(); map.moveTo(30, 0); map.lineTo(10, -12); map.lineTo(10, 12); map.fill();
    map.restore();
  }

  function advance(ms: number) {
    if (running && !ended) {
      debt += Math.min(100, ms) * 0.06 * rate;
      while (debt >= 1) {
        debt--;
        s.step();
        const [wx, , wz] = s.wind, [vx, , vz] = s.velocity;
        for (const d of drift) {
          d.x = (d.x + (wx - vx) / 60 + 270) % 180 - 90;
          d.z = (d.z + (wz - vz) / 60 + 270) % 180 - 90;
        }
        if (s.tick % 20 === 0) trail.push([s.p[0]!, s.p[2]!]);
        if (trail.length > 600) trail.shift();
        if (Math.max(Math.abs(s.p[0]!), Math.abs(s.p[2]!)) > HALF_MAP_M - 130) {
          ended = true;
          $('hint').textContent = 'The base has drifted to the edge of the test area. Press Start again.';
          break;
        }
      }
    }
    draw();
  }

  function resize() {
    camera.aspect = canvas.clientWidth / canvas.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
  }
  resize();
  reset();
  new ResizeObserver(() => { resize(); draw(); }).observe(canvas);
  for (const b of buttons) b.onclick = () => choose(b.dataset.mode as HoldMode);
  speed.oninput = () => { s.windMps = +speed.value; draw(); };
  steady.onchange = () => { s.steady = steady.checked; };
  $('marker').onclick = () => { s.targetHere(); draw(); };
  $('play').onclick = () => { running = !running; draw(); };
  $('fast').onclick = () => { rate = rate > 1 ? 1 : 6; draw(); };
  $('reset').onclick = reset;
  if (stepped) Object.assign(window, { stepSky: advance });
  else {
    let before = performance.now();
    renderer.setAnimationLoop((now: number) => { advance(now - before); before = now; });
  }
  document.documentElement.dataset.ready = '1';
}

function addGround(scene: T.Scene) {
  const n = SKY.gridCells, g = new T.PlaneGeometry(2 * HALF_MAP_M, 2 * HALF_MAP_M, n, n).rotateX(-Math.PI / 2), p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) p.setY(i, groundHeight(p.getX(i), p.getZ(i)));
  g.computeVertexNormals();
  scene.add(new T.Mesh(g, new T.MeshStandardMaterial({ color: 0xb8713f, roughness: 1 })));
  // Flat stones for a sense of speed. They are drawn only, so they stay low.
  const stones = new T.InstancedMesh(new T.IcosahedronGeometry(1, 0), new T.MeshStandardMaterial({ color: 0x8f5530, flatShading: true }), 1500);
  const o = new T.Object3D();
  for (let i = 0; i < stones.count; i++) {
    const x = (i * 0.754877666 % 1 - 0.5) * 2 * HALF_MAP_M, z = (i * 0.569840291 % 1 - 0.5) * 2 * HALF_MAP_M, r = 1 + 2.5 * (i * 0.618 % 1);
    o.position.set(x, groundHeight(x, z), z);
    o.scale.set(r * 1.5, 0.3, r);
    o.rotation.y = i;
    o.updateMatrix();
    stones.setMatrixAt(i, o.matrix);
  }
  scene.add(stones);
}

function buildBase(base: T.Group, props: T.Object3D[]) {
  const add = (parent: T.Object3D, g: T.BufferGeometry, color: number, x = 0, y = 0, z = 0) => {
    const mesh = new T.Mesh(g, new T.MeshStandardMaterial({ color, roughness: 0.6, flatShading: true }));
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  };
  add(base, new T.CylinderGeometry(11, 10, 1.2, 6).rotateY(Math.PI / 6), 0xe8e2d4);
  add(base, new T.ConeGeometry(3, 5, 6).rotateX(Math.PI), 0x9b8f80, 0, -3);
  add(base, new T.SphereGeometry(3.4, 14, 8, 0, 7, 0, Math.PI / 2), 0x8ecfd6, 0, 0.6);
  for (const [x, z, h] of [[4.5, 2, 2.4], [-4, 3, 3.2], [-2, -5, 1.8], [4, -4, 2.8]] as const) add(base, new T.BoxGeometry(2, h, 2), 0xf7efe0, x, 0.6 + h / 2, z);
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3, c = Math.cos(a), k = Math.sin(a);
    const cell = add(base, new T.SphereGeometry(4.6, 18, 12), i % 2 ? 0xf3a24f : 0xfff3dc, 11 * c, 8, 11 * k);
    cell.scale.y = 1.15;
    (cell.material as T.MeshStandardMaterial).flatShading = false;
    add(base, new T.CylinderGeometry(0.14, 0.14, 5), 0x5b5148, 10.4 * c, 2.4, 10.4 * k);
    if (i % 2) continue;
    const prop = new T.Group();
    prop.position.set(11.5 * c, -1.6, 11.5 * k);
    // Spins about its own x axis, which points along the push.
    const blades = new T.Group();
    add(blades, new T.BoxGeometry(0.2, 5, 0.6), 0x3d434d);
    add(blades, new T.BoxGeometry(0.2, 0.6, 5), 0x3d434d);
    const jet = new T.Mesh(new T.ConeGeometry(1.7, 1, 12, 1, true).rotateX(Math.PI).translate(0, 0.5, 0), new T.MeshBasicMaterial({ color: 0xbfeaff, transparent: true, opacity: 0.4, depthWrite: false }));
    jet.rotation.z = Math.PI / 2;
    prop.add(blades, jet);
    base.add(prop);
    props.push(prop);
  }
}

start().catch((e) => { $('hint').textContent = String(e); console.error(e); });
