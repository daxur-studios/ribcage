import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { N, WALL, type Valley } from './valley-sim.ts';
import type { Village } from './valley-village.ts';
import { villageView } from './valley-houses.ts';

const cell = (x:number,z:number) => x + (N/2+z)*N;
const vertex = (x:number,y:number,z:number) => new T.Vector3(x,y,z);
const material = (color:number) => new T.MeshStandardMaterial({color,flatShading:true});
const common = {vertexColors:true,flatShading:true,side:T.DoubleSide};
// Cut away the near ridge to give a clear view into the valley from the front.
const back = -53, front = 33;

function landscape(scene:T.Scene, bed:Float32Array, town:boolean, river:boolean) {
  const points:number[] = [], indices:number[] = [], colors:number[] = [];
  const grass = new T.Color(0x89ac65), sand = new T.Color(0xcfb481);
  const stone = new T.Color(0x88918b), snow = new T.Color(0xe9eee9);
  const c = new T.Color();
  let seed = 302;
  function random() {
    seed = (Math.imul(1664525,seed)+1013904223)>>>0;
    return seed/4294967296;
  }
  for (let z=back;z<=front;z++) for(let x=0;x<N;x++) {
    const k = points.length/3;
    const y = bed[cell(x,z)];
    points.push(x,y,z);
    const wetBed = river ? bed[cell(x,0)]+2-y : x<=WALL ? 15-y : 8.6-0.12*(x-WALL)-y;
    c.copy(grass).lerp(sand, T.MathUtils.clamp(0.55+wetBed*0.85,0,1))
      .lerp(stone,T.MathUtils.clamp((y-15)/6,0,1))
      .lerp(snow,T.MathUtils.clamp((y-29)/4,0,1))
      .multiplyScalar(0.93+0.12*random());
    colors.push(c.r,c.g,c.b);
    if (x<N-1 && z<front) indices.push(k,k+N,k+1,k+1,k+N,k+N+1);
  }
  const terrain = new T.BufferGeometry();
  terrain.setAttribute('position',new T.Float32BufferAttribute(points,3));
  terrain.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  terrain.setIndex(indices);
  const ground = new T.Mesh(terrain,new T.MeshStandardMaterial(common));
  ground.receiveShadow = true;
  scene.add(ground);

  // Exposed rock along the cut, down to the dark plinth.
  const cliffs:number[] = [];
  function side(x:number,z:number,u:number,v:number) {
    const y=bed[cell(x,z)], h=bed[cell(u,v)];
    cliffs.push(x,y,z, u,h,v, x,-2,z, u,h,v, u,-2,v, x,-2,z);
  }
  for(let x=1;x<N;x++) for(const z of [back,front]) side(x-1,z,x,z);
  for(let z=back+1;z<=front;z++) for(const x of [0,N-1]) side(x,z-1,x,z);
  const rock = new T.BufferGeometry();
  rock.setAttribute('position',new T.Float32BufferAttribute(cliffs,3));
  scene.add(new T.Mesh(rock,new T.MeshStandardMaterial({...common,vertexColors:false,color:0x675b50})));
  box(scene,63.5,-2.6,(back+front)/2,N,1.3,front-back+1,0x243840);

  // Static forest and boulders use a handful of draw calls.
  const pine = new T.InstancedMesh(new T.ConeGeometry(1,1,7),material(0xffffff),1200);
  const trunk = new T.InstancedMesh(new T.CylinderGeometry(.14,.22,1,5),material(0x715035),600);
  const rocks = new T.InstancedMesh(new T.DodecahedronGeometry(1),material(0x919489),400);
  const pose = new T.Object3D();
  let trees=0, stones=0;
  for (let j=0;j<1900;j++) {
    const x=Math.floor(2+random()*124), z=Math.floor(back+2+random()*(front-back-4));
    const y=bed[cell(x,z)];
    if (river && z>=-6 && z<=20) continue;
    if (town && x>=40 && x<=118 && Math.abs(z)<=32) continue;
    if (x<=WALL && y<15.2 || Math.abs(x-WALL)<3 || x>69 && x<90 && Math.abs(z)<7) continue;
    const bank = x<WALL ? y>15 : y>Math.max(3.2,11.4-(x-39)*0.13);
    if (!bank) continue;
    pose.rotation.y = random()*6;
    if (y<20 && trees<600 && random()<.72) {
      const size = .75+random()*1.15;
      pose.position.set(x,y+.4*size,z);
      pose.scale.setScalar(size);
      pose.updateMatrix();
      trunk.setMatrixAt(trees,pose.matrix);
      for (let l=0;l<2;l++) {
        pose.position.y=y+(1.5+l*.96)*size;
        pose.scale.set((.96-l*.2)*size,2.6*size,(.96-l*.2)*size);
        pose.updateMatrix();
        pine.setMatrixAt(2*trees+l,pose.matrix);
        pine.setColorAt(2*trees+l,c.setHex(l?0x34775a:0x285a4b).multiplyScalar(.7+random()*.7));
      }
      trees++;
    } else if (stones<400) {
      pose.position.set(x,y-.18,z);
      pose.scale.set(.6+random()*1.6,.4+random()*1.2,.7+random());
      pose.updateMatrix();
      rocks.setMatrixAt(stones++,pose.matrix);
    }
  }
  pine.count=trees*2;
  trunk.count=trees;
  rocks.count=stones;
  for (const group of [pine,trunk,rocks]) { group.castShadow=true; scene.add(group); }

  if(river) return (next:Float32Array)=>{
    const pos=terrain.getAttribute('position');
    for(let i=0;i<pos.count;i++) pos.setY(i,next[cell(0,back)+i]);
    pos.needsUpdate=true;
    terrain.computeBoundingSphere();
  };

  // A ranger station is a fixed landmark on the high, dry island.
  const top = bed[cell(80,1)];
  box(scene,80,top+.75,1,5,3.5,3.6,0xa74e35);
  box(scene,80,top+.7,2.84,1.2,2.35,.12,0x442f24);
  for(const x of [78.4,81.6]) box(scene,x,top+1.3,2.85,1,.9,.13,0xffdd90);
  for (const sign of [-1,1]) {
    const roof = box(scene,80,top+2.76,1+sign,5.8,.35,2.65,0x293c43);
    roof.rotation.x=sign*.47;
  }
  box(scene,81.4,top+3.5,.25,.55,1.9,.62,0x675147);
}

function box(parent:T.Object3D,x:number,y:number,z:number,w:number,h:number,d:number,color:number) {
  const mesh = new T.Mesh(new T.BoxGeometry(w,h,d),material(color));
  mesh.position.set(x,y,z);
  mesh.castShadow=mesh.receiveShadow=true;
  parent.add(mesh);
  return mesh;
}

function dam(scene:T.Scene) {
  const wall = new T.Group();
  scene.add(wall);
  const panels:T.Group[]=[];
  for (let z=-27;z<=27;z++) {
    const panel = new T.Group();
    panel.position.set(WALL+.5,0,z);
    wall.add(panel);
    box(panel,0,12.3,0,1.45,8.4,1.01,0xb2afa3);
    box(panel,0,16.55,0,1.8,.22,1.01,0x575d57);
    if (z%4===0) box(panel,.81,12.39,0,.72,8.34,.55,0x888b84);
    panels.push(panel);
  }
  for(const z of [-22,22]) {
    box(wall,WALL+.5,16.5,z,3,2.4,3.6,0xdfd9c5);
    box(wall,WALL+.5,17.8,z,3.4,.35,4,0xd76e34);
  }
  return (run:Valley,open:boolean)=>{
    panels.forEach(p=>{
      const z=p.position.z+N/2;
      p.visible=!open || z<run.start || z>=run.end;
      const cap=p.children[1] as T.Mesh<T.BoxGeometry,T.MeshStandardMaterial>;
      cap.material.color.setHex(z>=run.start && z<run.end?0xff962d:0x575d57);
    });
  };
}

function surface(scene:T.Scene) {
  const mesh = new T.BufferGeometry();
  const points=new T.BufferAttribute(new Float32Array(N*N*3),3);
  const colors=new T.BufferAttribute(new Float32Array(N*N*3),3);
  const indices=new T.BufferAttribute(new Uint16Array(6*N*N),1);
  mesh.setAttribute('position',points);
  mesh.setAttribute('color',colors);
  mesh.setIndex(indices);
  const pool = new T.Mesh(mesh,new T.MeshPhongMaterial({...common,shininess:40,specular:0x80d6e4}));
  pool.frustumCulled=false;
  pool.receiveShadow=true;
  scene.add(pool);
  const arrows = new T.InstancedMesh(new T.ConeGeometry(.45,2,5),
    new T.MeshBasicMaterial({color:0xffe290}),N*N/16);
  arrows.frustumCulled=false;
  scene.add(arrows);
  const axis=vertex(0,1,0), dir=new T.Vector3(), pose=new T.Object3D();
  const neighbours=[-1,1,-N,N];
  const deep=new T.Color(0x07517f), shoal=new T.Color(0x39c9bf), foam=new T.Color(0xc5f5fa), c=new T.Color();
  const crust=new T.Color(0x591321), molten=new T.Color(0xff4204), bright=new T.Color(0xffd456);
  return (run:Valley,show:boolean)=>{
    const lava=run.lava;
    pool.material.emissive.setHex(lava?0x4d0d00:0);
    pool.material.specular.setHex(lava?0x501d0c:0x80d6e4);
    pool.material.shininess=lava?8:40;
    arrows.material.color.setHex(lava?0xe4ffff:0xffe290);
    let count=0, markers=0;
    const h=run.depth;
    for (let z=back;z<=front;z++) for (let x=0;x<N;x++) {
      const i=cell(x,z), d=h[i];
      const wet=d>.012;
      // Extend the last wet vertex below the bank instead of turning the
      // surface up the dry slope. The bed clips the shoreline on the GPU.
      let y=run.bed[i]+d+.045;
      if (!wet) {
        y=run.bed[i]-.04;
        for (const offset of neighbours) {
          const j=i+offset;
          if (h[j]>.012) y=Math.min(y,run.bed[j]+h[j]);
        }
      }
      points.setXYZ(i,x,y,z);
      let surge=0;
      if (wet) {
        const [u,v]=run.current(i);
        const speed=Math.sqrt(u*u+v*v);
        surge=lava ? Math.min(1,speed*.43) : Math.min(.88, Math.max(0,speed-2)*.12);
        if (show && x%5===0 && z%5===0 && speed>.12) {
          pose.position.set(x,y+.45,z);
          pose.quaternion.setFromUnitVectors(axis,dir.set(u,0,v).normalize());
          pose.scale.set(.9,Math.min(1.45,.55+speed*.15),.9);
          pose.updateMatrix();
          arrows.setMatrixAt(markers++,pose.matrix);
        }
      }
      if(lava) {
        // Brighten moving channels. The mottled skin is cosmetic, no heat state.
        const fleck=((Math.imul(i,0x9e3779b1)>>>24)/255);
        c.copy(crust).lerp(molten,Math.min(1,d*.32)*(.22+.52*fleck))
          .lerp(bright,surge*(.35+.6*fleck));
      } else c.copy(shoal).lerp(deep,Math.min(1,d*.32)).lerp(foam,surge);
      colors.setXYZ(i,c.r,c.g,c.b);
      if (x<N-1 && z<front && (wet || h[i+1]>.012 || h[i+N]>.012 || h[i+N+1]>.012)) {
        indices.setXYZ(count,i,i+N,i+1);
        indices.setXYZ(count+3,i+1,i+N,i+N+1);
        count+=6;
      }
    }
    mesh.setDrawRange(0,count);
    points.needsUpdate=colors.needsUpdate=indices.needsUpdate=true;
    arrows.count=markers;
    arrows.instanceMatrix.needsUpdate=true;
  };
}

export async function valleyView(stage:HTMLElement,bed:Float32Array,village?:Village,river=false) {
  const renderer=new T.WebGPURenderer({canvas:stage.querySelector('canvas')!,forceWebGL:true,antialias:true});
  await renderer.init();
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=T.PCFShadowMap;
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(36,1,.5,550);
  scene.background=new T.Color(0xb9d6df);
  const mist=new T.Fog(0xb9d6df,170,325);
  scene.fog=mist;
  const sun=new T.DirectionalLight(0xffedcf,2.1);
  sun.position.set(15,93,35);
  sun.target.position.set(64,0,0);
  sun.castShadow=true;
  sun.shadow.mapSize.set(1536,1536);
  Object.assign(sun.shadow.camera,{left:-89,right:89,top:89,bottom:-89,near:1,far:210});
  sun.shadow.normalBias=.09;
  sun.shadow.bias=-.00035;
  scene.add(sun,sun.target,new T.HemisphereLight(0xe0f5ff,0xf6daba,1.8));
  const town=village?.scale===.5;
  const updateBed=landscape(scene,bed,town,river);
  const houses=village?.pieces.length ? villageView(scene,village.pieces,village.scale) : null;
  const gate=river?null:dam(scene),water=surface(scene);
  const orbit=new OrbitControls(camera,renderer.domElement);
  orbit.maxPolarAngle=1.44;
  orbit.minDistance=12;
  orbit.maxDistance=330;
  function home() {
    const r=Math.max(119,229/camera.aspect);
    mist.near=r+10;
    mist.far=r+165;
    orbit.target.set(63,6,2);
    camera.position.copy(orbit.target).addScaledVector(vertex(.21,.96,.7).normalize(),r);
    orbit.update();
  }
  function street() {
    const r=town?Math.max(110,155/camera.aspect):
      village?.mode==='dense'?Math.max(85,136/camera.aspect):Math.max(54,94/camera.aspect);
    mist.near=r+45;
    mist.far=r+180;
    orbit.target.set(80,4.5,3);
    camera.position.copy(orbit.target).addScaledVector(vertex(.36,.74,1).normalize(),r);
    orbit.update();
  }
  let dirty=true;
  orbit.addEventListener('change',()=>{dirty=true;});
  function resize() {
    const {clientWidth:w,clientHeight:h}=stage;
    camera.aspect=w/h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(devicePixelRatio,1.65));
    renderer.setSize(w,h,false);
    if(village) street(); else home();
    dirty=true;
  }
  new ResizeObserver(resize).observe(stage);
  resize();
  return {home,street,updateBed, update(run:Valley,open:boolean,show:boolean) {
    if(village && houses) houses(village);
    gate?.(run,open);
    water(run,show);
    dirty=true;
  }, draw() {
    if (dirty) { renderer.render(scene,camera); dirty=false; }
  }};
}
