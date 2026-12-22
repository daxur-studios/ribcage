// Purpose: plan 039, phases 39.4 and 39.10: rotors on a page. Two helicopters among people and boxes,
// a held plane blowing on what stands behind it or parachutes past it, a low pass, and a dive into the ground. Every beam,
// skin panel, person and blade piece is drawn from the live node positions.
// Value: the owner can watch the wash push people, cut a tail and see the blades shatter, in the same
// scenes the headless tests measure. Dust and sparks are drawing only; they follow the wash the
// simulation uses and never feed back into it.
import * as T from 'three/webgpu';
import { Core } from '../src/core.ts';
import { HeliSim, HOVER_HEIGHT, poseOf } from '../src/helicopter.ts';
import { CHUTE_SPOTS, CRASH_CROWD, CRASH_DIVE, crowdRound, PAD_CROWD, parachutes, PROP_BLAST_SPOTS, type Chute, type CrowdMember } from '../src/helipad.ts';
import type { Cat } from '../src/parts/cat.ts';
import type { Walker } from '../src/parts/walker.ts';
import { PropPlaneSim } from '../src/prop-plane.ts';
import type { V3 } from '../src/rotor.ts';

const el = (id: string) => document.getElementById(id)!;
const checked = (id: string) => (el(id) as HTMLInputElement).checked;
const play = el('play') as HTMLButtonElement;
const cutButton = el('cut') as HTMLButtonElement;
const driveButton = el('drive') as HTMLButtonElement;
const V = T.Vector3, up = new V(0, 1, 0);
const deg = 180 / Math.PI;

const SCENES = ['single', 'tandem', 'blast', 'chutes', 'lowpass', 'crash'] as const;
type SceneId = (typeof SCENES)[number];
/** Seconds each scene runs before it stops. */
const SECONDS: Record<SceneId, number> = { single: 30, tandem: 30, blast: 12, chutes: 9, lowpass: 8, crash: 10 };
/** Slow motion after a shattering strike: how slow, and for how many steps. */
const SLOW = 0.2, SLOW_STEPS = 45;
/** The torso's six faces over its eight corners (bit 0 x, bit 1 y, bit 2 z). */
const FACES = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
const PEOPLE = [0x3f7fd0, 0xd06a3f, 0x7a58c0, 0x2f9c84];

async function start() {
  const core = await fetch('./beam_core.wasm').then((r) => r.arrayBuffer()).then((b) => Core.load(b));
  const canvas = el('view') as HTMLCanvasElement;
  const renderer = new T.WebGPURenderer({ canvas, antialias: true, forceWebGL: true });
  await renderer.init();
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  const scene = new T.Scene();
  scene.background = new T.Color(0x9cc3d8);
  scene.fog = new T.Fog(0x9cc3d8, 60, 170);
  const camera = new T.PerspectiveCamera(42, 1, 0.1, 400);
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

  const ground = new T.Mesh(new T.PlaneGeometry(800, 800), new T.MeshStandardMaterial({ color: 0x5f7a58 }));
  ground.rotation.x = -Math.PI / 2;
  const grid = new T.GridHelper(400, 200, 0x86a07c, 0x6d8a66);
  grid.position.y = 0.01;
  const pad = new T.Mesh(new T.CircleGeometry(6, 48), new T.MeshStandardMaterial({ color: 0x5b6670 }));
  pad.rotation.x = -Math.PI / 2;
  pad.position.y = 0.02;
  const shadow = new T.Mesh(new T.CircleGeometry(3, 32), new T.MeshBasicMaterial({ color: 0x2c3a2a, transparent: true, opacity: 0.35, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.03;
  scene.add(ground, grid, pad, shadow);

  const cylinder = new T.CylinderGeometry(1, 1, 1, 8), sphere = new T.SphereGeometry(1, 14, 10), cube = new T.BoxGeometry(1, 1, 1);
  const paint = (color: number) => new T.MeshStandardMaterial({ color, roughness: 0.75, side: T.DoubleSide });
  const bladePaint = paint(0x23313b), skinPaint = paint(0xf0e4c8), cratePaint = paint(0xb98a4e), shoePaint = paint(0x2f3743), catPaint = paint(0xd99a3c);
  skinPaint.flatShading = true;

  let id: SceneId = SCENES.find((s) => s === new URLSearchParams(location.search).get('scene')) ?? 'single';
  let sim: HeliSim | PropPlaneSim;
  let crowd: CrowdMember[] = [];
  let chutes: Chute[] = [];
  let canopies: { cloth: T.Mesh; load: T.Mesh; lines: T.Mesh[] }[] = [];
  let beams: T.InstancedMesh;
  let rotors: { group: T.Group; disc: T.Mesh; blades: T.Group }[] = [];
  let pieces: T.Mesh[] = [];
  let people: { member: CrowdMember; body: T.Mesh; limbs: T.Mesh[]; head: T.Mesh | null }[] = [];
  let skin: T.Mesh | null = null, skinSpan: number[] = [];
  const live = new T.Group();
  scene.add(live);
  let running = false, debt = 0, last = 0, slowUntil = -1, seenStrikes = 0, camHold = 0;
  const camTarget = new V(0, 3, 0);
  const heli = () => (sim instanceof HeliSim ? sim : null);
  const plane = () => (sim instanceof PropPlaneSim ? sim : null);
  const craft = () => (sim instanceof HeliSim ? sim.h.flight : sim.flight).loaded.craft;

  // Dust and sparks: one pool of small spheres. Dust rides the rotor wash; sparks fall.
  const POOL = 700;
  const dust = new T.InstancedMesh(new T.SphereGeometry(1, 7, 5), new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45, depthWrite: false }), POOL);
  dust.frustumCulled = false;
  scene.add(dust);
  const grains = Array.from({ length: POOL }, () => ({ p: new V(), v: new V(), life: 0, span: 1, size: 0, spark: false }));
  let nextGrain = 0, seed = 1;
  /** Drawing-only noise, seeded so a replay looks the same. */
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const dustColour = new T.Color(0xc9bb95), sparkColour = new T.Color(0xffb03a);
  // Colours must exist before the first draw, or the material is built without them.
  for (let i = 0; i < POOL; i++) dust.setColorAt(i, dustColour);
  function grain(p: V3, v: V3, span: number, size: number, spark = false) {
    const g = grains[nextGrain]!;
    dust.setColorAt(nextGrain, spark ? sparkColour : dustColour);
    dust.instanceColor!.needsUpdate = true;
    nextGrain = (nextGrain + 1) % POOL;
    g.p.set(...p);
    g.v.set(...v);
    g.life = g.span = span;
    g.size = size;
    g.spark = spark;
  }

  const material = () => new T.MeshStandardMaterial({ color: 0xffffff });
  const part = (geometry: T.BufferGeometry, m: T.Material) => {
    const out = new T.Mesh(geometry, m);
    out.frustumCulled = false;
    live.add(out);
    return out;
  };
  const quads = (count: number, m: T.Material) => {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(new Float32Array(count * 12), 3));
    g.setIndex(Array.from({ length: count }, (_, f) => [4 * f, 4 * f + 1, 4 * f + 2, 4 * f, 4 * f + 2, 4 * f + 3]).flat());
    return part(g, m);
  };

  /** Makes the meshes of the scene now loaded. Beams: cabin yellow, the piece a cut removes red, the rest steel. */
  function build() {
    live.clear();
    const c = craft(), h = heli()?.h;
    const cabin = new Set(h?.cabin), cut = new Set(h?.cut);
    beams = new T.InstancedMesh(new T.CylinderGeometry(0.04, 0.04, 1, 6), material(), c.beams.length);
    beams.frustumCulled = false;
    const colour = new T.Color();
    c.beams.forEach((b, i) => beams.setColorAt(i, colour.setHex(cabin.has(b.a) && cabin.has(b.b) ? 0xffc23a : cut.has(b.a) || cut.has(b.b) ? 0xe2553a : 0xb4c0c8)));
    live.add(beams);
    rotors = sim.rig.rotors.map((r) => {
      const { radius, blades: count } = r.spin.d;
      const group = new T.Group(), blades = new T.Group();
      const disc = new T.Mesh(new T.CircleGeometry(radius, 48), new T.MeshBasicMaterial({ color: 0xe9f4fa, transparent: true, opacity: 0.25, side: T.DoubleSide, depthWrite: false }));
      disc.rotation.x = -Math.PI / 2;
      for (let k = 0; k < count; k++) {
        const arm = new T.Group();
        const blade = new T.Mesh(cube, bladePaint);
        blade.scale.set(radius * 0.96, 0.05, 0.08 * radius);
        blade.position.x = radius / 2;
        arm.add(blade);
        arm.rotation.y = (k * 2 * Math.PI) / count;
        blades.add(arm);
      }
      const hub = new T.Mesh(cylinder, bladePaint);
      hub.scale.set(0.16, 0.26, 0.16);
      group.add(disc, blades, hub);
      live.add(group);
      return { group, disc, blades };
    });
    pieces = [];
    skin = null;
    const p = plane();
    if (p) {
      skin = quads(p.skins.length, skinPaint);
      skinSpan = p.skins.map((q) => span(q, p.pos));
    }
    canopies = chutes.map((_, i) => ({ cloth: quads(1, cloth(CANOPY[i % 2]!)), load: part(cube, cratePaint), lines: Array.from({ length: 4 }, () => part(cylinder, bladePaint)) }));
    people = crowd.map((member, i) => {
      if (!member.walker) return { member, body: quads(6, cratePaint), limbs: [], head: null };
      const coat = member.kind === 'cat' ? catPaint : paint(PEOPLE[i % PEOPLE.length]!);
      const human = 'ankles' in member.walker;
      return { member, body: quads(6, coat), limbs: Array.from({ length: human ? 10 : 8 }, (_, k) => part(k === 8 || k === 9 || k > 7 ? cube : cylinder, human && k > 7 ? shoePaint : coat)), head: human ? part(sphere, paint(0xe8b894)) : null };
    });
  }

  const CANOPY = [0xe2553a, 0xffc23a];
  /** Canopy cloth lets the sky's light through, so it keeps its colour from below. */
  const cloth = (color: number) => {
    const m = paint(color);
    m.emissive.setHex(color);
    m.emissiveIntensity = 0.55;
    return m;
  };
  const at = (pos: Float64Array, n: number, out = new V()) => out.set(pos[3 * n]!, pos[3 * n + 1]!, pos[3 * n + 2]!);
  const mean = (pos: Float64Array, nodes: number[]) => nodes.reduce((s, n) => s.add(at(pos, n)), new V()).divideScalar(nodes.length);
  const span = (q: number[], pos: Float64Array) => Math.max(at(pos, q[0]!).distanceTo(at(pos, q[2]!)), at(pos, q[1]!).distanceTo(at(pos, q[3]!)));
  function rod(m: T.Object3D, a: T.Vector3, b: T.Vector3, radius: number) {
    const d = b.clone().sub(a), length = d.length();
    m.position.copy(a).addScaledVector(d, 0.5);
    m.quaternion.setFromUnitVectors(up, d.divideScalar(length || 1));
    m.scale.set(radius, length, radius);
  }
  /** Moves a quad mesh's corners to their nodes; `null` hides a quad. */
  function place(m: T.Mesh, faces: (number[] | null)[], pos: Float64Array) {
    const a = m.geometry.getAttribute('position') as T.BufferAttribute;
    faces.forEach((q, f) => {
      for (let k = 0; k < 4; k++) {
        const n = q?.[k];
        if (n === undefined) a.setXYZ(4 * f + k, 0, -50, 0);
        else a.setXYZ(4 * f + k, pos[3 * n]!, pos[3 * n + 1]!, pos[3 * n + 2]!);
      }
    });
    a.needsUpdate = true;
    m.geometry.computeVertexNormals();
  }
  function drawWalker(limbs: T.Mesh[], head: T.Mesh | null, walker: Walker | Cat, pos: Float64Array) {
    if (!('ankles' in walker)) {
      walker.hinges.forEach((h, leg) => {
        const hip = mean(pos, [h.hip, h.hip + 1]), knee = mean(pos, [h.knee, h.knee + 1]);
        rod(limbs[2 * leg]!, hip, knee, 0.03);
        rod(limbs[2 * leg + 1]!, knee, mean(pos, walker.feet.slice(2 * leg, 2 * leg + 2)), 0.022);
      });
      return;
    }
    const first = walker.torso[0]!;
    for (let s = 0; s < 2; s++) {
      // The builder's order: torso 8, feet 4 + 4, then per leg six hinge triples.
      const hinge = first + 16 + 18 * s;
      const hip = mean(pos, [hinge + 3, hinge + 4]), knee = mean(pos, [hinge + 6, hinge + 7]), ankle = mean(pos, [hinge + 15, hinge + 16]);
      const foot = walker.feet.slice(4 * s, 4 * s + 4);
      rod(limbs[2 * s]!, hip, knee, 0.065);
      rod(limbs[2 * s + 1]!, knee, ankle, 0.05);
      const shoe = limbs[8 + s]!;
      const along = mean(pos, [foot[2]!, foot[3]!]).sub(mean(pos, [foot[0]!, foot[1]!]));
      shoe.position.copy(mean(pos, foot));
      shoe.scale.set(0.11, 0.08, along.length() + 0.06);
      shoe.quaternion.setFromUnitVectors(new V(0, 0, 1), along.normalize());
      const { shoulder, elbow } = walker.armHinges[s]!;
      const e = mean(pos, [elbow, elbow + 1]);
      rod(limbs[4 + 2 * s]!, mean(pos, [shoulder, shoulder + 1]), e, 0.045);
      rod(limbs[5 + 2 * s]!, e, at(pos, walker.hands[s]!), 0.038);
    }
    head!.position.copy(at(pos, walker.head));
    head!.scale.setScalar(0.13);
  }

  const a = new V(), b = new V(), m = new T.Matrix4(), q = new T.Quaternion(), s = new V();
  /** The craft's middle, its motion and how far it leans. */
  function motion() {
    const p = plane();
    if (p) {
      const st = p.state();
      return { centre: new V(...st.centre), speed: st.speed, tilt: Math.acos(Math.max(-1, Math.min(1, st.up[1]))) };
    }
    const h = heli()!, pose = poseOf(h.h, h.pos), was = poseOf(h.h, h.rig.prev);
    return { centre: new V(...pose.centre), speed: 60 * new V(...pose.centre).distanceTo(new V(...was.centre)), tilt: pose.tilt };
  }

  function draw() {
    const pos = sim.pos;
    craft().beams.forEach((beam, i) => {
      if (sim.broken.has(i)) m.makeScale(0, 0, 0);
      else {
        at(pos, beam.a, a);
        at(pos, beam.b, b);
        q.setFromUnitVectors(up, b.clone().sub(a).normalize());
        m.compose(a.clone().lerp(b, 0.5), q, s.set(1, a.distanceTo(b), 1));
      }
      beams.setMatrixAt(i, m);
    });
    beams.instanceMatrix.needsUpdate = true;
    const p = plane();
    // A skin panel goes when its corners have spread a third past their spacing.
    if (p && skin) place(skin, p.skins.map((quad, i) => (span(quad, pos) > 1.33 * skinSpan[i]! ? null : quad)), pos);
    sim.rig.rotors.forEach((r, i) => {
      const v = rotors[i]!, rate = r.spin.omega / r.spin.omega0;
      at(pos, r.tail, a);
      at(pos, r.head, b);
      v.group.position.copy(b);
      v.group.quaternion.setFromUnitVectors(up, b.clone().sub(a).normalize());
      v.disc.visible = v.blades.visible = r.spin.intact;
      // Drawn slower than it turns: at full speed the frame rate would make the blades stand still.
      v.blades.rotation.y = (r.spin.d.sense < 0 ? -1 : 1) * sim.tick * 0.35 * Math.min(1, rate + 0.02);
      (v.disc.material as T.MeshBasicMaterial).opacity = 0.28 * rate;
    });
    const made = sim.rig.pieces.flatMap((piece) => piece.nodes.slice(1).map((n, k) => [piece.nodes[k]!, n] as const));
    while (pieces.length < made.length) pieces.push(part(cube, bladePaint));
    made.forEach(([n0, n1], i) => {
      if (3 * n1 + 2 >= pos.length) return;
      rod(pieces[i]!, at(pos, n0, a), at(pos, n1, b), 0.05);
      pieces[i]!.scale.z = 0.2;
    });
    chutes.forEach((c, i) => {
      const v = canopies[i]!;
      place(v.cloth, [c.canopy], pos);
      v.load.position.copy(at(pos, c.load, b));
      v.load.scale.setScalar(0.45);
      v.lines.forEach((l, k) => rod(l, at(pos, c.canopy[k]!, a), b, 0.015));
    });
    for (const one of people) {
      place(one.body, FACES.map((f) => f.map((k) => one.member.nodes[k]!)), pos);
      if (one.member.walker) drawWalker(one.limbs, one.head, one.member.walker, pos);
    }
    grains.forEach((g, i) => {
      const left = Math.max(0, g.life / g.span);
      const size = g.life <= 0 ? 0 : g.spark ? g.size : g.size * (1.6 - left) * Math.min(1, left * 3);
      // Streaks along the way they fly show the wind's direction.
      const v = g.v.length(), stretch = 1 + Math.min(g.spark ? 6 : 4, 0.35 * v);
      q.setFromUnitVectors(up, v > 0.01 ? a.copy(g.v).divideScalar(v) : up);
      dust.setMatrixAt(i, m.compose(g.p, q, s.set(size, size * stretch, size)));
    });
    dust.instanceMatrix.needsUpdate = true;

    const now = motion(), shattered = sim.rig.strikes.filter((k) => k.shattered).length;
    shadow.position.set(now.centre.x, 0.03, now.centre.z);
    shadow.scale.setScalar(1 + Math.max(0, now.centre.y) * 0.05);
    const height = Math.max(0, heli() ? now.centre.y - heli()!.home.centre[1] : now.centre.y - 1.6);
    el('height').textContent = height.toFixed(1) + ' m';
    el('tilt').textContent = (now.tilt * deg).toFixed(0) + '°';
    el('speed').textContent = now.speed.toFixed(0) + ' m/s';
    const main = sim.rig.rotors[0]!.spin;
    el('spin').textContent = main.intact ? ((100 * main.omega) / main.omega0).toFixed(0) + '%' : 'Shattered';
    el('wash').textContent = sim.rig.windForce(sim.world).toFixed(0) + ' N';
    el('breaks').textContent = String(sim.broken.size);
    el('time').textContent = (sim.tick / 60).toFixed(1) + ' s';
    el('hint').textContent = hint(height, shattered);
    aim(now.centre);
    renderer.render(scene, camera);
  }

  function hint(height: number, shattered: number): string {
    const h = heli();
    if (sim.tick === 0) return {
      single: 'One main rotor, and a tail rotor to cancel its torque. People and boxes stand in its wash.',
      tandem: 'Two large rotors turning opposite ways, so no tail rotor is needed.',
      blast: 'The plane is chocked. Run the engine up and watch what stands behind it.',
      chutes: 'Two parachutes come down behind the plane: red through its blast, yellow beside it.',
      lowpass: 'A plane skims the ground towards someone standing in the way.',
      crash: 'The pilot dives into the ground with the engine running.',
    }[id];
    if (!h) return id === 'chutes' ? 'The red parachute is swept away. The yellow one comes straight down.' : id === 'blast' ? 'The propeller blast drives the person back and rolls the box away.'
      : shattered ? 'The propeller has shattered. Its blades fly off and the thrust is gone.' : id === 'crash' ? 'Diving.' : 'Skimming the ground.';
    if (shattered) return shattered === h.h.rotors.length ? 'Both rotors have shattered. Nothing is left to drag the wreck.' : 'A rotor has shattered. Its blades fly off.';
    if (h.lossStep < 0) return height < HOVER_HEIGHT - 1 ? 'Lifting off. The wash runs out along the ground.' : 'Hovering. Try a failure below.';
    if (id === 'single') return h.broken.size > 0 ? 'Tail gone: nothing cancels the main rotor torque.' : 'Tail rotor stopped: the main rotor torque spins the cabin.';
    return h.broken.size > 0 ? 'Rear pylon gone: the front rotor lifts the nose and it pitches over.' : 'Rear rotor stopped: it coasts down and the tail sinks.';
  }

  /** Follows the craft with a slow camera, so a spin or a fall stays readable. */
  function aim(centre: T.Vector3) {
    const first = sim.tick === 0;
    if (id === 'chutes') {
      camTarget.set(-10, 6.2, 2);
      camera.position.set(-4, 7, 33);
    } else if (id === 'blast') {
      camTarget.set(-5.5, 1.4, 0);
      camera.position.set(-6, 3.6, 16);
    } else {
      const fly = plane() !== null;
      camTarget.lerp(new V(centre.x, Math.max(1.5, centre.y), centre.z), first ? 1 : fly ? 0.25 : 0.06);
      if (fly) camera.position.set(camTarget.x + 3, Math.max(3.2, camTarget.y + 2.5), camTarget.z + 17);
      else camera.position.set(camTarget.x + 12, camTarget.y + 6, camTarget.z + 17);
    }
    if (camHold > 0) camera.position.y += 0.06 * Math.sin(camHold-- * 2.1);
    camera.lookAt(camTarget);
  }

  /** Dust off the ground where the wash blows, and a burst at every strike. */
  function effects() {
    const { rig } = sim;
    for (const r of rig.rotors) {
      if (!r.spin.intact || r.spin.thrust < 500) continue;
      const f = rig.frameOf(r), R = r.spin.d.radius, level = Math.abs(f.axis[1]) < 0.5;
      for (let k = 0; k < 3; k++) {
        const turn = 2 * Math.PI * rnd(), out = level ? 0 : R * (0.6 + 2.5 * rnd());
        const p: V3 = level ? [f.hub[0] - f.axis[0] * R * (2 + 6 * rnd()), 0.15 + 0.5 * rnd(), f.hub[2] + (rnd() - 0.5) * 1.6 * R] : [f.hub[0] + out * Math.cos(turn), 0.1 + 0.3 * rnd(), f.hub[2] + out * Math.sin(turn)];
        const u = sim.world.windAt(...p);
        if (Math.hypot(...u) > 5) grain(p, [u[0] * 0.5, 0.4 + rnd(), u[2] * 0.5], 0.9 + 0.6 * rnd(), 0.03 + 0.05 * rnd());
      }
    }
    for (const g of grains) {
      if (g.life <= 0) continue;
      g.life -= 1 / 60;
      if (g.spark) g.v.y -= 9.81 / 60;
      else g.v.multiplyScalar(0.975);
      g.p.addScaledVector(g.v, 1 / 60);
      if (g.p.y < 0.05) {
        g.p.y = 0.05;
        g.v.y = Math.abs(g.v.y) * 0.3;
      }
    }
    for (; seenStrikes < rig.strikes.length; seenStrikes++) {
      const k = rig.strikes[seenStrikes]!;
      if (!k.shattered) continue;
      slowUntil = sim.tick + SLOW_STEPS;
      camHold = 40;
      const big = k.hubBlow > 200 ? 1 : 0.4;
      for (let i = 0; i < 150 * big; i++) {
        const turn = 2 * Math.PI * rnd(), v = 3 + 14 * rnd();
        grain([k.point[0], Math.max(0.1, k.point[1]), k.point[2]], [v * Math.cos(turn), 8 * rnd(), v * Math.sin(turn)], 0.8 + 1.4 * rnd(), 0.15 + 0.35 * rnd());
        if (i % 2) grain([k.point[0], Math.max(0.1, k.point[1]), k.point[2]], [1.6 * v * Math.cos(turn), 10 * rnd(), 1.6 * v * Math.sin(turn)], 0.5 + 0.7 * rnd(), 0.05, true);
      }
    }
  }

  function stepOnce() {
    const p = plane();
    if (p && (id === 'blast' || id === 'chutes')) p.throttle = Math.min(1, sim.tick / 90);
    if (p && id === 'crash' && sim.tick === CRASH_DIVE.step) p.slope = CRASH_DIVE.slope;
    sim.step();
    effects();
  }

  function reset() {
    sim?.free();
    crowd = [];
    chutes = [];
    sim = id === 'single' || id === 'tandem' ? new HeliSim(core, id, undefined, crowdRound(PAD_CROWD, crowd, true))
      : id === 'blast' ? new PropPlaneSim(core, { mode: 'held', scene: crowdRound(PROP_BLAST_SPOTS, crowd) })
      : id === 'chutes' ? new PropPlaneSim(core, { mode: 'held', scene: parachutes(CHUTE_SPOTS, chutes) })
      : id === 'lowpass' ? new PropPlaneSim(core, { mode: 'fly', x: -110, height: 0.25, scene: crowdRound([{ kind: 'human', x: 0, z: 0.7 }, { kind: 'human', x: 6, z: 8 }, { kind: 'crate', x: -3, z: -2.5 }], crowd, true) })
      : new PropPlaneSim(core, { mode: 'fly', x: CRASH_DIVE.x, height: CRASH_DIVE.height, scene: crowdRound(CRASH_CROWD, crowd, true) });
    running = false;
    debt = seenStrikes = camHold = nextGrain = 0;
    slowUntil = -1;
    seed = 1;
    for (const g of grains) g.life = 0;
    play.textContent = heli() ? 'Take off' : id === 'blast' || id === 'chutes' ? 'Run engine' : 'Fly';
    for (const k of SCENES) el(k).setAttribute('aria-pressed', String(k === id));
    cutButton.hidden = driveButton.hidden = !heli();
    cutButton.textContent = id === 'single' ? 'Cut tail boom' : 'Cut rear pylon';
    driveButton.textContent = id === 'single' ? 'Stop tail rotor' : 'Stop rear rotor';
    cutButton.disabled = driveButton.disabled = true;
    pad.visible = heli() !== null;
    build();
    draw();
  }

  for (const k of SCENES) el(k).onclick = () => { id = k; reset(); };
  el('reset').onclick = reset;
  cutButton.onclick = () => { heli()?.cut(); cutButton.disabled = driveButton.disabled = true; };
  driveButton.onclick = () => { heli()?.stopDrive(); cutButton.disabled = driveButton.disabled = true; };
  play.onclick = () => {
    if (sim.tick >= SECONDS[id] * 60) reset();
    running = !running;
    play.textContent = running ? 'Pause' : 'Resume';
    const h = heli();
    if (running && h && h.lossStep < 0) cutButton.disabled = driveButton.disabled = false;
  };
  function frame(now: number) {
    if (running) {
      const slow = checked('slowmo') && sim.tick < slowUntil ? SLOW : 1;
      debt += Math.min((now - last) * 0.06, 6) * (checked('slow') ? 0.5 : 1) * slow;
      while (debt >= 1 && sim.tick < SECONDS[id] * 60) {
        stepOnce();
        debt--;
        // Slow motion starts on the strike's own step, not a frame of steps later.
        if (checked('slowmo') && slow === 1 && sim.tick < slowUntil) debt = 0;
      }
      if (sim.tick >= SECONDS[id] * 60) {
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
