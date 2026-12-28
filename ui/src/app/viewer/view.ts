/**
 * Purpose: draws a scene with Three.js: ground, sheet metal and one cylinder per beam.
 * Value: it only reads pictures, so no example needs drawing code of its own.
 */
import { BEAM_YIELDED, lerpPositions, newPlacement, placeBeam } from '@daxur-studios/ribcage';
import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { holds } from '../sim/damage';
import type { Ground } from '../sim/ground';
import type { Scene, Vec3 } from '../sim/scene';
import type { Picture } from '../sim/session';
import { wholeTriangles } from '../sim/skin';
import { BENT, strainColour } from './colours';
import { WORLD, type Mode, type World } from './world';

export type Look = 'solid' | 'strain';

const SHADOW_REACH = 26;
const SUN = new T.Vector3(18, 34, 14);
/** How far the visitor sees, metres, unless the scene says otherwise. */
const SIGHT = 230;
/** Seconds a chasing camera takes to swing round behind a craft that turned. */
const SWING = 1.2;
const UP = new T.Vector3(0, 1, 0);
/** Vertical field of view in degrees, for a view at least this many times as wide as it is high. */
const FIELD = 38;
const WIDE = 1.45;

export class View {
  readonly #renderer: T.WebGLRenderer;
  readonly #scene = new T.Scene();
  readonly #camera = new T.PerspectiveCamera(FIELD, 1, 0.1, 600);
  readonly #controls: OrbitControls;
  readonly #sun = new T.DirectionalLight(0xfff3e0);
  readonly #light = new T.HemisphereLight();
  readonly #haze = new T.Fog(0);
  #world = WORLD.dark;
  #model: Model | null = null;
  #framing = '';
  /** Where the camera's subject was in the last picture drawn, and the heading the camera has taken from it. Null until the first picture. */
  #at: T.Vector3 | null = null;
  #heading = 0;
  #drawn = 0;
  readonly marker: T.Mesh;

  constructor(canvas: HTMLCanvasElement) {
    this.#renderer = new T.WebGLRenderer({ canvas, antialias: true });
    this.#renderer.shadowMap.enabled = true;
    this.#renderer.shadowMap.type = T.PCFShadowMap;
    this.#renderer.toneMapping = T.ACESFilmicToneMapping;
    this.#renderer.toneMappingExposure = 1.05;
    this.#scene.background = this.#haze.color;
    this.#scene.fog = this.#haze;

    this.#sun.position.copy(SUN);
    this.#sun.castShadow = true;
    this.#sun.shadow.mapSize.set(2048, 2048);
    this.#sun.shadow.normalBias = 0.08;
    this.#sun.shadow.bias = -0.0006;
    Object.assign(this.#sun.shadow.camera, { left: -SHADOW_REACH, right: SHADOW_REACH, top: SHADOW_REACH, bottom: -SHADOW_REACH, near: 1, far: 110 });
    this.#scene.add(this.#sun, this.#sun.target, this.#light);
    this.setMode('dark');

    this.marker = new T.Mesh(new T.SphereGeometry(0.35, 24, 16), new T.MeshStandardMaterial({ color: 0xe5383b, roughness: 0.5 }));
    this.marker.castShadow = true;
    this.marker.visible = false;
    this.#scene.add(this.marker);

    this.#controls = new OrbitControls(this.#camera, canvas);
    this.#controls.enableDamping = true;
    this.#controls.maxPolarAngle = Math.PI * 0.495;
    this.#controls.minDistance = 3;
    this.#controls.maxDistance = 110;
  }

  setMode(mode: Mode): void {
    const world = (this.#world = WORLD[mode]);
    this.#haze.color.set(world.sky);
    this.#sun.intensity = world.sun;
    this.#sun.shadow.intensity = world.shadow;
    this.#light.color.set(world.above);
    this.#light.groundColor.set(world.below);
    this.#light.intensity = world.ambient;
    this.#model?.paint(world);
  }

  /** Swaps in another scene. The camera moves only when the scene is framed differently, so a rebuild keeps the visitor's view. */
  show(scene: Scene): void {
    this.#model?.dispose();
    this.#model = new Model(scene);
    this.#model.paint(this.#world);
    this.#scene.add(this.#model.group);
    const sight = scene.sight ?? SIGHT;
    [this.#haze.near, this.#haze.far] = [sight * 0.22, sight];
    // A far view needs its near edge further out too, or distant surfaces flicker.
    [this.#camera.near, this.#camera.far] = [sight / 2000, sight * 2.6];
    this.#camera.updateProjectionMatrix();
    const { eye, target, follow, chase } = scene.camera;
    const framing = JSON.stringify(follow || chase ? eye.map((v, k) => v - target[k]!) : [eye, target]);
    if (framing !== this.#framing) {
      this.#framing = framing;
      this.#camera.position.set(...scene.camera.eye);
      this.#controls.target.set(...scene.camera.target);
      this.#at = null;
    }
  }

  setMarker(at: Vec3 | null): void {
    this.marker.visible = at !== null;
    if (at) this.marker.position.set(...at);
  }

  resize(width: number, height: number): void {
    if (width === 0 || height === 0) return;
    this.#renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.#renderer.setSize(width, height, false);
    this.#camera.aspect = width / height;
    // Keep the same width of scene in view when panels or a phone make the view narrow.
    const half = Math.tan(T.MathUtils.degToRad(FIELD / 2)) * Math.max(1, WIDE / this.#camera.aspect);
    this.#camera.fov = Math.min(78, T.MathUtils.radToDeg(Math.atan(half)) * 2);
    this.#camera.updateProjectionMatrix();
    // Resizing clears the canvas, so draw at once: a sliding panel would flash otherwise.
    this.#renderer.render(this.#scene, this.#camera);
  }

  draw(picture: Picture | null, blend: number, look: Look): void {
    if (picture && this.#model) {
      this.#model.update(picture, blend, look);
      this.#travel(this.#model);
    }
    this.#controls.update();
    this.#renderer.render(this.#scene, this.#camera);
  }

  /** Moves the camera and the sun's shadow with the scene's subject, and leaves the visitor's own angle and distance alone. */
  #travel(model: Model): void {
    const now = performance.now();
    const seconds = Math.min(0.1, (now - this.#drawn) / 1000);
    this.#drawn = now;
    const subject = model.subject();
    if (!subject) return this.#lightOn(new T.Vector3());
    const { at, heading } = subject;
    if (!this.#at) this.#heading = heading;
    const moved = at.clone().sub(this.#at ?? at);
    this.#at = at;
    this.#controls.target.add(moved);
    this.#camera.position.add(moved);
    const turn = T.MathUtils.euclideanModulo(heading - this.#heading + Math.PI, 2 * Math.PI) - Math.PI;
    const swing = turn * Math.min(1, seconds / SWING);
    this.#heading += swing;
    this.#camera.position.sub(this.#controls.target).applyAxisAngle(UP, swing).add(this.#controls.target);
    this.#lightOn(at);
  }

  #lightOn({ x, z }: T.Vector3): void {
    this.#sun.target.position.set(x, 0, z);
    this.#sun.position.copy(SUN).add(this.#sun.target.position);
  }

  dispose(): void {
    this.#model?.dispose();
    this.#controls.dispose();
    this.marker.geometry.dispose();
    (this.marker.material as T.Material).dispose();
    this.#sun.dispose();
    this.#renderer.dispose();
  }
}

/** Everything drawn for one scene, thrown away with it. */
class Model {
  readonly group = new T.Group();
  readonly #scene: Scene;
  readonly #ground: T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>;
  readonly #skin: T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>;
  readonly #runway: T.Mesh<T.BufferGeometry, T.MeshStandardMaterial> | null = null;
  #beams: T.InstancedMesh<T.CylinderGeometry, T.MeshStandardMaterial> | null = null;
  #points = new Float32Array();
  readonly #matrix = new T.Matrix4();
  readonly #place = newPlacement();
  readonly #turn = new T.Quaternion();
  readonly #at = new T.Vector3();
  readonly #size = new T.Vector3();
  readonly #colour = new T.Color();
  readonly #steel = new T.Color();

  constructor(scene: Scene) {
    this.#scene = scene;
    this.#ground = new T.Mesh(groundGeometry(scene.ground), new T.MeshStandardMaterial({ roughness: 1 }));
    this.#ground.receiveShadow = true;
    const metal = new T.MeshStandardMaterial({ metalness: 0.25, roughness: 0.45, side: T.DoubleSide, flatShading: true });
    this.#skin = new T.Mesh(new T.BufferGeometry(), metal);
    this.#skin.geometry.setIndex(new T.BufferAttribute(scene.skin.triangles.slice(), 1));
    this.#skin.castShadow = this.#skin.receiveShadow = true;
    this.#skin.frustumCulled = false;
    this.group.add(this.#ground, this.#skin);
    if (scene.runway) {
      const { x0, x1, z0, z1 } = scene.runway;
      // Drawn just over the ground, and favoured where the two are too close to tell apart.
      this.#runway = new T.Mesh(new T.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, 0.01, (z0 + z1) / 2), new T.MeshStandardMaterial({ roughness: 1, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 }));
      this.#runway.receiveShadow = true;
      this.group.add(this.#runway);
    }
  }

  paint(world: World): void {
    this.#ground.material.map?.dispose();
    this.#ground.material.map = gridTexture(world);
    this.#ground.material.needsUpdate = true;
    if (this.#runway) {
      const { z0, z1 } = this.#scene.runway!;
      this.#runway.material.map?.dispose();
      this.#runway.material.map = runwayTexture(world, (z1 - z0) / DASH_METRES);
      this.#runway.material.needsUpdate = true;
    }
    this.#skin.material.color.set(world.wall);
    this.#steel.set(world.beam);
  }

  update({ from, to }: Picture, blend: number, look: Look): void {
    const { positions, beams } = to;
    if (this.#points.length !== positions.length) {
      this.#points = new Float32Array(positions.length);
      this.#skin.geometry.setAttribute('position', new T.BufferAttribute(this.#points, 3));
    }
    lerpPositions(from, positions, blend, this.#points);
    this.#skin.geometry.attributes['position']!.needsUpdate = true;
    const index = this.#skin.geometry.index!;
    this.#skin.geometry.setDrawRange(0, wholeTriangles(this.#scene.skin, beams.flags, index.array as Uint32Array));
    index.needsUpdate = true;
    // Seeing the strain means seeing through the sheet metal.
    const metal = this.#skin.material;
    if (metal.transparent !== (look === 'strain')) {
      metal.transparent = look === 'strain';
      metal.opacity = look === 'strain' ? 0.16 : 1;
      metal.depthWrite = look === 'solid';
      metal.needsUpdate = true;
      this.#skin.castShadow = look === 'solid';
    }
    this.#drawBeams(beams, look);
  }

  /** What the camera keeps in view and which way that points, or null when the camera stays put. */
  subject(): { at: T.Vector3; heading: number } | null {
    const { follow, chase } = this.#scene.camera;
    const p = this.#points;
    if (chase) {
      const nose = new T.Vector3().fromArray(p, chase.nose * 3);
      const tail = new T.Vector3().fromArray(p, chase.tail * 3);
      return { at: nose.clone().add(tail).multiplyScalar(0.5), heading: chase.steady ? 0 : Math.atan2(nose.x - tail.x, nose.z - tail.z) };
    }
    if (!follow) return null;
    let sum = 0;
    for (let i = 1; i < p.length; i += 3) sum += p[i]!;
    return { at: new T.Vector3(0, (sum * 3) / p.length, 0), heading: 0 };
  }

  #drawBeams({ ends, flags, ratio }: Picture['to']['beams'], look: Look): void {
    const count = flags.length;
    if (this.#beams?.count !== count) {
      this.#dropBeams();
      this.#beams = new T.InstancedMesh(new T.CylinderGeometry(1, 1, 1, 7), new T.MeshStandardMaterial({ roughness: 0.55, metalness: 0.1 }), count);
      this.#beams.castShadow = true;
      this.#beams.frustumCulled = false;
      this.group.add(this.#beams);
    }
    const mesh = this.#beams!;
    const r = this.#scene.beamRadius;
    const p = this.#place;
    for (let i = 0; i < count; i++) {
      if (holds(flags[i]!)) {
        placeBeam(this.#points, ends[i * 2]!, ends[i * 2 + 1]!, p);
        this.#matrix.compose(this.#at.set(p.x, p.y, p.z), this.#turn.set(p.qx, p.qy, p.qz, p.qw), this.#size.set(r, p.length, r));
      } else this.#matrix.makeScale(0, 0, 0);
      mesh.setMatrixAt(i, this.#matrix);
      if (look === 'solid') mesh.setColorAt(i, this.#steel);
      else {
        const [red, green, blue] = flags[i]! & BEAM_YIELDED ? BENT : strainColour(ratio[i]!);
        mesh.setColorAt(i, this.#colour.setRGB(red / 255, green / 255, blue / 255, T.SRGBColorSpace));
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor!.needsUpdate = true;
  }

  #dropBeams(): void {
    if (!this.#beams) return;
    this.group.remove(this.#beams);
    this.#beams.geometry.dispose();
    this.#beams.material.dispose();
    this.#beams.dispose();
    this.#beams = null;
  }

  dispose(): void {
    this.#dropBeams();
    this.group.removeFromParent();
    for (const mesh of [this.#ground, this.#skin, this.#runway]) {
      if (!mesh) continue;
      mesh.material.map?.dispose();
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
}

/** How far the ground runs on past its grid, metres: beyond the haze, so the world has no visible end. */
const HORIZON = 400;

/** The grid plus one ring far outside it. The edge heights run on flat, which is also what the core stands things on. */
function groundGeometry(g: Ground): T.BufferGeometry {
  const [w, d] = [g.nx + 2, g.nz + 2];
  const at = new Float32Array(w * d * 3);
  const uv = new Float32Array(w * d * 2);
  const index: number[] = [];
  const along = (k: number, start: number, n: number): [inside: number, metres: number] => {
    const inside = Math.min(n - 1, Math.max(0, k - 1));
    return [inside, start + inside * g.cell + (k === 0 ? -HORIZON : k === n + 1 ? HORIZON : 0)];
  };
  for (let j = 0; j < d; j++) {
    const [v, z] = along(j, g.z0, g.nz);
    for (let i = 0; i < w; i++) {
      const [u, x] = along(i, g.x0, g.nx);
      const k = i + j * w;
      at.set([x, g.heights[u + v * g.nx]!, z], k * 3);
      uv.set([x / GRID_METRES, z / GRID_METRES], k * 2);
      // Split along the same diagonal as the core.
      if (i + 1 < w && j + 1 < d) index.push(k, k + w + 1, k + 1, k, k + w, k + w + 1);
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.BufferAttribute(at, 3));
  geometry.setAttribute('uv', new T.BufferAttribute(uv, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

/** One tile is five metres, with a faint line each metre, so sizes can be read off the ground. */
const GRID_METRES = 5;

function gridTexture({ ground, line, faint }: World): T.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const c = canvas.getContext('2d')!;
  c.fillStyle = ground;
  c.fillRect(0, 0, size, size);
  for (let k = 0; k <= GRID_METRES; k++) {
    const edge = k % GRID_METRES === 0;
    c.fillStyle = edge ? line : faint;
    const at = (k * size) / GRID_METRES;
    const w = edge ? 6 : 3;
    c.fillRect(at - w / 2, 0, w, size);
    c.fillRect(0, at - w / 2, size, w);
  }
  const texture = new T.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** One dash of the centre line and the gap after it. */
const DASH_METRES = 40;

function runwayTexture({ tarmac, paint }: World, repeats: number): T.CanvasTexture {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [256, 256];
  const c = canvas.getContext('2d')!;
  c.fillStyle = tarmac;
  c.fillRect(0, 0, 256, 256);
  c.fillStyle = paint;
  for (const x of [8, 244]) c.fillRect(x, 0, 4, 256);
  c.fillRect(125, 32, 6, 128);
  const texture = new T.CanvasTexture(canvas);
  texture.wrapT = T.RepeatWrapping;
  texture.repeat.set(1, repeats);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}
