//! Air streams (plan 034, phase 34.8): the wind an engine blows, added to whatever air the step
//! already reads. `CMD_SET_STREAM` ties a stream to a thruster once; from then on every step works
//! out its wind from the thrust the thruster delivers, so nothing is sent per step and it is off when
//! the thruster is.
//!
//! **Shape.** Momentum theory: a disc of radius `R` giving thrust `T` in air of density `ρ` adds
//! `v = sqrt((w/2)² + T/(2ρA)) − w/2` to air it already meets at `w`, and twice that once the column
//! has narrowed. The column runs against the push, narrows to 0.7 R in the first radius, and past two
//! radii widens as it slows, which keeps its momentum. Where it lands on ground within four radii it
//! turns into a flow along the ground, full to two radii out and gone by eight. The ground is taken as
//! the plane under the hub, one lookup per stream. With no air (`ρ` = 0) there is no stream.
//!
//! **Who feels it.** Every aero element, through the same read as weather, storms and regional air,
//! except elements whose first node is in the emitting craft's own node range. Streams add up. A
//! stream does not bend in wind, is not blocked by what stands in it, and its receivers do not share
//! a momentum budget.
//!
//! **Parking.** A parked element that a stream can push wakes, and one being pushed does not park.

use crate::aero::{Air, AirField};
use crate::island::NO_NODE;
use crate::real::{Real, Vec3};
use crate::terrain::{ground_of, Plane};
use crate::weather::{REST_PRESSURE, WAKE_WIND};
use crate::world::World;

/// One stream as set: its thruster, disc radius (m), column length (radii) and the emitting craft's
/// nodes, `own_count` of them from `own_first`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stream {
    pub thruster: u32,
    pub radius: Real,
    pub reach: Real,
    pub own_first: u32,
    pub own_count: u32,
}

/// Where a column meets the ground.
#[derive(Clone, Copy)]
struct Landing {
    plane: Plane,
    /// Distance along the column, and the point it reaches.
    along: Real,
    centre: Vec3,
}

/// A stream for one step.
#[derive(Clone, Copy)]
struct Jet {
    hub: Vec3,
    /// The way the air goes.
    dir: Vec3,
    /// Speed added at the disc, m/s.
    speed: Real,
    radius: Real,
    length: Real,
    /// Nothing is felt farther from the hub than this, squared.
    limit2: Real,
    landing: Option<Landing>,
    own_first: u32,
    own_end: u32,
}

impl Jet {
    fn velocity(&self, p: Vec3) -> Vec3 {
        let off = p - self.hub;
        if off.length_squared() > self.limit2 {
            return Vec3::ZERO;
        }
        let r = self.radius;
        let mut out = Vec3::ZERO;
        let s = off.dot(self.dir);
        let above = self.landing.map(|l| l.plane.normal.dot(p) - l.plane.offset);
        if s > 0.0 && s < self.length && self.landing.is_none_or(|l| s < l.along + 0.5) {
            let near = (s / r).min(1.0);
            let mix = 1.0 + (s - 2.0 * r).max(0.0) / (0.5 * self.length);
            let width = r * (1.0 - 0.3 * near) * mix;
            let q2 = (off - self.dir * s).length_squared() / (width * width);
            if q2 < 1.0 {
                // The last half metre above the ground is where it turns.
                let fade = above.map_or(1.0, |h| (h / 0.5).clamp(0.0, 1.0));
                out = self.dir * (self.speed * (1.0 + near) * (1.0 - q2 * q2) / mix * fade);
            }
        }
        let (Some(l), Some(above)) = (self.landing, above) else { return out };
        if l.along >= 4.0 * r || above <= -0.5 {
            return out;
        }
        let d = p - l.centre;
        let d = d - l.plane.normal * d.dot(l.plane.normal);
        let far = d.length();
        let layer = 1.0 + 0.15 * far;
        if far > 0.3 * r && far < 8.0 * r && above < layer {
            let strength = 2.0 * self.speed * (4.0 / 3.0 - l.along / (3.0 * r)).clamp(0.0, 1.0);
            let spread = (2.0 * r / far).min(1.0) * ((8.0 * r - far) / r).min(1.0) * ((far - 0.3 * r) / (0.5 * r)).min(1.0);
            let depth = (2.0 * (1.0 - above.max(0.0) / layer)).min(1.0);
            out = out + d * (strength * spread * depth / far);
        }
        out
    }
}

/// Every stream blowing this step.
#[derive(Clone, Default)]
pub struct Jets(Vec<Jet>);

impl Jets {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// The wind of every stream at `p`, for an element whose first node is `node` (`NO_NODE`: a
    /// probe, which belongs to no craft).
    pub fn velocity(&self, p: Vec3, node: u32) -> Vec3 {
        let mut v = Vec3::ZERO;
        for j in &self.0 {
            if node == NO_NODE || node < j.own_first || node >= j.own_end {
                v = v + j.velocity(p);
            }
        }
        v
    }

    fn reaches(&self, p: Vec3) -> bool {
        self.0.iter().any(|j| (p - j.hub).length_squared() <= j.limit2)
    }
}

/// The step's air with the streams on top.
pub(crate) struct Blown<'a, W: AirField> {
    pub air: &'a W,
    pub jets: &'a Jets,
}

impl<W: AirField> AirField for Blown<'_, W> {
    fn at(&self, p: Vec3, base: Air, node: u32) -> Air {
        let air = self.air.at(p, base, node);
        Air { wind: air.wind + self.jets.velocity(p, node), ..air }
    }
    fn regional(&self) -> bool {
        self.air.regional()
    }
    fn skips_parked(&self) -> bool {
        true
    }
    fn stream(&self, p: Vec3, node: u32) -> Vec3 {
        self.jets.velocity(p, node)
    }
}

/// Whether a stream adding `stream` to make `wind` is worth waking or keeping awake for.
pub(crate) fn pushes(rho: Real, wind: Vec3, stream: Vec3) -> bool {
    let s = stream.length();
    s > 0.0 && rho * s * (wind.length() + s) >= REST_PRESSURE
}

impl World {
    /// Sets thruster `s.thruster`'s stream, replacing any it had. `false`, and nothing changed, for an
    /// unknown thruster, a radius outside 0.05 to 100 m or a reach outside 1 to 40 radii.
    pub fn set_stream(&mut self, s: Stream) -> bool {
        if s.thruster as usize >= self.thr_tail.len()
            || !(0.05..=100.0).contains(&s.radius)
            || !(1.0..=40.0).contains(&s.reach)
            || s.own_first.checked_add(s.own_count).is_none()
        {
            return false;
        }
        match self.streams.binary_search_by_key(&s.thruster, |x| x.thruster) {
            Ok(i) => self.streams[i] = s,
            Err(i) => self.streams.insert(i, s),
        }
        true
    }

    /// Takes thruster `t`'s stream away. `false` for an unknown thruster.
    pub fn clear_stream(&mut self, t: u32) -> bool {
        self.streams.retain(|s| s.thruster != t);
        (t as usize) < self.thr_tail.len()
    }

    /// The streams blowing now, in thruster order, over the air `wind` gives without them. Reads the
    /// throttle, the gimbal and the positions as they stand.
    pub(crate) fn jets(&self, wind: &impl AirField) -> Jets {
        let mut out = Vec::new();
        for s in &self.streams {
            let Some((tail, head, push)) = self.thruster_push(s.thruster as usize) else { continue };
            let thrust = push.length();
            if !(thrust > 0.0) {
                continue;
            }
            let hub = self.pos[head as usize];
            let air = wind.at(hub, self.air, NO_NODE);
            let rho = air.density(self.air_height(hub));
            if !(rho > 0.0) {
                continue;
            }
            let dir = push * (-1.0 / thrust);
            let r = s.radius;
            // The air already going through the disc: the craft's own motion through the wind.
            let own = (self.vel[tail as usize] + self.vel[head as usize]) * 0.5;
            let inflow = (own - air.wind).dot(dir).min(0.0) * -0.5;
            let speed = (inflow * inflow + thrust / (2.0 * rho * crate::maths::PI * r * r)).sqrt() - inflow;
            let length = s.reach * r;
            let landing = ground_of(&self.terrain, &self.planet, &self.planet_ground).and_then(|g| {
                let plane = g.plane_at(hub);
                let fall = -dir.dot(plane.normal);
                let height = plane.normal.dot(hub) - plane.offset;
                if fall <= 0.3 || height < 0.0 {
                    return None;
                }
                let along = height / fall;
                Some(Landing { plane, along, centre: hub + dir * along })
            });
            let limit = length.max(8.0 * r) + 4.0 * r;
            out.push(Jet {
                hub, dir, speed, radius: r, length, limit2: limit * limit, landing,
                own_first: s.own_first, own_end: s.own_first + s.own_count,
            });
        }
        Jets(out)
    }

    /// The streams' own wind at `p` for the upcoming step, for probes and drawing.
    pub fn stream_at(&self, p: Vec3) -> Vec3 {
        if self.streams.is_empty() {
            return Vec3::ZERO;
        }
        let field = self.wind_field();
        self.jets(&|q: Vec3| field.velocity(q)).velocity(p, NO_NODE)
    }

    /// Asks for a wake of every parked element a stream pushes, before the park pass takes requests.
    pub(crate) fn stream_wakes(&mut self, jets: &Jets, wind: &impl AirField) {
        if !self.park.on || self.park.wake_all != 0 {
            return;
        }
        let candidates = self.air_candidates(true, |bounds| {
            jets.0.iter().any(|j| bounds.touches(j.hub, j.limit2))
        });
        let el = &self.aero_el;
        for e in candidates {
            let start = el.node_start[e] as usize;
            let nodes = &el.node[start..start + el.node_count[e] as usize];
            let Some(&first) = nodes.first() else { continue };
            if first >= self.node_count() || !jets.reaches(self.pos[first as usize]) || !nodes.iter().any(|&n| self.node_parked(n)) {
                continue;
            }
            let Some(st) = self.element_state(e) else { continue };
            let air = wind.at(st.pos, self.air, first);
            let stream = jets.velocity(st.pos, first);
            if pushes(air.density(st.py), air.wind + stream, stream) {
                for &n in nodes {
                    if self.node_parked(n) {
                        self.park.pending.push((n, WAKE_WIND));
                    }
                }
            }
        }
    }
}
