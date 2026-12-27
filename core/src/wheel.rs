//! Wheel contact (plan 014, phase 14.3).
//!
//! A wheel is a rigid body whose two hub nodes (the axle) ride it. Its `radius` is the rolling
//! radius, rim included. The body meets the ground as a true circle in the wheel plane, not as
//! the polygon its rim nodes make, so a 24-node ring rolls without the polygon's bump
//! (`R · (1 − cos(π / n))`, 3.4 mm for the 24-node ring of radius 0.4 m). The rim nodes still
//! collide with other craft but stop touching the ground ([`crate::contact::find_contacts`]).
//!
//! **Geometry.** With the axle unit vector `a`, the centre `c` (the hubs' midpoint) and the ground
//! normal `n` under the wheel, `u = n − a (n · a)` is the part of the normal in the wheel plane
//! and `ul = |u|`; the circle's lowest point along `n` is `P = c − R · u / ul`. A wheel lying flat
//! (`ul` under [`FLAT_EPS`]) has no circle to roll on and makes no contact. The circle's depth
//! below the plane does not depend on the spin, so a turning wheel gives the same depth, and the
//! contact point is a point of the body ([`crate::solver::Endpoint::Riding`]), found afresh at
//! every substep from the pose after the beams and joints.
//!
//! **Contact finding** (once per step, like every ground contact): the plane and material under
//! the wheel's lowest point at the step's start, when the point is nearer than the hub's travel
//! plus the rim's travel in one step plus the skin.
//!
//! **Push.** The one ground push of [`crate::solver::push_ground_contact_rec`], on hard ground
//! (rock) with its split recovery and on soft ground with its XPBD spring and damper, where the
//! footprint is `π · max(patch, MIN_FOOTPRINT_RADIUS)²`. One contact per wheel per substep, solved
//! in the ground pass after the beam midpoints.
//!
//! **Tyre slip.** The contact point's slip over the substep (its displacement from the substep's
//! start, across the normal) splits into `f`, the rolling direction `a × n`, and `l`, the lateral
//! direction. Each is taken back by `grip · slip / weight` (`grip` in `[0, 1]`, one for full static
//! grip, less for a softer tyre that creeps in proportion to the load on it), and the two together
//! are capped at the Coulomb limit `μ · Δλ_n`, scaled down in the same ratio when over it. So the
//! friction rises linearly with slip to its peak and is flat after it: sticking inside the limit,
//! sliding at `μ N` beyond, along the slip.
//!
//! **Rolling resistance.** Once per substep a drag `crr · Δλ_n` along `f` on the hub, against the
//! hub's travel over the substep (never more than takes that travel to zero), a force of
//! `crr · N` through the hub. No torque about the hub, so a coasting wheel loses speed at
//! `crr · g` and keeps rolling.
//!
//! **Brake.** The rotor hold already there: a rotor at rate zero with a torque cap (phase 5.5)
//! locks the wheel to its mount, and the contact then slides at `μ N`. Nothing here.
//!
//! **Stamp.** A soft contact stamps the deform grid at the contact point as every soft contact
//! does ([`wheel_stamps`]), from the normal impulse over the step.
//!
//! Only `+ − × ÷` and `sqrt`, ascending order throughout, so the result is the same on every
//! thread count.

use crate::body::NO_BODY;
use crate::island::Island;
use crate::real::{Real, Vec3};
use crate::planet::gravity_at;
use crate::solver::{apply_correction, push_ground_contact_moving, push_ground_contact_rec, Endpoint, Mass, Pose, Soil};
use crate::terrain::{Ground, Stamp};
use crate::world::World;
use crate::STEP_SECONDS;

/// A wheel whose axle is this near the ground normal (`|n − a (n · a)|`) lies flat: no contact.
pub const FLAT_EPS: Real = 1.0e-3;

/// A wheel's settings, as the island carries them.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct WheelSpec {
    /// Rolling radius in metres, rim included.
    pub radius: Real,
    /// Footprint radius on soft ground in metres (zero: the ground's minimum footprint).
    pub patch: Real,
    /// Rolling resistance coefficient (dimensionless), `F = crr · N`.
    pub crr: Real,
    /// Grip along the rolling direction and across it, each in `[0, 1]`.
    pub grip_long: Real,
    pub grip_lat: Real,
}

impl World {
    /// Number of wheels (never removed, so an index is stable).
    pub fn wheel_count(&self) -> u32 {
        self.wheel_nodes.len() as u32
    }

    /// Both hub nodes are the live nodes the wheel was made on.
    pub fn wheel_live(&self, w: usize) -> bool {
        (0..2).all(|k| {
            let i = self.wheel_nodes[w][k];
            self.node_alive(i) && self.node_gen[i as usize] == self.wheel_gen[w][k]
        })
    }

    /// A wheel's settings.
    pub fn wheel_spec(&self, w: usize) -> WheelSpec {
        self.wheel_spec[w]
    }

    /// Adds a wheel on the hub nodes `a` and `b` (the axle). Returns its index, or `None` and
    /// changes nothing when a node is not live, the two are the same node or the same place,
    /// they do not ride one rigid body, `radius` is not above zero, `patch` or `crr` is negative,
    /// a grip is outside `[0, 1]`, or any number is not finite.
    #[allow(clippy::too_many_arguments)]
    pub fn add_wheel(
        &mut self,
        a: u32,
        b: u32,
        radius: Real,
        patch: Real,
        crr: Real,
        grip_long: Real,
        grip_lat: Real,
    ) -> Option<u32> {
        let n = self.node_count();
        if a >= n || b >= n || a == b || !self.node_alive(a) || !self.node_alive(b) {
            return None;
        }
        let body = self.node_body[a as usize];
        if body == NO_BODY || body != self.node_body[b as usize] {
            return None;
        }
        let nums = [radius, patch, crr, grip_long, grip_lat];
        if !nums.iter().all(|x| x.is_finite()) {
            return None;
        }
        if !(radius > 0.0) || patch < 0.0 || crr < 0.0 {
            return None;
        }
        if !((0.0..=1.0).contains(&grip_long) && (0.0..=1.0).contains(&grip_lat)) {
            return None;
        }
        if !((self.pos[b as usize] - self.pos[a as usize]).length() > 0.0) {
            return None;
        }
        self.wheel_nodes.push([a, b]);
        self.wheel_gen.push([self.node_gen[a as usize], self.node_gen[b as usize]]);
        self.wheel_spec.push(WheelSpec { radius, patch, crr, grip_long, grip_lat });
        Some(self.wheel_nodes.len() as u32 - 1)
    }
}

/// The wheel's circle against a ground normal: the centre, the lowest point, the rolling
/// direction `f` and the lateral direction `l`, from the hubs' places. `None` for a wheel with no
/// axle length or lying flat.
pub fn wheel_frame(pa: Vec3, pb: Vec3, radius: Real, n: Vec3) -> Option<(Vec3, Vec3, Vec3, Vec3)> {
    let axle = pb - pa;
    let al = axle.length();
    #[allow(clippy::neg_cmp_op_on_partial_ord)] // also true for NaN
    if !(al > 0.0) {
        return None;
    }
    let a = axle / al;
    let u = n - a * n.dot(a);
    let ul = u.length();
    #[allow(clippy::neg_cmp_op_on_partial_ord)]
    if !(ul > FLAT_EPS) {
        return None;
    }
    let c = (pa + pb) * 0.5;
    let p = c - u * (radius / ul);
    let f = a.cross(n) / ul;
    let l = n.cross(f);
    Some((c, p, f, l))
}

/// Lists the wheels that may touch the ground this step ([`Island::wheel_contact`]), in ascending
/// wheel order, with the plane and material under the lowest point. Read from the hubs' places at
/// the step's start (the island's packed positions, current for riders at a step's start).
pub fn find_wheel_contacts(isl: &mut Island, ground: crate::terrain::Ground) {
    find_wheel_contacts_with_waves(isl, ground, &[], 0);
}

/// [`find_wheel_contacts`] with optional active ground waves. When `waves` is empty, `wheel_vel`
/// stays empty and zero extra work is done.
pub fn find_wheel_contacts_with_waves(
    isl: &mut Island,
    ground: crate::terrain::Ground,
    waves: &[crate::ground_wave::GroundWave],
    step: u64,
) {
    let mut site = crate::terrain_mesh::Site::from(ground);
    isl.wheel_contact.clear();
    isl.wheel_normal.clear();
    isl.wheel_offset.clear();
    isl.wheel_material.clear();
    isl.wheel_vel.clear();
    let has_waves = !waves.is_empty();
    let dt = STEP_SECONDS;
    for k in 0..isl.wheel_world.len() {
        let [ia, ib] = isl.wheel_ends[k];
        let (ba, bb) = (isl.node_body[ia as usize], isl.node_body[ib as usize]);
        if ba == NO_BODY || ba != bb {
            continue;
        }
        let spec = isl.wheel_spec[k];
        let (pa, pb) = (isl.pos[ia as usize], isl.pos[ib as usize]);
        let c = (pa + pb) * 0.5;
        if let Some(s) = &mut site {
            let b = ba as usize;
            let v = isl.body_vel[b].length() + isl.body_omega[b].length() * spec.radius;
            let margin = v * dt + 0.5 * gravity_at(&isl.planet, c).length() * dt * dt + crate::contact::CONTACT_SKIN;
            s.visit(pa, pb, spec.radius, margin, true, |plane, _| {
                isl.wheel_contact.push(k as u32);
                isl.wheel_normal.push(plane.normal);
                isl.wheel_offset.push(plane.offset);
                isl.wheel_material.push(crate::terrain::ROCK);
                if has_waves {
                    isl.wheel_vel.push(Vec3::ZERO);
                }
            });
            if s.inside(c, spec.radius) { continue; }
        }
        // The plane under the centre first, for the direction to the lowest point; then the plane
        // under that point, which is the one the wheel rolls on.
        let first = ground.surface_at(c);
        let Some((_, p, _, _)) = wheel_frame(pa, pb, spec.radius, first.plane.normal) else {
            continue;
        };
        let surface = ground.surface_at(p);
        if site.as_ref().is_some_and(|s| s.wheel_covered(p, surface.plane)) { continue; }
        let plane = surface.plane;
        let (g_disp, gv) = if has_waves {
            crate::ground_wave::sample_waves_motion(waves, p, step)
        } else {
            (Vec3::ZERO, Vec3::ZERO)
        };
        let offset = if has_waves { plane.offset + plane.normal.dot(g_disp) } else { plane.offset };
        let gap = if has_waves { plane.normal.dot(p) - offset } else { plane.distance(p) };
        let b = ba as usize;
        let v = isl.body_vel[b].length() + isl.body_omega[b].length() * spec.radius;
        let g_margin = if has_waves { gv.length() * dt } else { 0.0 };
        let margin = v * dt + g_margin + 0.5 * gravity_at(&isl.planet, p).length() * dt * dt + crate::contact::CONTACT_SKIN;
        if gap < margin {
            isl.wheel_contact.push(k as u32);
            isl.wheel_normal.push(plane.normal);
            isl.wheel_offset.push(offset);
            isl.wheel_material.push(surface.material);
            if has_waves {
                isl.wheel_vel.push(gv);
            }
        }
    }
}

/// Per packed body: it carries a wheel. A node riding such a body takes no ground contact
/// ([`crate::contact::find_contacts`]); the wheel's circle does that instead.
pub fn wheel_bodies(isl: &Island) -> Vec<bool> {
    let mut on = vec![false; isl.body_world.len()];
    for k in 0..isl.wheel_world.len() {
        let [ia, ib] = isl.wheel_ends[k];
        let ba = isl.node_body[ia as usize];
        if ba != NO_BODY && ba == isl.node_body[ib as usize] {
            on[ba as usize] = true;
        }
    }
    on
}

/// What one wheel contact did in one substep, for the island's impulse sum.
#[derive(Clone, Copy, Debug, Default)]
pub struct WheelOut {
    /// The normal push `Δλ_n` less the old overlap it only removed.
    pub push: Real,
}

/// One wheel contact in one substep (the ground pass's last step before craft contacts): the push
/// of the circle's lowest point from the pose after the beams and joints, tyre friction, rolling
/// resistance. `soil` and `mu` are the ground's under the contact. Returns the normal impulse
/// pushed this substep, `(Δλ_n − recovered) / h`. A wheel whose hubs no longer ride one body, or
/// that lies flat, does nothing.
#[allow(clippy::too_many_arguments)]
pub fn solve_wheel_contact(
    s: &mut Pose,
    start: &mut Pose,
    pred: &mut Pose,
    m: &Mass,
    ends: [u32; 2],
    spec: &WheelSpec,
    normal: Vec3,
    offset: Real,
    soil: Soil,
    mu: Real,
    h: Real,
) -> Real {
    let (ea, eb) = (m.end(ends[0]), m.end(ends[1]));
    let (Endpoint::Riding(body, _), Endpoint::Riding(other, _)) = (ea, eb) else {
        return 0.0;
    };
    if body != other {
        return 0.0;
    }
    let (pa, pb) = (ea.place(m, s.pos, s.centre, s.rot), eb.place(m, s.pos, s.centre, s.rot));
    let Some((c, p, f, l)) = wheel_frame(pa, pb, spec.radius, normal) else {
        return 0.0;
    };
    // The lowest point as a point of the body, in the body frame from its centre.
    let bi = body as usize;
    let local = s.rot[bi].inv_rotate(p - s.centre[bi]);
    let end = Endpoint::Riding(body, local);
    // The hub as a point of the body, and its place at the substep's start, for rolling
    // resistance (read again after the push and the friction, below).
    let hub_end = Endpoint::Riding(body, s.rot[bi].inv_rotate(c - s.centre[bi]));
    let hub0 = hub_end.place(m, start.pos, start.centre, start.rot);
    let (dl_n, _, rec) = push_ground_contact_rec(
        s,
        start,
        pred,
        m,
        end,
        spec.patch,
        normal,
        offset - spec.patch,
        soil,
        h,
    );
    if dl_n == 0.0 {
        return 0.0;
    }
    // Tyre slip: the point's displacement over the substep, across the normal. Recovery moved the
    // start pose of a body, which is not slip, so the start place is read again.
    let moved = end.place(m, s.pos, s.centre, s.rot) - end.place(m, start.pos, start.centre, start.rot);
    let slip = moved - normal * normal.dot(moved);
    let (sf, sl) = (slip.dot(f), slip.dot(l));
    let wf = Endpoint::Fixed.weight(m, s.rot, f) + end.weight(m, s.rot, f);
    let wl = Endpoint::Fixed.weight(m, s.rot, l) + end.weight(m, s.rot, l);
    let cf = if wf > 0.0 { spec.grip_long * sf / wf } else { 0.0 };
    let cl = if wl > 0.0 { spec.grip_lat * sl / wl } else { 0.0 };
    let limit = mu * dl_n;
    let total = (cf * cf + cl * cl).sqrt();
    let scale = if total > limit { limit / total } else { 1.0 };
    let (cf, cl) = (cf * scale, cl * scale);
    if cf != 0.0 {
        apply_correction(s, m, Endpoint::Fixed, end, f, -cf);
    }
    if cl != 0.0 {
        apply_correction(s, m, Endpoint::Fixed, end, l, -cl);
    }
    // Rolling resistance on the hub, against its travel along `f` over the substep.
    if spec.crr > 0.0 {
        let now = hub_end.place(m, s.pos, s.centre, s.rot);
        let travel = (now - hub0).dot(f);
        let w = Endpoint::Fixed.weight(m, s.rot, f) + hub_end.weight(m, s.rot, f);
        if travel != 0.0 && w > 0.0 {
            let want = spec.crr * dl_n;
            let most = if travel < 0.0 { -travel } else { travel } / w;
            let drag = if want < most { want } else { most };
            // The kernel moves the end by `+dir * dl * w`: against the travel is `-sign * drag`.
            let dl = if travel < 0.0 { drag } else { -drag };
            apply_correction(s, m, Endpoint::Fixed, hub_end, f, dl);
        }
    }
    (dl_n - rec) / h
}

/// [`solve_wheel_contact`] against a moving ground surface (`prev_offset` -> `offset` over substep
/// `h`, with surface velocity `ground_vel` in m/s). Normal push uses [`push_ground_contact_moving`]
/// (exact relative velocity in both hard-ground fresh overlap and soft-soil damping), while tyre
/// slip and rolling resistance subtract `ground_vel · h` so the tyre tracks the moving surface
/// without double-counting suspension damping.
#[allow(clippy::too_many_arguments)]
pub fn solve_wheel_contact_moving(
    s: &mut Pose,
    start: &mut Pose,
    pred: &mut Pose,
    m: &Mass,
    ends: [u32; 2],
    spec: &WheelSpec,
    normal: Vec3,
    offset: Real,
    prev_offset: Real,
    ground_vel: Vec3,
    soil: Soil,
    mu: Real,
    h: Real,
) -> Real {
    let (ea, eb) = (m.end(ends[0]), m.end(ends[1]));
    let (Endpoint::Riding(body, _), Endpoint::Riding(other, _)) = (ea, eb) else {
        return 0.0;
    };
    if body != other {
        return 0.0;
    }
    let (pa, pb) = (ea.place(m, s.pos, s.centre, s.rot), eb.place(m, s.pos, s.centre, s.rot));
    let Some((c, p, f, l)) = wheel_frame(pa, pb, spec.radius, normal) else {
        return 0.0;
    };
    let bi = body as usize;
    let local = s.rot[bi].inv_rotate(p - s.centre[bi]);
    let end = Endpoint::Riding(body, local);
    let hub_end = Endpoint::Riding(body, s.rot[bi].inv_rotate(c - s.centre[bi]));
    let hub0 = hub_end.place(m, start.pos, start.centre, start.rot);
    let (dl_n, _, rec) = push_ground_contact_moving(
        s,
        start,
        pred,
        m,
        end,
        spec.patch,
        normal,
        offset - spec.patch,
        prev_offset - spec.patch,
        soil,
        h,
        None,
    );
    if dl_n == 0.0 {
        return 0.0;
    }
    let g_step = ground_vel * h;
    let moved = end.place(m, s.pos, s.centre, s.rot) - end.place(m, start.pos, start.centre, start.rot) - g_step;
    let slip = moved - normal * normal.dot(moved);
    let (sf, sl) = (slip.dot(f), slip.dot(l));
    let wf = Endpoint::Fixed.weight(m, s.rot, f) + end.weight(m, s.rot, f);
    let wl = Endpoint::Fixed.weight(m, s.rot, l) + end.weight(m, s.rot, l);
    let cf = if wf > 0.0 { spec.grip_long * sf / wf } else { 0.0 };
    let cl = if wl > 0.0 { spec.grip_lat * sl / wl } else { 0.0 };
    let limit = mu * dl_n;
    let total = (cf * cf + cl * cl).sqrt();
    let scale = if total > limit { limit / total } else { 1.0 };
    let (cf, cl) = (cf * scale, cl * scale);
    if cf != 0.0 {
        apply_correction(s, m, Endpoint::Fixed, end, f, -cf);
    }
    if cl != 0.0 {
        apply_correction(s, m, Endpoint::Fixed, end, l, -cl);
    }
    if spec.crr > 0.0 {
        let now = hub_end.place(m, s.pos, s.centre, s.rot);
        let travel = ((now - hub0) - g_step).dot(f);
        let w = Endpoint::Fixed.weight(m, s.rot, f) + hub_end.weight(m, s.rot, f);
        if travel != 0.0 && w > 0.0 {
            let want = spec.crr * dl_n;
            let most = if travel < 0.0 { -travel } else { travel } / w;
            let drag = if want < most { want } else { most };
            let dl = if travel < 0.0 { drag } else { -drag };
            apply_correction(s, m, Endpoint::Fixed, hub_end, f, dl);
        }
    }
    (dl_n - rec) / h
}

/// The deform-grid stamps of the island's wheels, one per soft contact that pressed above its
/// ground's bearing, at the wheel's lowest point from the hubs' places after the solve. `pos`
/// reads a packed node's final place (the island's own, or the world's after the merge: the same
/// bits). Ascending wheel order.
pub fn wheel_stamps(isl: &Island, ground: &Ground, pos: &dyn Fn(usize) -> Vec3) -> Vec<Stamp> {
    let mut stamps = Vec::new();
    for c in 0..isl.wheel_contact.len() {
        let k = isl.wheel_contact[c] as usize;
        let spec = isl.wheel_spec[k];
        let [ia, ib] = isl.wheel_ends[k];
        let Some((_, p, _, _)) = wheel_frame(pos(ia as usize), pos(ib as usize), spec.radius, isl.wheel_normal[c]) else {
            continue;
        };
        // `contact_stamp` takes the sphere's centre and radius: the footprint disc sits `patch`
        // above the point, along the local up (phase 20.2).
        let q = crate::planet::lift(&isl.planet, p, spec.patch);
        if let Some(st) = ground.contact_stamp(isl.wheel_material[c], q, spec.patch, isl.wheel_jn[c]) {
            stamps.push(st);
        }
    }
    stamps
}
