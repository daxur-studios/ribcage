import * as T from 'three/webgpu';
import { BEAM_BROKEN, BEAM_YIELDED } from '../src/core.ts';
import type { Frame, Trial } from './tank-trial.ts';

// Paint stays in material coordinates. All corners come directly from the solver.
function paint() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#ccd6de';
  c.fillRect(0, 0, 512, 512);
  for (const y of [46, 439]) {
    c.fillStyle = '#244366';
    c.fillRect(0, y, 512, 26);
    c.fillStyle = '#5396b0';
    c.fillRect(0, y + 10, 512, 4);
  }
  for (let y = 0; y < 512; y += 2) {
    c.fillStyle = 'rgba(0,20,36,0.04)';
    c.fillRect(0, y, 512, 1);
  }
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

export function tankModel(scene: T.Scene, trial: Trial) {
  const group = new T.Group();
  scene.add(group);
  const { hull, beams } = trial.craft;
  const cylinder = !!trial.specimen.framing;
  const length = cylinder ? 6 : 1.4;
  // Only outline the perimeter of a hole. A line through two missing
  // triangles could otherwise look like the very beam that just broke.
  const neighbour = hull.map(({ nodes }) => nodes.map((a, k) =>
    hull.findIndex(t => t.nodes.some((b, j) => b === nodes[(k + 1) % 3] && t.nodes[(j + 1) % 3] === a))));
  const rest = trial.frames[0].points;
  const geometry = new T.BufferGeometry();
  const coords = new T.BufferAttribute(new Float32Array(hull.length * 9), 3);
  geometry.setAttribute('position', coords);
  const uv = hull.flatMap(t => {
    const flat = t.nodes.every(i => rest[i * 3 + 1] === rest[t.nodes[0] * 3 + 1]);
    return t.nodes.flatMap(i => [0.5 + rest[i * 3] / (cylinder ? 3 : 1), flat ? 0.5 : rest[i * 3 + 1] / length]);
  });
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  const shell = new T.Mesh(geometry, new T.MeshPhongMaterial({
    map: paint(), specular: 0x839aad, shininess: 16, side: trial.panel ? T.FrontSide : T.DoubleSide,
  }));
  if (trial.panel) {
    const inner = new T.Mesh(geometry, new T.MeshPhongMaterial({ color: 0x263442, side: T.BackSide }));
    inner.frustumCulled = false;
    shell.add(inner);
  }
  shell.frustumCulled = false;
  const struts = new T.InstancedMesh(new T.CylinderGeometry(1, 1, 1, 8), new T.MeshPhongMaterial(), beams.length);
  // Each missing face can expose up to three edges. The outline is diagnostic.
  const borders = new T.InstancedMesh(new T.CylinderGeometry(1, 1, 1, 8),
    new T.MeshBasicMaterial({ color: 0xff603e }), hull.length * 3);
  struts.frustumCulled = borders.frustumCulled = false;
  group.add(shell, struts, borders);
  const points = trial.craft.nodes.map(() => new T.Vector3());
  const ref = new T.Vector3(0, 1, 0), delta = new T.Vector3(), centre = new T.Vector3();
  const pose = new T.Object3D();
  function member(mesh: T.InstancedMesh, a: number, b: number, radius: number) {
    delta.subVectors(points[b], points[a]);
    pose.position.lerpVectors(points[a], points[b], 0.5);
    pose.scale.set(radius, delta.length(), radius);
    pose.quaternion.setFromUnitVectors(ref, delta.normalize());
    pose.updateMatrix();
    mesh.setMatrixAt(mesh.count++, pose.matrix);
  }
  const yellow = new T.Color(0xffb516), steel = new T.Color(0x40566b);
  const silver = new T.Color(0xabc3d4);
  const rails = [trial.panel?.left, trial.panel?.right].flatMap(bank => {
    if (!bank || !trial.panel) return [];
    const path = [trial.panel.rim[0], ...bank, trial.panel.rim[4]];
    return path.slice(1).map((b, i) => {
      const a = path[i];
      const id = beams.findIndex(m => (m.a === a && m.b === b) || (m.a === b && m.b === a));
      if (id < 0) throw Error('Missing panel edge');
      return { a, b, id };
    });
  });
  const seam = new T.InstancedMesh(new T.CylinderGeometry(1, 1, 1, 8),
    new T.MeshBasicMaterial({ color: 0x40566b }), Math.max(1, rails.length));
  seam.frustumCulled = false;
  group.add(seam);
  // A fixed two-metre scale in the ring view. It is not a collision shape.
  const guide = cylinder ? new T.Line(new T.BufferGeometry().setFromPoints(
    Array.from({ length: 129 }, (_, i) => {
      const a = i * Math.PI / 64;
      return new T.Vector3(Math.cos(a), 0, Math.sin(a));
    })), new T.LineDashedMaterial({ color: 0x65eacf, dashSize: 0.08, gapSize: 0.06 })) : null;
  if (guide) group.add(guide.computeLineDistances());
  return (frame: Frame, x: number, yaw: number, pitch: number, skeleton: boolean, focus: boolean) => {
    const section = cylinder && focus;
    const middle = (points.length - trial.ringNodes) / 2;
    const onRing = (i: number) => i >= middle && i < middle + trial.ringNodes;
    centre.set(0, 0, 0);
    points.forEach((v, i) => centre.add(v.fromArray(frame.points, i * 3)));
    centre.divideScalar(points.length);
    if (section) {
      centre.set(0, 0, 0);
      points.forEach((v, i) => { if (onRing(i)) centre.add(v); });
      centre.divideScalar(trial.ringNodes);
    }
    const panel = trial.panel;
    if (panel && focus) {
      centre.set(0, 0, 0);
      for (const i of panel.rim) centre.add(points[i]);
      centre.divideScalar(panel.rim.length);
    }
    for (const v of points) v.sub(centre);
    group.position.x = x;
    group.rotation.set(section ? Math.PI / 2 : pitch, yaw, 0, 'XYZ');
    group.scale.setScalar(cylinder ? (section ? 0.31 : 0.27) : 1);
    if (guide) guide.visible = section;
    shell.visible = !skeleton && !section;
    struts.visible = skeleton || section || (!panel && !cylinder);
    struts.count = borders.count = seam.count = 0;
    if (panel && !skeleton) {
      for (const { a, b, id } of rails) {
        if (!(frame.flags[id] & BEAM_BROKEN)) member(seam, a, b, 0.003);
      }
    }
    seam.instanceMatrix.needsUpdate = true;
    hull.forEach(({ nodes }, i) => {
      // Keep every triangle in its original UV slots. Collapse only the
      // missing triangles to zero area so paint cannot move to another bay.
      nodes.forEach((j, k) => {
        const v = points[frame.torn[i] ? nodes[0] : j];
        coords.setXYZ(3 * i + k, v.x, v.y, v.z);
      });
      if (frame.torn[i]) {
        for (let k = 0; k < 3; k++) {
          if (!frame.torn[neighbour[i][k]]) member(borders, nodes[k], nodes[(k + 1) % 3], panel ? 0.005 : 0.012);
        }
      }
    });
    coords.needsUpdate = true;
    geometry.computeVertexNormals();
    beams.forEach(({ a, b }, i) => {
      if (frame.flags[i] & BEAM_BROKEN) return;
      if (section && !(onRing(a) && onRing(b))) return;
      const yielded = frame.flags[i] & BEAM_YIELDED;
      struts.setColorAt(struts.count, yielded ? yellow : cylinder ? silver : steel);
      member(struts, a, b, cylinder ? (section ? 0.025 : 0.014) : yielded ? 0.012 : 0.006);
    });
    struts.instanceMatrix.needsUpdate = borders.instanceMatrix.needsUpdate = true;
    struts.instanceColor!.needsUpdate = true;
  };
}
