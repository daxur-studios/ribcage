//! Small static terrain windows in planet-centred axes. Project once onto the anchor's cube
//! face (the window can cross a face edge). Radial lines become points and triangle edges
//! stay straight. Lookup visits only one bin and returns the original triangle's plane.
use crate::command::{Command, CMD_MESH_INDICES, CMD_MESH_VERTICES};
use crate::planet_ground::{face_of, face_uv};
use crate::real::{Real, Vec3};
use crate::save::{Codec, Reader};
use crate::sim::{mix, mix_vec, FNV_OFFSET};
use crate::terrain::{Plane, Surface, MAX_MATERIALS};
use crate::world::World;

const SIDE: usize = 16;
const MAX_PATCHES: usize = 32;
const MAX_VERTICES: usize = 8192;
const MAX_TRIANGLES: usize = 16384;
const PAD: Real = 1e-13;
type Uv = (Real, Real);

#[derive(Clone, Debug, PartialEq)]
pub struct PlanetMesh {
    id: u32,
    revision: u32,
    material: u8,
    anchor: Vec3,
    local: Vec<Vec3>,
    triangles: Vec<[u32; 3]>,
    // Derived on upload or load. Never accepted from a save.
    face: usize,
    uv: Vec<Uv>,
    lo: Uv,
    hi: Uv,
    bins: Vec<Vec<u32>>,
    pub(crate) fingerprint: u64,
}

fn edge(a: Uv, b: Uv, p: Uv) -> Real {
    (b.0 - a.0) * (p.1 - a.1) - (b.1 - a.1) * (p.0 - a.0)
}

fn bounds(points: &[Uv]) -> (Uv, Uv) {
    let (mut lo, mut hi) = (points[0], points[0]);
    for &(u, v) in points {
        lo = (lo.0.min(u), lo.1.min(v));
        hi = (hi.0.max(u), hi.1.max(v));
    }
    ((lo.0 - PAD, lo.1 - PAD), (hi.0 + PAD, hi.1 + PAD))
}

impl PlanetMesh {
    pub fn id(&self) -> u32 {
        self.id
    }
    pub fn revision(&self) -> u32 {
        self.revision
    }

    fn bin(&self, p: Uv) -> (usize, usize) {
        let index = |x: Real, lo: Real, hi: Real| {
            (((x - lo) * SIDE as Real / (hi - lo)) as usize).min(SIDE - 1)
        };
        (
            index(p.0, self.lo.0, self.hi.0),
            index(p.1, self.lo.1, self.hi.1),
        )
    }

    fn build(
        id: u32,
        revision: u32,
        material: u8,
        anchor: Vec3,
        local: Vec<Vec3>,
        triangles: Vec<[u32; 3]>,
    ) -> Option<Self> {
        if material as usize >= MAX_MATERIALS
            || !anchor.is_finite()
            || anchor == Vec3::ZERO
            || !(3..=MAX_VERTICES).contains(&local.len())
            || !(1..=MAX_TRIANGLES).contains(&triangles.len())
        {
            return None;
        }
        let face = face_of(anchor);
        let mut fingerprint = FNV_OFFSET;
        for k in [
            id,
            revision,
            material as u32,
            local.len() as u32,
            triangles.len() as u32,
        ] {
            mix(&mut fingerprint, k as u64);
        }
        mix_vec(&mut fingerprint, anchor);
        let mut uv = Vec::with_capacity(local.len());
        for &v in &local {
            let p = anchor + v;
            let (u, w) = face_uv(face, p)?;
            if !p.length_squared().is_finite() || !(u.abs() <= 2.0 && w.abs() <= 2.0) {
                return None;
            }
            uv.push((u, w));
            mix_vec(&mut fingerprint, v);
        }
        let (lo, hi) = bounds(&uv);
        let mut m = Self {
            id,
            revision,
            material,
            anchor,
            local,
            triangles,
            face,
            uv,
            lo,
            hi,
            bins: vec![vec![]; SIDE * SIDE],
            fingerprint,
        };
        let mut entries = 0;
        for (i, tri) in m.triangles.iter().enumerate() {
            for &k in tri {
                if k as usize >= m.local.len() {
                    return None;
                }
                mix(&mut m.fingerprint, k as u64);
            }
            let pts = tri.map(|k| m.uv[k as usize]);
            // Polar caps can contain collapsed triangles. They cover no area.
            if edge(pts[0], pts[1], pts[2]).abs() <= 1e-24 {
                continue;
            }
            let [a, b, c] = tri.map(|k| m.local[k as usize]);
            let n = (b - a).cross(c - a);
            if !n.length_squared().is_finite() || n.length_squared() == 0.0 {
                return None;
            }
            let (lower, upper) = bounds(&pts);
            let (x0, y0) = m.bin(lower);
            let (x1, y1) = m.bin(upper);
            entries += (x1 + 1 - x0) * (y1 + 1 - y0);
            if entries > 16 * MAX_TRIANGLES {
                return None;
            }
            for y in y0..=y1 {
                for x in x0..=x1 {
                    m.bins[y * SIDE + x].push(i as u32);
                }
            }
        }
        (entries > 0).then_some(m)
    }

    /// Outward normal and a point on the plane relative to the planet centre.
    pub(crate) fn hit(&self, d: Vec3) -> Option<(Vec3, Vec3, u8)> {
        let p = face_uv(self.face, d)?;
        if p.0 < self.lo.0 || p.0 > self.hi.0 || p.1 < self.lo.1 || p.1 > self.hi.1 {
            return None;
        }
        let (x, y) = self.bin(p);
        for &i in &self.bins[y * SIDE + x] {
            let tri = self.triangles[i as usize];
            let [a, b, c] = tri.map(|k| self.uv[k as usize]);
            let inside = |a: Uv, b: Uv| {
                let e = edge(a, b, p);
                if e.abs() <= PAD * ((a.0 - b.0).abs() + (a.1 - b.1).abs()) {
                    0
                } else if e > 0.0 {
                    1
                } else {
                    -1
                }
            };
            let sides = [inside(a, b), inside(b, c), inside(c, a)];
            if sides.contains(&1) && sides.contains(&-1) {
                continue;
            }
            let [a, b, c] = tri.map(|k| self.local[k as usize]);
            let n = (b - a).cross(c - a);
            let n = n / n.length();
            let q = self.anchor + a;
            let normal = if n.dot(q) < 0.0 { -n } else { n };
            if normal.dot(d) > 0.0 {
                return Some((normal, q, self.material));
            }
        }
        None
    }

    pub(crate) fn surface(&self, centre: Vec3, d: Vec3) -> Option<Surface> {
        let (normal, q, material) = self.hit(d)?;
        Some(Surface {
            plane: Plane {
                normal,
                offset: normal.dot(centre + q),
            },
            material,
        })
    }
}

impl Codec for PlanetMesh {
    fn put(&self, out: &mut Vec<u8>) {
        self.id.put(out);
        self.revision.put(out);
        self.material.put(out);
        self.anchor.put(out);
        self.local.put(out);
        self.triangles.put(out);
    }

    fn get(r: &mut Reader) -> Result<Self, String> {
        Self::build(
            u32::get(r)?,
            u32::get(r)?,
            u8::get(r)?,
            Vec3::get(r)?,
            Vec::get(r)?,
            Vec::get(r)?,
        )
        .ok_or_else(|| "invalid planet mesh".into())
    }
}

/// Queue only parked groups whose ground could change. Streaming terrain at one site must
/// not restart the simulation of a fleet parked elsewhere.
fn wake_covered(w: &mut World, old: Option<usize>, new: Option<&PlanetMesh>) {
    if !w.park.ever {
        return;
    }
    let Some(p) = w.planet.as_ref() else { return };
    let previous = old.and_then(|i| w.planet_ground.as_ref()?.meshes.get(i));
    for (i, &flags) in w.node_flags.iter().enumerate() {
        if flags & crate::park::NODE_PARKED == 0 {
            continue;
        }
        let d = w.pos[i] - p.centre;
        if previous.is_some_and(|m| m.hit(d).is_some()) || new.is_some_and(|m| m.hit(d).is_some()) {
            w.park.pending.push((i as u32, crate::park::WAKE_COMMAND));
        }
    }
}

pub(crate) fn remove(w: &mut World, id: u32, revision: u32) -> Option<()> {
    let i = w
        .planet_ground
        .as_ref()?
        .meshes
        .iter()
        .position(|m| m.id == id && m.revision == revision)?;
    wake_covered(w, Some(i), None);
    w.planet_ground.as_mut()?.meshes.remove(i);
    Some(())
}

pub(crate) fn upload(w: &mut World, records: &[Command]) -> Option<usize> {
    w.planet.as_ref()?;
    if w.terrain.is_some() {
        return None;
    }
    let g = w.planet_ground.as_mut()?;
    let h = records.first()?;
    let [x, y, z, mat, nv, nt] = h.f;
    let count = |v: Real, max: usize| {
        (v >= 0.0 && v <= max as Real && v == v.floor()).then_some(v as usize)
    };
    let material = count(mat, MAX_MATERIALS - 1)? as u8;
    let (nv, nt) = (count(nv, MAX_VERTICES)?, count(nt, MAX_TRIANGLES)?);
    let split = 1 + nv.div_ceil(2);
    let end = split + nt.div_ceil(2);
    let payload = records.get(..end)?;
    let old = g.meshes.iter().position(|m| m.id == h.a);
    if old.is_some_and(|i| g.meshes[i].revision >= h.b)
        || (old.is_none() && g.meshes.len() >= MAX_PATCHES)
    {
        return None;
    }
    let mut local = Vec::with_capacity(nv);
    let mut triangles = Vec::with_capacity(nt);
    for record in &payload[1..split] {
        if record.kind != CMD_MESH_VERTICES {
            return None;
        }
        for v in record.f.chunks_exact(3) {
            if local.len() < nv {
                local.push(Vec3::new(v[0], v[1], v[2]));
            }
        }
    }
    for record in &payload[split..] {
        if record.kind != CMD_MESH_INDICES {
            return None;
        }
        for t in record.f.chunks_exact(3) {
            if triangles.len() < nt {
                triangles.push([
                    count(t[0], nv)? as u32,
                    count(t[1], nv)? as u32,
                    count(t[2], nv)? as u32,
                ]);
            }
        }
    }
    let mesh = PlanetMesh::build(h.a, h.b, material, Vec3::new(x, y, z), local, triangles)?;
    wake_covered(w, old, Some(&mesh));
    let g = w.planet_ground.as_mut()?;
    if let Some(i) = old {
        g.meshes.remove(i);
    }
    g.meshes.push(mesh);
    g.meshes
        .sort_unstable_by_key(|m| (std::cmp::Reverse(m.revision), m.id));
    Some(end)
}
