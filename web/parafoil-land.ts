// Decorative scenery around a level landing field. The trial ends at ground height.
import * as T from 'three/webgpu';

export const target = [865, 60];

export function landscape(scene: T.Scene) {
  let seed = 173;
  const random = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296;
  const sin = Math.sin;
  const river = (x: number) => -240 + 75 * sin(x / 172) + 38 * sin(x / 90);
  // A single ground texture keeps fields and river bends legible from altitude.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 2048;
  const g = canvas.getContext('2d')!;
  g.translate(1024, 1024);
  g.fillStyle = '#c0be83';
  g.fillRect(-1024,-1024,2048,2048);
  const fields = ['#86af72','#89b475','#a8c279','#bdc877','#d6bf74','#91b876','#689f69'];
  for (let x = -1024; x < 1024; x += 128) {
    for (let z = -1024; z < 1024; z += 64) {
      g.fillStyle = fields[Math.floor(random()*fields.length)];
      g.fillRect(x+1,z+1,126,62);
      g.fillStyle = '#2d673516';
      for (let j=1; j<16; j++) g.fillRect(x+2,z+4*j,124,1);
    }
  }
  for (const [width, colour] of [[84,'#4e905a'],[63,'#f6dca6'],[53,'#55cacf'],[45,'#269db7']] as const) {
    g.beginPath();
    for (let x=-1024; x<=1024; x+=4) g.lineTo(x,river(x));
    g.lineWidth = width;
    g.strokeStyle = colour;
    g.stroke();
  }
  g.fillStyle = '#659b65';
  g.fillRect(675,-32,320,178);
  g.fillStyle = '#68797b';
  g.fillRect(680,-22,300,24);
  g.fillStyle = '#faf2dc';
  for (let x=686; x<975; x+=22) g.fillRect(x,-11,13,2);
  for (const [r,colour] of [[58,'#fff9df'],[50,'#fc6b36'],[35,'#fff9df'],[18,'#fc6b36']] as const) {
    g.beginPath(); g.arc(target[0],target[1],r,0,2*Math.PI); g.fillStyle=colour; g.fill();
  }
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  const ground = new T.Mesh(new T.PlaneGeometry(2048,2048),new T.MeshBasicMaterial({map}));
  ground.rotation.x = -Math.PI/2;
  scene.add(ground);
  const moss = new T.Mesh(new T.PlaneGeometry(6000,6000),new T.MeshBasicMaterial({color:0x77a06d}));
  moss.rotation.x = -Math.PI/2;
  moss.position.y = -0.2;
  scene.add(moss);

  // Batch the static scenery by shape, including the distant ridge line.
  function batch(shape:T.BufferGeometry, count:number) {
    const mesh = new T.InstancedMesh(shape,new T.MeshStandardMaterial({flatShading:true}),count);
    mesh.count = 0;
    scene.add(mesh);
    const m = new T.Object3D();
    return (x:number,y:number,z:number,w:number,h:number,d:number,c:number,yaw=0) => {
      m.position.set(x,y,z);
      m.rotation.y = yaw;
      m.scale.set(w,h,d);
      m.updateMatrix();
      mesh.setMatrixAt(mesh.count,m.matrix);
      mesh.setColorAt(mesh.count++,new T.Color(c));
    };
  }
  const hill = batch(new T.ConeGeometry(1,1,7),180);
  for(let i=0;i<90;i++) {
    const a = i * 2.4, r = 1960+random()*530, h = 135+random()*310;
    const x = r*Math.cos(a), z = r*sin(a);
    hill(x,h/2-5,z,750,h,760,i%2?0x658a89:0x537885,a);
    if(h>340) hill(x,h*.88-4,z,186,h*.24,187,0xf5fcff,a);
  }
  const tree = batch(new T.ConeGeometry(1,1,6),2400);
  const box = batch(new T.BoxGeometry(),360);
  for(let i=0;i<2400;i++) {
    const x = random()*2020-1010, h = 5+random()*10;
    const z = i<600 ? river(x)+(i%2?1:-1)*(44+random()*27) : Math.floor(random()*16-8)*128 + random()*42;
    if(Math.abs(z-river(x))<42 || (z>-60 && z<150 && x>620)) continue;
    tree(x,h/2,z,h*.26,h,h*.26,i%2?0x236854:0x397954);
  }
  for(let j=0;j<12;j++) {
    const x = 256*(j%4)-470, z = 320*Math.floor(j/4)-528;
    for(let i=0;i<15;i++) {
      const a=x+(i%5)*17,b=z+Math.floor(i/5)*22;
      if(Math.abs(b-river(a))<50) continue;
      box(a,3,b,10,6,14,0xffedc8);
      box(a,6.5,b,11,2,15,i%3?0xb65339:0x3b5a6d);
    }
  }
}
