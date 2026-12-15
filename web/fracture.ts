import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Core } from '../src/core.ts';
import { FractureCity, defaultRock, ROCK_RADIUS, type Action, type Aim, type Fragment, Ruin } from '../src/fracture.ts';
import { villaPiece, weather, brokenTiles } from './villa.ts';
import { brokenMasonry, fissures, fortPiece } from './fort.ts';
import { corner, gatePose, openFort } from '../src/fort.ts';
import { CollapseMeter, FracturePlayback } from '../src/fracture-playback.ts';
import { solidSize } from '../src/split-solid.ts';
import { town, structure, type Kind, type Member } from '../src/structures.ts';
import { writeNav } from './nav.ts';

writeNav();
const $ = (id: string) => document.getElementById(id)!;
const button = (id: string) => $(id) as HTMLButtonElement;
const titles = {fort:'City walls', villa: 'Hillside villa', hall: 'Market hall', timber: 'Timber wall', stone: 'Stone wall', map: 'Town map'};
const canvas = document.querySelector('canvas')!;
const stage = $('stage');
const hint = $('plain');
function label(el: HTMLElement, value: string) {
  if (el.textContent !== value) el.textContent = value;
}

function roof() {
  const g = new T.BoxGeometry(1, 1, 1, 1, 1, 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + (1 - Math.abs(p.getZ(i)) * 2) * 3);
  const flat = g.toNonIndexed();
  flat.computeVertexNormals();
  return flat;
}

function tint(p: Member, i: number, id: number) {
  const colors = p.role === 'roof' ? [0xb54f32,0xc96236,0xb75a36,0xd67145] :
    p.material === 'wood' ? [0x8b4e2c,0x965329,0x874524,0xa36034] :
      [0xb8a685,0xc1ae95,0xd1bd99,0xad9b82];
  return new T.Color(colors[(i * 3 + id) % 4]);
}

async function start() {
  const renderer = new T.WebGPURenderer({canvas, antialias: true, forceWebGL: true});
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  await renderer.init();
  const res = await fetch('./beam_core.wasm');
  if (!res.ok) throw Error('Missing physics build');
  const core = await Core.load(new Uint8Array(await res.arrayBuffer()));
  const townSites = town();
  const fort = structure('fort'), opened = openFort(fort);
  const gateParts = fort.parts.flatMap((p,i)=>p.role==='gate' ? [i] : []);
  let swing: {start:number; opening:boolean} | undefined;
  let aperture = 0;
  const fortId = townSites.length;
  const sites = [...townSites,{x:0,z:0,turn:false,model:fort}];
  const original = new FractureCity(core, sites);
  const trial = new FractureCity(core, sites);
  let city = original;
  let playback = new FracturePlayback();
  const quantity = $('quantity') as HTMLSelectElement;
  const query = new URLSearchParams(location.search);
  const limit = 32;
  for (let i = 1; i <= limit; i++) quantity.add(new Option(i + ' at once',String(i)));
  quantity.value = String(Math.max(0,Math.min(limit,Math.trunc(Number(query.get('count')) || 0))));
  let group: number[] = [];
  const rate = $('rate');
  let meter = new CollapseMeter();
  const scene = new T.Scene();
  scene.background = new T.Color(0xc5e1e4);
  const camera = new T.PerspectiveCamera(39, 1, .12, 1600);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 3;
  controls.maxDistance = 32;
  controls.maxPolarAngle = Math.PI * .485;
  controls.enablePan = false;
  scene.add(new T.HemisphereLight(0xe6f6ff, 0xd8c3af, 1.45));
  const sun = new T.DirectionalLight(0xffe2b7, 2.45);
  sun.position.set(-8, 13, 7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1536,1536);
  Object.assign(sun.shadow.camera, { left:-10, right:10, top:10, bottom:-10, near:.1, far:36 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = .018;
  scene.add(sun);

  const box = new T.BoxGeometry(), pitched = roof();
  const material = new T.MeshStandardMaterial({roughness: .94, flatShading: true});
  const ground = new T.Mesh(new T.PlaneGeometry(2000, 2000), new T.MeshStandardMaterial({color: 0x758248,map:weather(true)}));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -.03;
  ground.receiveShadow = true;
  scene.add(ground);
  const background = new T.InstancedMesh(box, material, sites.length * 4);
  // The overhead view needs one roof per building, including every villa.
  const roofs = new T.InstancedMesh(pitched, material, sites.length);
  const trees = new T.InstancedMesh(new T.IcosahedronGeometry(1,0), material, 384);
  const batches = [background, roofs, trees];
  for (const batch of batches) {
    batch.frustumCulled = false;
    batch.receiveShadow = batch.castShadow = true;
    scene.add(batch);
  }
  const dummy = new T.Object3D();
  function prop(x: number, y: number, z: number, w: number, h: number, d: number,
    color: number | T.Color, batch: T.InstancedMesh = background, turn = false) {
    dummy.position.set(x, y, z);
    dummy.rotation.y = turn ? Math.PI / 2 : 0;
    dummy.scale.set(w, h, d);
    dummy.updateMatrix();
    batch.setMatrixAt(batch.count, dummy.matrix);
    batch.setColorAt(batch.count++, new T.Color(color));
  }

  const focus = new T.Group();
  scene.add(focus);
  const villa = sites.find(s => s.model.kind === 'villa')!.model;
  const fortMeshes = fort.parts.map(fortPiece);
  const grain = weather();
  const detail = new T.MeshStandardMaterial({map:grain,roughness:.94,flatShading:true,vertexColors:true});
  const villaBatches = villa.parts.map(p => {
    const b = new T.InstancedMesh(villaPiece(p),detail,limit);
    b.frustumCulled = false;
    b.receiveShadow = b.castShadow = true;
    b.count = 0;
    focus.add(b);
    return b;
  });
  // Render all the cut surfaces in one batch. Each corner follows its rigid
  // collision node, undoing the inset used to leave room for contact spheres.
  const tiles = brokenTiles(villa.parts);
  const stones = brokenMasonry(grain);
  function fragmentGeometry(capacity: number) {
    const g = new T.BufferGeometry<{color:T.BufferAttribute; position:T.BufferAttribute; uv:T.BufferAttribute}>();
    g.setAttribute('uv',new T.BufferAttribute(new Float32Array(capacity*2),2));
    g.setAttribute('color',new T.BufferAttribute(new Float32Array(capacity*3),3));
    g.setAttribute('position',new T.BufferAttribute(new Float32Array(capacity*3),3).setUsage(T.DynamicDrawUsage));
    // A zero-area triangle runs the same shader at startup as the first split.
    g.setDrawRange(0,3);
    return g;
  }
  function fragmentView() {
    const shards = new T.Mesh(fragmentGeometry(2048),
      new T.MeshStandardMaterial({map:tiles.map, roughness:.95, flatShading:true, vertexColors:true}));
    shards.castShadow = shards.receiveShadow = true;
    shards.frustumCulled = false;
    focus.add(shards);
    let displayed: Fragment | undefined;
    let cracks: T.Mesh | undefined, standing = -1;
    const triangles: number[] = [];
    const owners: Fragment[] = [];
    const center = new T.Vector3(), corner = new T.Vector3();
    function showFragments(id: number, ruin: Ruin, pos: Float64Array) {
      const {fragments}=ruin;
      shards.visible = fragments.length > 0;
      if (!shards.visible) return;
      if (id===fortId) {
        const count = fragments.reduce((n,f)=>n+Number(f.anchored),0);
        if (displayed !== fragments.at(-1) || count!==standing) {
          standing = count;
          const geometry = fissures(sites[id].model.parts,fragments);
          if (!cracks) {
            cracks = new T.Mesh(geometry,new T.MeshBasicMaterial({color:0x413629,side:T.DoubleSide}));
            shards.add(cracks);
          } else {
            cracks.geometry.dispose();
            cracks.geometry = geometry;
          }
        }
      }
      if (cracks) cracks.visible = id===fortId && cracks.geometry.attributes.position.count>0;
      if (displayed !== fragments.at(-1)) {
        displayed = fragments.at(-1);
        triangles.length = 0;
        owners.length = 0;
        shards.material.map = id===fortId ? stones.map : tiles.map;
        const colors: number[] = [], uv: number[] = [];
        for (const f of fragments) {
          const p = sites[id].model.parts[f.parent];
          const outside = (p.pitch ? new T.Color(0x583724) : tint(p,f.parent,id)).multiplyScalar(f.charred ? .16 : 1);
          const inside = new T.Color(p.material === 'wood' ? (f.charred ? 0x78412c : p.pitch ? 0xc39264 : 0xffbf71) :
            id===fortId && p.role==='wall' ? 0xb7a48d : p.solid ? 0xd4bda3 : 0xffe3b7);
          for (const {loop,interior} of f.shape.faces) {
            const tiled = p.pitch && !interior && loop.every(([x,y,z]) =>
              Math.abs(y-x*p.pitch![0]-z*p.pitch![1]-p.size[1]/2)<1e-6);
            const depth = p.size[0]>p.size[2] ? 2 : 0;
            const masonry = id===fortId && p.role==='wall' && !interior &&
              loop.every(v=>Math.abs(v[depth]-loop[0][depth])<1e-6);
            const color = tiled || masonry ? new T.Color(0xffffff).multiplyScalar(f.charred ? .33 : 1) :
              interior ? inside : outside;
            for (let j = 2; j < loop.length; j++) {
              owners.push(f);
              for (const v of [loop[0],loop[j-1],loop[j]]) {
                triangles.push(f.first+f.shape.vertices.indexOf(v));
                colors.push(color.r,color.g,color.b);
                if (tiled) tiles.uv(p,v[0],v[2],uv);
                else if (id===fortId) stones.uv(p,v,uv,masonry);
                else uv.push(0,0);
              }
            }
          }
        }
        if (triangles.length > shards.geometry.attributes.position.count) {
          shards.geometry.dispose();
          shards.geometry = fragmentGeometry(triangles.length);
        }
        const tex = shards.geometry.attributes.uv;
        tex.array.set(uv);
        tex.addUpdateRange(0,uv.length);
        tex.needsUpdate = true;
        const color = shards.geometry.attributes.color;
        color.array.set(colors);
        color.addUpdateRange(0,colors.length);
        color.needsUpdate = true;
        shards.geometry.setDrawRange(0,triangles.length);
      }
      const attr = shards.geometry.attributes.position;
      let j = 0;
      for (const f of fragments) {
        const end = f.first + f.shape.vertices.length;
        center.setScalar(0);
        for (let n = f.first; n < end; n++) center.add(corner.fromArray(pos,n*3));
        center.divideScalar(end-f.first);
        // Show fragments once they cross the hidden wall into the room.
        const p = ruin.model.parts[f.parent];
        const hidden = cutaway(p) && (f.anchored ||
          f.shape.vertices.every((_,i)=>pos[(f.first+i)*3+2]>=p.center[2]-p.size[2]/2));
        const ratio = hidden ? 0 : id===fortId && f.anchored ? .992 : 1;
        while (j < triangles.length && triangles[j] < end) {
          corner.fromArray(pos,triangles[j]*3).sub(center).multiplyScalar(ratio/f.scale).add(center);
          attr.setXYZ(j++,corner.x,corner.y,corner.z);
        }
      }
      // Flat shading derives the face normals in the fragment shader.
      attr.addUpdateRange(0,triangles.length*3);
      attr.needsUpdate = true;
      shards.geometry.boundingSphere = null;
    }
    return {shards, showFragments, owners};
  }
  const {shards, showFragments, owners} = fragmentView();
  const pieces = Array.from({length: Math.max(...sites.map(s => s.model.parts.length))}, () => {
    const mesh = new T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>(box, material.clone());
    mesh.userData.plain = mesh.material;
    mesh.userData.detail = detail.clone();
    mesh.castShadow = mesh.receiveShadow = true;
    focus.add(mesh);
    return mesh;
  });
  const rock = new T.Mesh(new T.IcosahedronGeometry(ROCK_RADIUS, 1),
    new T.MeshStandardMaterial({color:0x454148, flatShading:true}));
  const marker = new T.Mesh(new T.RingGeometry(.078,.103,32),new T.MeshBasicMaterial({color:0xffeaab,side:T.DoubleSide}));
  focus.add(marker);
  let aim: Aim | undefined;
  let showLastHit = false;
  const size = $('size') as HTMLSelectElement;
  function chosenRock() {
    const radius = Number(size.value);
    return {...defaultRock, radius, mass:defaultRock.mass*(radius/ROCK_RADIUS)**3};
  }
  const dots = new T.InstancedMesh(new T.IcosahedronGeometry(.048,1),
    new T.MeshBasicMaterial({color:0xffeaab}), 96);
  dots.frustumCulled = false;
  focus.add(dots);
  let preview: ReturnType<typeof Ruin.preview> | undefined;
  let previewAge: number | undefined;
  size.onchange = () => { preview = undefined; dirty = true; };
  rock.castShadow = true;
  focus.add(rock);
  const flame = new T.ConeGeometry(1, 1, 5);
  const smoke = new T.IcosahedronGeometry(1, 0);
  const effects = [0xff6520,0xffae24,0xffed85,0x554b48].map((color, i) =>
    new T.MeshBasicMaterial({color, transparent:true, opacity:i === 3 ? .37 : .92, depthWrite:false}));
  const sparks = Array.from({length: 112}, (_, i) => {
    const mesh = new T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>(i % 4 === 3 ? smoke : flame, effects[i % 4]);
    focus.add(mesh);
    return mesh;
  });
  const glow = new T.PointLight(0xff6721, 0, 6);
  focus.add(glow);
  const defaults = {fort:fortId, villa: 32 * 31 + 16, hall: 32 * 31 + 19, stone: 1024 + 66 + 32, timber: 1024 + 66 + 34};
  let id = defaults.villa;
  let map = false, dirty = true, paused = false;
  let stamp = '', selected = sites[id].model.target;
  const ray = new T.Raycaster();
  const plane = new T.Plane(new T.Vector3(0, 1, 0), 0);

  // A separate test layout uses real sites and the same detailed solids. Keep
  // the town paused, so any earlier fires cannot contaminate this measurement.
  const cuts = [{shards, showFragments, owners}];
  const rocks = new T.InstancedMesh(rock.geometry,rock.material,limit);
  const flames = effects.map((m,i) => new T.InstancedMesh(i === 3 ? smoke : flame,m,limit*28));
  rocks.castShadow = true;
  const instances = [...batches,rocks,...flames];
  for (const b of [rocks,...flames]) {
    b.frustumCulled = false;
    b.count = 0;
    focus.add(b);
  }
  function configureTrial() {
    for (const i of trial.damaged.keys()) trial.reset(i);
    group = [];
    const n = map || id===fortId ? 0 : Number(quantity.value);
    if (n) {
      group.push(id);
      for (let i = 0; group.length < n && i < sites.length; i++) {
        if (i !== id && sites[i].model === sites[id].model) group.push(i);
      }
      while (cuts.length < n) cuts.push(fragmentView());
    }
    for (const c of cuts) {
      c.shards.visible = false;
      c.shards.position.setScalar(0);
    }
    for (const b of [rocks,...flames,...villaBatches]) b.count = 0;
    if (city === trial || n) {
      paused = false;
      playback = new FracturePlayback();
      button('slow').setAttribute('aria-pressed','false');
    }
    city = n ? trial : original;
    $('load').hidden = map || id===fortId;
    $('fortTools').hidden = map || id!==fortId;
    $('rockTools').hidden = map || !!n || !sites[id].model.parts[0].solid;
    meter = new CollapseMeter();
    label(rate,n ? 'Ready' : '');
  }
  function layout() {
    const columns = Math.min(group.length, Math.ceil(Math.sqrt(group.length * camera.aspect)));
    return {columns, rows: Math.ceil(group.length / columns)};
  }

  let inside = false;
  const section = button('section');
  const outsideCamera = new T.Vector3();
  section.onclick = () => {
    inside = !inside;
    section.setAttribute('aria-pressed',String(inside));
    section.textContent = inside ? 'Show roof' : 'Look inside';
    if (inside) {
      section.dataset.hint = hint.textContent ?? '';
      hint.textContent = 'Drag to inspect the rooms and wall thickness. Show roof to return to the impact view.';
    } else hint.textContent = section.dataset.hint ?? '';
    if (inside) {
      outsideCamera.copy(camera.position);
      camera.position.set(-2,13,5).multiplyScalar(Math.max(1,1.13/camera.aspect));
    } else camera.position.copy(outsideCamera);
    controls.update();
    button('rock').disabled = inside;
    button('fire').disabled = inside || villa.parts[selected].material==='stone';
    dirty = true;
  };

  // Give the ramparts scale with a tiled road and the first rows of town.
  // These are backdrop instances, separate from the town stress layout.
  function fortBackdrop() {
    // The lowest course sits on a shallow stone bed, exposed through
    // missing sections. Keep its surface flush with the contact plane.
    const bed=[0x82796a,0x8e826e,0x736b5e,0x998d79,0x928574];
    for (const p of fort.parts) if (p.role==='wall' && !p.supports.length) {
      const turn=p.size[2]>p.size[0];
      const width=p.size[turn ? 2 : 0]/4, depth=p.size[turn ? 0 : 2]/5;
      for (let row=0;row<5;row++) for (let col=0;col<4;col++) {
        const a=(col-1.5)*width, b=(row-2)*depth;
        prop(p.center[0]+(turn ? b : a),-.052,p.center[2]+(turn ? a : b),
          width-.023,.1,depth-.02,bed[(row*row+col*3+row)%bed.length],background,turn);
      }
    }
    for (let j=-90;j<65;j++) for (let k=-2;k<=2;k++) {
      const tint = [0xb8ac8e,0xbfb499,0xb0a58b,0xb6a989][Math.abs(3*j+k)%4];
      prop(.81*k,-.047,.93*j+.44*(k%2),.8,.1,.918,tint);
    }
    for (const s of [-1,1]) {
      for (let j=0;j<4;j++) for (let k=0;k<2;k++) {
        const x=s*(8+k*9), z=-10-j*10-(k%2)*2;
        const tile=[0xb1623d,0xa75035,0xb87447][(k+j)%3];
        prop(x,1.55,z,6.48,3.1,3.8,0xded3b9);
        prop(x,3.1,z,6.83,.18,4.14,0x624333);
        prop(x,3.24,z,6.98,.28,4.24,tile,roofs);
        prop(x+2.05,1.17,z+3,2.25,2.34,2.2,0xd5c9af);
        prop(x+2.05,2.49,z+3,2.54,.19,2.63,tile,roofs,true);
        prop(x-1.8,4,z-.24,.78,1.8,.72,0xb5a58c);
        for (const a of [-2,0]) prop(x+a,1.27,z+1.9,a===0 ? 1 : .46,a===0 ? 2.54 : .94,.09,0x48362a);
        for (const a of [-3,3]) prop(x+a,1.55,z+1.88,.4,3.1,.36,0xb3a187);
      }
      for (let j=0;j<16;j++) {
        const x=s*(j<8 ? 3.65 : 19.9), z=-5-4.8*(j%8);
        const h=3.3+1.35*Math.sin(j*63.7);
        prop(x,.67,z,.28,1.4,.28,0x64462d);
        prop(x,h/2+.86,z,.79,h/2,.84,j%3 ? 0x314e38 : 0x436143,trees);
      }
    }
  }

  const fortViews = ['overview','curtain','bastion','gatehouse'] as const;
  let fortView: typeof fortViews[number] = fortViews.find(key=>key===query.get('view')) ?? 'overview';
  function cutaway(p:Member) {
    return inside && (p.role==='bastion' || p.role==='tower') && p.center[2]>0;
  }
  function inspectFort(value:boolean) {
    inside=value;
    button('cutaway').setAttribute('aria-pressed',String(value));
    label(button('cutaway'),value ? 'Show walls' : 'Look inside');
  }
  function frameFort() {
    const wide = fortView==='overview';
    const section = inside && fortView==='bastion';
    const x = wide || fortView==='gatehouse' ? 0 : fortView==='curtain' ? fort.parts[fort.target].center[0] : corner;
    controls.target.set(wide ? 2.4 : x,wide ? 3.3 : section ? 4.4 : fortView==='curtain' ? 3.2 : 5.3,wide ? -1.4 : 0);
    const distance = section ? Math.max(17,12/camera.aspect) : wide ? Math.max(39,86/camera.aspect+10) :
      fortView==='curtain' ? Math.max(15,17/camera.aspect) : Math.max(24,25/camera.aspect);
    controls.maxDistance=Math.max(135,distance*1.2);
    camera.position.set(section ? .58 : inside ? .15 : fortView==='bastion' ? .55 : fortView==='gatehouse' ? -.32 : .42,
      section ? .13 : wide ? .57 : .38,1).normalize().multiplyScalar(distance).add(controls.target);
    scene.fog = new T.Fog(0xabc3af,distance+13,distance+68);
    controls.update();
  }
  function selectFort(name:typeof fortView) {
    inspectFort(false);
    fortView=name;
    const model=sites[fortId].model;
    for (const key of fortViews) button(key).setAttribute('aria-pressed',String(key===name));
    selected = name==='bastion' ? model.parts.findIndex(p=>p.role==='bastion' && p.center[0]>0 && p.center[2]>2.5 && p.center[1]===3.35) :
      name==='gatehouse' ? gateParts[7] : model.target;
    aim=name==='gatehouse' && model===opened ? {point:[0,2,2.7],outward:[0,0,1]} : undefined;
    preview=undefined;
    showLastHit=false;
    button('fire').disabled=model.parts[selected].material==='stone';
  }
  for (const key of fortViews) button(key).onclick=()=>{
    selectFort(key);
    frameFort();
    dirty=true;
  };
  button('cutaway').onclick=()=>{
    if (fortView!=='bastion' && fortView!=='gatehouse') selectFort('bastion');
    inspectFort(!inside);
    frameFort();
    dirty=true;
  };
  button('gate').onclick=()=>{
    if (fortView!=='gatehouse' || inside) {
      selectFort('gatehouse');
      frameFort();
    }
    swing={start:performance.now(),opening:sites[fortId].model===fort};
    dirty=true;
  };

  function backdrop() {
    if (group.length) { dirty = true; return; }
    const home = sites[id];
    const hx = map ? 0 : home.x, hz = map ? 0 : home.z;
    for (const batch of batches) batch.count = 0;
    if (!map && id===fortId) fortBackdrop();
    else for (const [i, site] of townSites.entries()) {
      if (!map && (i === id || home.model === villa)) continue;
      const dx = site.x - hx, dz = site.z - hz;
      const x = !map && home.turn ? -dz : dx, z = !map && home.turn ? dx : dz;
      if (!map && (Math.hypot(x,z) > 34 || (z > 0 && Math.abs(x) < 10))) continue;
      const state = city.damaged.get(i);
      const damaged = state && (state.loose.size || state.consumed.size);
      const color = state?.burning.size ? 0xff9736 : damaged ? 0x564942 : 0;
      if (site.model.kind === 'villa' && !map && !damaged) {
        const tile = color || [0x975438,0xa65d3b,0xad693c][i%3];
        const stucco = [0xcbbea9,0xcabcaa,0xdbcbb8][i%3];
        const propLocal = (a:number,b:number,c:number,w:number,h:number,d:number,tint:number,
          batch:T.InstancedMesh=background,turn=false) => prop(x+(home.turn?-c:a),b,z+(home.turn?a:c),
            w,h,d,tint,batch,home.turn!==turn);
        propLocal(0,1.61,-.9,6.48,3.22,3.8,stucco);
        propLocal(0,3.12,-.9,6.55,.2,3.9,0x593a2c);
        propLocal(0,3.26,-.9,6.94,.26,4.26,tile,roofs);
        propLocal(0,1,1.03,1,2,.06,0x42362d);
        propLocal(2.16,1.22,2.08,2.16,2.44,2.16,stucco);
        propLocal(2.16,2.51,2.19,2.39,.15,2.62,tile,roofs,true);
        if (i%3) {
          propLocal(3.72,1,2.8,.16,2,.16,0x64472e);
          propLocal(3.72,2.1,2.8,.49,1.75,.49,0x315542,trees);
        }
      } else if (!map && !damaged) {
        const turn = home.turn !== site.turn;
        site.model.parts.forEach((p, j) => {
          const [a,b,c] = p.center;
          prop(x+(turn ? c : a), b, z+(turn ? -a : c), p.size[0]-.028, p.size[1]-.028, p.size[2]-.028,
            tint(p,j,i), p.role === 'roof' ? roofs : background, turn);
        });
        if (site.model.kind === 'hall' && i % 3 !== 0) {
          const s = 1 + (i % 5) * .15;
          prop(x+3.8, s, z-3, .23, s*2, .23, 0x664833);
          prop(x+3.8, 2.1*s, z-3, s, s*1.55, s, i % 2 ? 0x568040 : 0x3e7048, trees);
        }
      } else if (site.model.kind === 'hall' || site.model.kind === 'villa') {
        const h = damaged ? .9 : 4;
        prop(x, h/2, z, 4.9, h, 3.8, 0xc6aa83);
        prop(x, h+.32, z, 5.7, .64, 4.65, color || [0xa75032,0xb66038,0x984832][i % 3],roofs);
        if (map && color) prop(x, 6, z, 7.8, 1, 7.8, state?.burning.size ? 0xffb423 : 0x2b201b);
      } else {
        const turn = map ? site.turn : home.turn !== site.turn;
        const h = damaged ? 1 : 4;
        prop(x, h/2, z, turn ? 1 : 8, h, turn ? 8 : 1, color || (site.model.kind === 'stone' ? 0xd1c5a4 : 0x905531));
      }
    }
    if (!map && home.model !== villa && id!==fortId) {
      for (let a = -7; a <= 7; a++) for (let b = -4; b <= 4; b++) {
        const c = Math.abs(a * 67 + b * 31) % 4;
        prop(a * 1.03 + (b % 2) * .5, -.046, b * .84, 1.012, .09, .822, [0xc4aa7a,0xc2a576,0xbda379,0xc9ae82][c]);
      }
    }
    for (const batch of batches) {
      batch.instanceMatrix.needsUpdate = true;
      if (batch.instanceColor) batch.instanceColor.needsUpdate = true;
    }
    dirty = true;
  }

  function view() {
    const aspect = stage.clientWidth / stage.clientHeight;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6));
    renderer.setSize(stage.clientWidth, stage.clientHeight, false);
    controls.enabled = !map;
    focus.visible = !map;
    sun.castShadow = !map;
    const span = group.length ? Math.max(layout().columns,layout().rows)*8 : 0;
    const fortified = !map && id===fortId;
    ground.material.color.setHex(fortified ? 0x58734e : 0x758248);
    controls.enablePan = fortified;
    const scale = fortified ? 4 : Math.max(1,span/10);
    sun.position.set(sites[id].model===villa ? 4 : -8,13,7).multiplyScalar(scale);
    const edge = 10*scale;
    Object.assign(sun.shadow.camera,{left:-edge,right:edge,bottom:-edge,top:edge,far:36*scale});
    sun.shadow.camera.updateProjectionMatrix();
    controls.maxDistance = 32;
    if (fortified) {
      controls.maxDistance = 135;
      frameFort();
    } else if (group.length) {
      const {columns,rows} = layout();
      const distance = Math.max(8.5*columns/aspect, 7*rows+5)*1.85 + rows*2;
      controls.maxDistance = distance*2;
      controls.target.set(0,1.6,0);
      camera.position.set(.15,.77,1).normalize().multiplyScalar(distance).add(controls.target);
      controls.update();
      scene.fog = null;
    } else if (map) {
      camera.position.set(0, 405 / Math.min(aspect, 1), .01);
      camera.lookAt(0, 0, 0);
      scene.fog = null;
    } else {
      const wall = sites[id].model.kind === 'stone' || sites[id].model.kind === 'timber';
      controls.target.set(0, wall ? 1.88 : sites[id].model === villa ? 1.95 : 2.35, 0);
      if (sites[id].model === villa) camera.position.set(-8.6,7.2,10.2).multiplyScalar(Math.max(1,1.13/aspect));
      else if (wall) camera.position.set(2.6, 4.35, 8.4).multiplyScalar(Math.max(1, .8 / aspect));
      else camera.position.set(5.5, 6.3, 12.5).multiplyScalar(Math.max(1, 1.1 / aspect));
      controls.update();
      scene.fog = sites[id].model===villa ? new T.Fog(0x97a377,18,60) :
        new T.Fog(0xc5e1e4, camera.position.length() + 2.5, camera.position.length() + 19);
    }
    backdrop();
  }

  function choose(index: number, overhead = false) {
    swing=undefined;
    aperture=sites[fortId].model===fort ? 0 : 1;
    map = overhead;
    id = index;
    configureTrial();
    const model = sites[id].model;
    inside = false;
    section.hidden = map || model!==villa || !!group.length;
    section.setAttribute('aria-pressed','false');
    section.textContent = 'Look inside';
    selected = model.target;
    aim = undefined;
    preview = undefined;
    showLastHit = false;
    const key = map ? 'map' : model.kind;
    $('total').textContent = key==='fort' ? '1' : '1,156';
    $('total').nextSibling!.textContent = key==='fort' ? ' fort' : ' structures';
    for (const name of Object.keys(titles)) button(name).setAttribute('aria-pressed', String(key === name));
    $('title').textContent = key==='tower' ? 'Tower' : titles[key];
    button('rock').disabled = map;
    button('slow').hidden = map;
    button('fire').textContent = map ? 'Ignite four' : 'Ignite';
    button('fire').disabled = !map && model.parts[selected].material==='stone';
    button('reset').textContent = map ? 'Restore all' : 'Restore';
    hint.textContent = map ? 'Select a site to inspect it. Ignite four starts simultaneous fires in the centre of town.' :
      model.kind==='fort' ? 'Hit the same wall repeatedly to open a breach. Click to aim, drag to orbit or right-drag to pan. The timber gate can burn.' :
      model === villa ? 'Pick a wall or roof for Rock impact. Ignite the timber above the door to test its supports. Drag to orbit.' :
      model.kind === 'hall' ? 'Select a member to ignite it or try Rock impact. Drag to orbit or scroll to zoom.' :
      'Click the wall to aim, then try Rock impact. Pale faces show where it split. Drag to orbit or scroll to zoom.';
    if (group.length) {
      label(hint,'Sites break together in separate worlds. Lowest two-second rates and longest frame are tracked until settling. Up to two steps per frame, targeting 60 steps/s.');
    }
    if (!map && id===fortId) selectFort(fortView);
    view();
  }

  function show() {
    const ruin = city.damaged.get(id);
    dots.visible = false;
    if (map || group.length) label(button('rock'),'Rock impact');
    let total = 0;
    for (const i of city.active) total += city.damaged.get(i)!.movingPieces;
    label($('active'),String(city.active.size));
    label($('debris'),String(total));
    if (button('pause').disabled !== !city.active.size) button('pause').disabled = !city.active.size;
    label(button('pause'),paused ? 'Resume' : 'Pause');
    if (map) {
      label($('stats'),'896 villas  ·  128 halls  ·  132 wall sections');
      const key = [...city.damaged].map(([i, s]) => [i,s.burning.size,s.loose.size,s.consumed.size].join('/')).join(',');
      if (key !== stamp) backdrop();
      stamp = key;
      return;
    }
    if (group.length) return showTrial();
    pose(id, cuts[0]);
    const model = sites[id].model;
    const ready = !swing && (!ruin || ruin.ready);
    const p = model.parts[selected];
    const repeat = !!p.solid;
    const lost = ruin && ruin.rows[selected * 8 + 7];
    if (repeat) {
      button('rock').disabled = (inside && id!==fortId) || !ready;
      button('fire').disabled = inside || !ready || !!lost || p.material==='stone';
    }
    if (id===fortId) {
      const damaged=ruin && gateParts.some(i=>ruin.split.has(i) || ruin.rows[i*8+7]);
      button('gate').disabled=!ready || !!damaged;
      label(button('gate'),damaged ? 'Gate damaged' : swing ? (swing.opening ? 'Opening…' : 'Closing…') :
        model===fort ? 'Open gate' : 'Close gate');
    }
    marker.visible = false;
    if (swing) {
      label($('stats'),swing.opening ? 'Opening gate' : 'Closing gate');
      label(hint,'The two leaves swing outwards. Aim again once they stop.');
      return;
    }
    if (repeat && ready && (!inside || (id===fortId && !ruin?.world))) {
      // A delayed collapse can clear the path before the rock arrives.
      const age = ruin?.pendingCollapse ? ruin.age : ruin?.lastChange;
      if (!preview || previewAge!==age) {
        previewAge = age;
        preview = Ruin.preview(core,model,ruin,selected,aim,chosenRock());
        const matrix = new T.Matrix4();
        dots.count = 0;
        for (const v of preview.path) dots.setMatrixAt(dots.count++,matrix.makeTranslation(v[0],v[1],v[2]));
        dots.instanceMatrix.needsUpdate = true;
        dots.material.color.setHex(preview.contact ? 0xffeaab : 0xff8653);
      }
      dots.visible = true;
      const next = preview.contact;
      if (next) {
        marker.visible = true;
        marker.position.set(...next.point).addScaledVector(new T.Vector3(...next.normal),.045);
        marker.quaternion.copy(camera.quaternion);
      }
    } else if (!repeat && !ruin && model.kind!=='hall') {
      marker.visible = true;
      const xy = Array.isArray(aim) ? aim : undefined;
      marker.position.set(xy?.[0] ?? p.center[0],xy?.[1] ?? p.center[1],p.center[2]+p.size[2]/2+.037);
      marker.quaternion.identity();
    }
    label(button('rock'),dots.visible && !preview?.contact ? 'Throw anyway' : 'Rock impact');
    if (inside) {
      label($('stats'),id===fortId ? 'Front walls hidden  ·  Drag to orbit' : 'Roof hidden  ·  Drag to orbit');
      if (id===fortId) {
        const pending = ruin?.pendingCollapse ?? 0;
        const breaks = ruin?.secondaryBreaks;
        if (pending) label($('stats'),'Front walls hidden  ·  '+pending+' still to fall');
        else if (ruin?.hanging) label($('stats'),'Front walls hidden  ·  '+ruin.hanging+' hanging from one end');
        else if (breaks?.length) {
          const {source,target} = breaks[0];
          label($('stats'),'Front walls hidden  ·  '+breaks.length+' broken by debris');
          label(hint,'Falling '+model.parts[source].material+' broke the '+model.parts[target].role+
            ' below. Drag to inspect the damage.');
          return;
        }
        label(hint,ruin?.hanging ? 'The joists are pivoting in their surviving sockets. Pause and orbit to inspect the floor.' :
          'Hidden walls still take hits. Use Slow break and Rock impact to watch the floors. Show walls to change aim.');
      }
      return;
    }
    const actual = showLastHit ? ruin?.contact?.member : undefined;
    const index = actual ?? selected;
    const shown = model.parts[index];
    const remaining = ruin ? Math.round(100*ruin.strength(index)/shown.capacity) : 100;
    const name = shown.pitch ? 'tiled timber roof' : shown.material + ' ' + shown.role;
    const prefix = actual!==undefined ? 'Last hit · ' : repeat ? 'Aim · ' : '';
    let failure = '';
    if (repeat && ruin) {
      let unsupported = 0, overloaded = 0;
      for (let k=7;k<ruin.rows.length;k+=8) {
        if (ruin.rows[k]===2) unsupported++;
        if (ruin.rows[k]===3) overloaded++;
      }
      if (overloaded) failure += ' · '+overloaded+' overloaded';
      if (unsupported) failure += ' · '+unsupported+' lost support';
      if (ruin.pendingCollapse) failure += ' · '+ruin.pendingCollapse+' still to fall';
      if (ruin.hanging) failure += ' · '+ruin.hanging+' hanging from one end';
      if (ruin.secondaryBreaks.length) failure += ' · '+ruin.secondaryBreaks.length+' broken by debris';
    }
    label($('stats'),showLastHit && ruin?.missed ? 'Miss · No damage' : prefix + name + '  ·  ' + remaining + '% strength  ·  ' +
      (ruin?.split.size ? ruin.split.size + ' split into ' + ruin.fragments.length + ' fragments' :
        (ruin ? ruin.loose.size + ruin.consumed.size : 0) + ' failed') + failure);
    if (repeat && ready && preview) {
      const next = preview.contact?.member;
      if (next===undefined) {
        label(hint,'No standing material in the orange path. Click a solid edge to change aim or throw anyway.');
        return;
      }
      if (next!==selected) {
        const part = model.parts[next];
        label(hint,'Next hit · '+part.material+' '+part.role+'. The ring marks first contact. Click to change aim.');
        return;
      }
      if (!ruin) {
        label(hint,'The ring marks first contact. Click to aim, drag to orbit. '+(model.kind==='fort' ?
          'Repeat hits to open a breach.' : 'Try igniting the timber above the door.'));
      }
    }
    if (repeat && ruin) {
      label(hint,ruin.burning.size ? 'Fire is weakening the timber. Earlier damage stays in place.' :
        !ready ? 'Rock in flight…' :
        actual!==undefined && actual!==selected ? 'The rock caught a different piece. Repeat the throw or click to aim again.' :
        'Throw again along the same path or click another spot. Damage stays until Restore.');
      return;
    }
    if (ruin) label(hint,ruin.finished ? 'Rubble is now static. Drag to inspect the broken edges. Restore to pick another target.' :
      ruin.burning.size ? 'Fire is weakening timber. Supported pieces stay in place until the load exceeds their remaining strength.' :
      ruin.fragments.length ? 'Pale faces mark fresh cuts. Pause and drag to inspect the fragments. Each impact starts fresh.' :
      ruin.loose.size ? 'Released pieces are moving under gravity. The rest of the structure stays anchored.' :
      'Checking the impact against the structure.');
  }

  function pose(id: number, view: typeof cuts[number]) {
    const {shards,showFragments} = view;
    const model = sites[id].model, ruin = city.damaged.get(id);
    const pos = playback.positions(ruin);
    if (ruin && pos) showFragments(id,ruin,pos);
    else shards.visible = false;
    const at = (n: number) => new T.Vector3().fromArray(pos!, n * 3);
    rock.visible = !!ruin && !ruin.finished && (ruin.rock >= 0 || !!ruin.projectile);
    rock.scale.setScalar((ruin?.rockRadius ?? ROCK_RADIUS)/ROCK_RADIUS);
    if (ruin?.projectile) rock.position.fromArray(ruin.projectile);
    else if (rock.visible) rock.position.copy(at(ruin!.rock));
    let count = 0;
    glow.intensity = 0;
    pieces.forEach((mesh, i) => {
      const p = model.parts[i];
      mesh.visible = !!p && !ruin?.consumed.has(i) && !ruin?.split.has(i) &&
        !cutaway(p) && !(inside && !ruin?.loose.has(i) && ['roof','chimney','ridge','gable'].includes(p.role));
      if (!mesh.visible) return;
      if (model === villa || id===fortId) {
        mesh.geometry = id===fortId ? fortMeshes[i] : villaBatches[i].geometry;
        mesh.material = mesh.userData.detail;
        mesh.scale.setScalar(1);
        mesh.material.color.setHex(0xffffff);
      } else {
        mesh.geometry = p.role === 'roof' ? pitched : box;
        mesh.material = mesh.userData.plain;
        mesh.scale.set(...solidSize(p));
        mesh.material.color.copy(tint(p, i, id));
      }
      mesh.material.emissive.setHex(i === selected && !inside && !ruin ? 0x311702 : 0);
      mesh.position.set(...p.center);
      mesh.quaternion.identity();
      if (p.role==='gate') {
        const {center,angle}=gatePose(fort.parts[i],aperture);
        mesh.position.set(...center);
        mesh.rotation.y=angle;
      }
      if (ruin?.loose.has(i)) {
        if (ruin.rows[i*8+5] && !ruin.impact) mesh.material.color.multiplyScalar(.23);
        const n = i * 8, o = at(n);
        // A raked roof has a sloping X edge but still has vertical uprights.
        const y = at(n+2).sub(o);
        if (p.taper) y.add(at(n+7).sub(at(n+5)));
        y.normalize();
        const z = at(n+1).sub(o).cross(y).normalize();
        mesh.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(y.clone().cross(z), y, z));
        if (id===fortId) {
          // Shell facets have their own local X direction. Recover the
          // rotation from the unposed boundary and pin a matching corner.
          const v=fort.parts[i].solid!.vertices;
          const x=new T.Vector3(...v[1]).sub(new T.Vector3(...v[0])).normalize();
          mesh.quaternion.multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),Math.atan2(x.z,x.x)));
          mesh.position.copy(o).sub(new T.Vector3(...v[0]).applyQuaternion(mesh.quaternion));
        } else {
          mesh.position.setScalar(0);
          for (let c = 0; c < 8; c++) mesh.position.addScaledVector(at(n+c), .125);
        }
      }
      if (!ruin?.burning.has(i)) return;
      mesh.material.color.multiplyScalar(Math.max(.1, 1 - ruin.rows[i*8+5] / 10));
      glow.position.set(p.center[0], p.center[1], p.center[2]+.75);
      glow.intensity = 15;
      const n = ruin.burning.size > 6 ? 4 : 16;
      for (let j = 0; j < n && count < sparks.length; j++) {
        const m = sparks[count++];
        const u = ((ruin.age + j * 19 + i * 7) % 44) / 44;
        const size = j % 4 === 3 ? .15 + u * .37 : .07 + .25 * (1 - u);
        m.visible = true;
        m.scale.set(size, j % 4 === 3 ? size : size * 4.6, size);
        m.position.set(p.center[0] + Math.sin(j*37+u) * p.size[0] * .48,
          p.center[1] - p.size[1] * .42 + u * (p.size[1] + (j % 4 === 3 ? 2.6 : .88)),
          p.center[2] + p.size[2] / 2 + .12 * Math.cos(j));
      }
    });
    // The stress view copies only the live prefix into its instance buffers.
    for (let i = count; i < sparks.length; i++) sparks[i].visible = false;
    return count;
  }

  function showTrial() {
    const {columns, rows} = layout();
    const detailed = sites[id].model === villa;
    const live = detailed ? [...instances,...villaBatches] : instances;
    for (const b of live) b.count = 0;
    marker.visible = false;
    group.forEach((site,k) => {
      const x = (k%columns - (columns-1)/2)*8;
      const z = (Math.floor(k/columns) - (rows-1)/2)*9;
      const count = pose(site,cuts[k]);
      cuts[k].shards.position.set(x,0,z);
      // Reuse the close-up pose calculation, submitting the repeated meshes
      // as instances. Fragments keep independent dynamic vertex buffers.
      function add(mesh: T.Mesh, batch: T.InstancedMesh, color?: T.Color) {
        mesh.position.x += x;
        mesh.position.z += z;
        mesh.updateMatrix();
        if (color) batch.setColorAt(batch.count,color);
        batch.setMatrixAt(batch.count++,mesh.matrix);
        mesh.visible = false;
      }
      for (const [i,mesh] of pieces.entries()) if (mesh.visible) {
        add(mesh,detailed ? villaBatches[i] : mesh.geometry === pitched ? roofs : background,mesh.material.color);
      }
      if (rock.visible) add(rock,rocks);
      for (let i = 0; i < count; i++) add(sparks[i],flames[i%4]);
    });
    glow.intensity = 0;
    for (const b of live) {
      b.instanceMatrix.needsUpdate = true;
      if (b.instanceColor) b.instanceColor.needsUpdate = true;
    }
    const r = city.damaged.get(id);
    const count = group.length;
    const noun = detailed ? 'villa' : sites[id].model.kind === 'hall' ? 'hall' : 'wall section';
    label($('stats'),count+' '+noun+(count === 1 ? '' : 's')+'  ·  '+(r?.finished ? 'Settled' :
      r?.fragments.length ? (r.fragments.length*count)+' fragments' : r?.burning.size ? 'Burning' : r ? 'In flight' : 'Ready'));
  }

  function run(action: Action) {
    if (group.length) {
      meter = new CollapseMeter();
      label(rate,'Waiting for break…');
      for (const i of group) {
        city.reset(i);
        city.start(i,action);
      }
    } else {
      preview = undefined;
      showLastHit = action==='rock';
      city.start(id,action,selected,aim,chosenRock());
    }
    paused = false;
    dirty = true;
  }
  for (const kind of Object.keys(defaults) as Kind[]) button(kind).onclick = () => choose(defaults[kind]);
  quantity.onchange = () => choose(id);
  button('map').onclick = () => choose(id, true);
  button('fire').onclick = () => {
    if (!map) return run('fire');
    for (const row of [15,16]) for (const col of [15,16]) city.start(row * 32 + col, 'fire');
    paused = false;
    dirty = true;
  };
  button('rock').onclick = () => run('rock');
  button('slow').onclick = () => {
    playback.slow = !playback.slow;
    button('slow').setAttribute('aria-pressed',String(playback.slow));
  };
  button('pause').onclick = () => { paused = !paused; dirty = true; };
  button('reset').onclick = () => {
    if (id===fortId && !map) sites[id].model=fort;
    if (map || group.length) for (const i of city.damaged.keys()) city.reset(i);
    else city.reset(id);
    if (!city.active.size) paused = false;
    choose(id, map);
  };
  let down = [0, 0];
  canvas.onpointerdown = e => { down = [e.clientX,e.clientY]; };
  canvas.onpointerup = e => {
    if (Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const rect = canvas.getBoundingClientRect();
    ray.setFromCamera(new T.Vector2((e.clientX-rect.left)*2/rect.width-1,1-(e.clientY-rect.top)*2/rect.height),camera);
    if (map) {
      const v = ray.ray.intersectPlane(plane, new T.Vector3());
      if (!v) return;
      let near = 6, best = -1;
      townSites.forEach((s,i) => {
        const d = Math.hypot(v.x-s.x,v.z-s.z);
        if (d < near) { near = d; best = i; }
      });
      if (best >= 0) choose(best);
    } else if (!inside && !group.length && (!city.damaged.has(id) || !!sites[id].model.parts[0].solid)) {
      const ruin = city.damaged.get(id);
      const intact = ray.intersectObjects(pieces.filter((p,i) => p.visible && !ruin?.loose.has(i) &&
        sites[id].model.parts[i].role!=='floor'))[0];
      const chip = shards.visible && ruin ? ray.intersectObject(shards,false).find(h=>{
        const f = owners[h.faceIndex!];
        return f?.anchored && !ruin.rows[f.parent*8+7];
      }) : undefined;
      const hit = chip && (!intact || chip.distance<intact.distance) ? chip : intact;
      if (!hit) return;
      showLastHit = false;
      preview = undefined;
      selected = hit===chip ? owners[hit.faceIndex!].parent : pieces.indexOf(hit.object as typeof pieces[number]);
      if (sites[id].model.parts[selected].solid) {
        aim = {point:hit.point.toArray(),outward:ray.ray.direction.clone().negate().toArray()};
      } else if (sites[id].model.kind !== 'hall') aim = [hit.point.x,Math.max(ROCK_RADIUS,hit.point.y)];
      button('fire').disabled = sites[id].model.parts[selected].material === 'stone';
      dirty = true;
    }
  };
  controls.addEventListener('change', () => { dirty = true; });
  const kind = query.get('kind');
  choose(kind === 'fort' || kind === 'hall' || kind === 'timber' || kind === 'stone' ? defaults[kind] : id);
  show();
  shards.visible = true;
  renderer.render(scene,camera);
  new ResizeObserver(view).observe(stage);
  let previous = performance.now();
  function tick(now: number) {
    if (swing) {
      const t=Math.min(1,Math.max(0,(now-swing.start)/950));
      const u=t*t*(3-2*t);
      aperture=swing.opening ? u : 1-u;
      if (t===1) {
        original.repose(fortId,swing.opening ? opened : fort);
        aperture=sites[fortId].model===fort ? 0 : 1;
        swing=undefined;
        selectFort(fortView);
      }
      dirty=true;
    }
    if (!paused && city.active.size) {
      const first = city.damaged.get(id);
      const measuring = group.length && first?.movingPieces;
      if (playback.advance(city, map ? undefined : first, now-previous, group.length > 0)) dirty = true;
      if (group.length && first?.movingPieces) {
        // Start at the frame that released the debris. Ignore the flight,
        // ignition delay and time spent paused.
        meter.frame(measuring ? now-previous : 0, first.age);
        const rates = Number.isFinite(meter.fps)
          ? meter.fps.toFixed(1)+' fps · '+meter.hz.toFixed(1)+' steps/s'
          : 'Measuring…';
        label(rate,rates+' · worst '+meter.worst.toFixed(1)+' ms');
      }
    }
    previous = now;
    if (dirty) {
      show();
      renderer.render(scene, camera);
      dirty = false;
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

start().catch(e => { hint.textContent = 'Could not load town. ' + String(e); });
