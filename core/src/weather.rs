//! Optional spatial wind. The clock is the number of completed world steps.
//! No weather grid, per-tick commands or random generator state.
use crate::{
    maths::{sin, TAU},
    planet::{altitude, up_at, Planet},
    real::{Real, Vec3},
    world::World,
};

pub const WAKE_WIND: u32 = 15;
// Gameplay threshold for changes to parked loads, in Pa. Active craft
// always receive the actual flow, however small.
const REST_PRESSURE: Real = 1.;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Breeze {
    pub east: Real,
    pub north: Real,
    pub shear: Real,
    pub gust: Real,
    pub seed: u32,
    pub origin: Vec3,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Thermal {
    pub base: Vec3,
    pub extent: Real,
    pub rise: Real,
}

/// One local storm moving in the tangent plane at its initial centre.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Vortex {
    pub base: Vec3,
    pub radius: Real,
    pub speed: Real,
    pub east: Real,
    pub north: Real,
    pub start: u64,
}

struct Track {
    storm: Vortex,
    axis: Vec3,
    travel: Vec3,
    centre: Vec3,
}

impl Vortex {
    fn track(self, planet: &Option<Planet>, tick: u64) -> Track {
        let axis = up_at(planet, self.base);
        let east = Vec3::new(0., 0., -1.).cross(axis);
        // At a pole use the prime meridian to fix the local bearing.
        let east = if east.length_squared() < 1e-20 {
            Vec3::new(0., 1., 0.).cross(axis)
        } else {
            east
        };
        let east = east / east.length();
        let travel = east * self.east + axis.cross(east) * self.north;
        let seconds = tick.saturating_sub(self.start) as Real / crate::STEP_HZ as Real;
        Track {
            storm: self,
            axis,
            travel,
            centre: self.base + travel * seconds,
        }
    }
}

impl Track {
    fn velocity(&self, p: Vec3, up: Vec3) -> Vec3 {
        let radius = self.storm.radius;
        let offset = p - self.centre;
        let height = offset.dot(self.axis);
        let radial = offset - self.axis * height;
        let r2 = radial.length_squared();
        if r2 >= radius * radius || height.abs() >= 12. * radius || self.axis.dot(up) <= 0. {
            return Vec3::ZERO;
        }
        // Solid rotation inside the eye wall, falling speed beyond it.
        // Scale the original 28 m harbour profile with the storm radius.
        let unit = radius / 28.;
        let r = r2.sqrt();
        let fade = (2. - height.abs() / (6. * radius)).min(1.);
        let v = self.storm.speed * fade * ((radius - r) / (12. * unit)).min(1.);
        let eye = 8. * unit;
        let spin = v * eye / r2.max(eye * eye);
        let lift = 0.7 * v * (1. - r / (17. * unit)).max(0.);
        (radial.cross(self.axis) - radial * 0.32) * spin + self.axis * lift
    }

    // First interval touching the disk, even when both endpoints miss it.
    // Use the original base so rebuilding after a load gives the same tick.
    fn crossing(&self, p: Vec3, up: Vec3, now: u64) -> Option<u64> {
        let offset = p - self.storm.base;
        let height = offset.dot(self.axis);
        let radius = self.storm.radius;
        if height.abs() >= 12. * radius || self.axis.dot(up) <= 0. {
            return None;
        }
        let radial = offset - self.axis * height;
        let speed = self.travel.length();
        let along = self.travel / speed;
        let distance = radial.dot(along);
        let side2 = (radial - along * distance).length_squared();
        if side2 >= radius * radius {
            return None;
        }
        let half = (radius * radius - side2).sqrt();
        let scale = crate::STEP_HZ as Real / speed;
        if distance + half <= 0.
            || (distance + half) * scale <= now.saturating_sub(self.storm.start) as Real
        {
            return None;
        }
        Some(
            self.storm
                .start
                .saturating_add(((distance - half) * scale) as u64),
        )
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Weather {
    pub breeze: Option<Breeze>,
    pub thermal: Option<Thermal>,
    pub vortex: Option<Vortex>,
}

impl Weather {
    pub fn enabled(&self) -> bool {
        self.breeze.is_some() || self.thermal.is_some() || self.vortex.is_some()
    }

    pub(crate) fn shift(&mut self, delta: Vec3) {
        if let Some(b) = &mut self.breeze {
            b.origin = b.origin + delta;
        }
        if let Some(t) = &mut self.thermal {
            t.base = t.base + delta;
        }
        if let Some(v) = &mut self.vortex {
            v.base = v.base + delta;
        }
    }

    pub fn field(self, planet: Option<Planet>, wind: Vec3, tick: u64) -> Field {
        let phase = self.breeze.map_or(0., |b| {
            TAU * ((tick % 480) as Real / 480. + (b.seed % 1024) as Real / 1024.)
        });
        let axis = self.thermal.map_or(Vec3::ZERO, |t| up_at(&planet, t.base));
        Field {
            breeze: self.breeze,
            thermal: self.thermal,
            track: self.vortex.map(|v| v.track(&planet, tick)),
            planet,
            wind,
            phase,
            axis,
        }
    }
}

pub struct Field {
    breeze: Option<Breeze>,
    thermal: Option<Thermal>,
    track: Option<Track>,
    planet: Option<Planet>,
    wind: Vec3,
    phase: Real,
    axis: Vec3,
}

impl Field {
    // A signed column with zero integrated vertical flux on a flat slice.
    // The far hemisphere must not get a second column through the planet.
    fn column(&self, p: Vec3, up: Vec3, t: Thermal) -> Real {
        if self.axis.dot(up) <= 0. {
            return 0.;
        }
        let delta = p - t.base;
        let h = delta.dot(self.axis);
        if h <= 0. || h >= 180. {
            return 0.;
        }
        let r = (delta - self.axis * h).length_squared() / (t.extent * t.extent);
        if r >= 1. {
            return 0.;
        }
        let fade = (h / 10.).min(1.) * ((180. - h) / 80.).min(1.);
        t.rise * fade * (1. - r) * (1. - r) * (1. - 4. * r)
    }

    pub fn velocity(&self, p: Vec3) -> Vec3 {
        self.sample(p, None)
    }

    // A cylinder unwraps to the same flat field in (east, height, axial)
    // metres. Only the east coordinate repeats. Uniform wind stays local.
    fn sample(&self, p: Vec3, circumference: Option<Real>) -> Vec3 {
        let up = up_at(&self.planet, p);
        let mut v = self.wind;
        if let Some(b) = self.breeze {
            let fixed = p - self.planet.map_or(b.origin, |body| body.centre);
            let h = self.planet.map_or(fixed.y, |_| altitude(&self.planet, p));
            let east = Vec3::new(0., 0., -1.).cross(up);
            // Fade the tangent field at the poles instead of choosing an
            // arbitrary east there. No longitude cut or floating clock.
            let east = east / east.length().max(0.001);
            let north = up.cross(east);
            let shear = 1. + b.shear * (h / 100.).clamp(0., 1.);
            let gust = if b.gust == 0. {
                0.
            } else {
                // Fit whole wavelengths around the wall so both sides agree.
                let k = circumference.map_or(0.031, |c| (0.031 * c / TAU).round() * TAU / c);
                let along = (fixed.x * k + fixed.z * 0.017) % TAU;
                b.gust * sin(along - self.phase)
            };
            v = v + (east * b.east + north * b.north) * (shear * (1. + gust));
        }
        if let Some(mut t) = self.thermal {
            if let Some(c) = circumference {
                t.base.x += ((p.x - t.base.x) / c).round() * c;
            }
            v = v + up * self.column(p, up, t);
        }
        if let Some(track) = &self.track {
            v = v + track.velocity(p, up);
        }
        v
    }
}

/// Wall coordinates for a rotating local patch. Positive bearing is a
/// right-handed turn about the positive axis from the downward ray.
#[derive(Clone, Copy)]
pub struct Cylinder {
    pub radius: Real,
    pub bearing: Real,
    pub along_x: bool,
}

impl Cylinder {
    pub(crate) fn axis(self) -> Vec3 {
        if self.along_x { Vec3::new(1., 0., 0.) } else { Vec3::new(0., 0., 1.) }
    }

    pub(crate) fn angle(self, radial: Vec3) -> Real {
        self.bearing + crate::maths::atan2(if self.along_x { -radial.z } else { radial.x }, -radial.y)
    }

    pub(crate) fn field(self, world: &World, pivot: Vec3) -> impl Fn(Vec3) -> Vec3 {
        let wind = world.air.wind;
        let field = world.weather.field(None, Vec3::ZERO, world.step_count);
        let axis = self.axis();
        move |p| {
            let d: Vec3 = p - pivot;
            let axial = d.dot(axis);
            let radial = d - axis * axial;
            let r = radial.length();
            if r == 0. {
                return wind;
            }
            let outward = radial / r;
            let east = axis.cross(outward);
            let angle = self.angle(radial);
            let wall = Vec3::new(self.radius * angle, self.radius - r, axial);
            let v = field.sample(wall, Some(TAU * self.radius));
            // At the spin axis there is no unique wall normal.
            wind + (east * v.x - outward * v.y + axis * v.z) * (r / self.radius * 1000.).min(1.)
        }
    }
}

impl World {
    pub fn wind_field(&self) -> Field {
        self.weather
            .field(self.planet, self.air.wind, self.step_count)
    }

    // Upper bound the variation over the *whole* gust cycle. Cheap enough
    // to check during the existing active force pass. A threatening gust
    // keeps the craft active even during a lull, so sleepers need no timer.
    pub(crate) fn gust_can_move(&self, rho: Real, velocity: Vec3) -> bool {
        let Some(b) = self.weather.breeze else {
            return false;
        };
        if b.gust == 0. {
            return false;
        }
        let speed = (b.east * b.east + b.north * b.north).sqrt() * (1. + b.shear.max(0.));
        let swing = 2. * speed * b.gust;
        rho * (velocity.length() + swing) * swing >= REST_PRESSURE
    }

    // Forecast once per track or new rest. Pop due nodes in a stable order
    // before parking propagates wakes. No wind probes on the intervening ticks.
    pub(crate) fn vortex_wakes(&mut self) {
        let Some(v) = self.weather.vortex else { return };
        if !self.park.on || self.air.rho0 == 0. || v.speed == 0. || (v.east == 0. && v.north == 0.)
        {
            return;
        }
        if self.park.wake_all != 0 {
            self.park.crossings = None;
            return;
        }
        let now = self.step_count;
        if self.park.crossings.is_none() {
            let track = v.track(&self.planet, now);
            if track.travel.length_squared() == 0. {
                return;
            }
            // Bound the change even if a background gust peaks just as the
            // vortex arrives. Swirl, inflow and lift together are below 1.3 V.
            let ambient = self.air.wind.length()
                + self.weather.thermal.map_or(0., |t| t.rise.abs())
                + self.weather.breeze.map_or(0., |b| {
                    (b.east.abs() + b.north.abs()) * (1. + b.shear.max(0.)) * (1. + b.gust)
                });
            let swing = 1.3 * v.speed;
            let mut due = Vec::new();
            let el = &self.aero_el;
            for e in 0..el.kind.len() {
                let s = el.node_start[e] as usize;
                let nodes = &el.node[s..s + el.node_count[e] as usize];
                if !nodes.iter().any(|&n| self.node_parked(n)) {
                    continue;
                }
                let Some(st) = self.element_state(e) else {
                    continue;
                };
                if self.air.density(st.py) * swing * (ambient + swing) < REST_PRESSURE {
                    continue;
                }
                let up = up_at(&self.planet, st.pos);
                if let Some(tick) = track.crossing(st.pos, up, now) {
                    for &n in nodes {
                        if self.node_parked(n) {
                            due.push((tick, n));
                        }
                    }
                }
            }
            due.sort_unstable_by(|a, b| b.cmp(a));
            due.dedup();
            self.park.crossings = Some(due);
        }
        let due = self.park.crossings.as_mut().unwrap();
        while due.last().is_some_and(|&(t, _)| t <= now) {
            self.park.pending.push((due.pop().unwrap().1, WAKE_WIND));
        }
    }

    // Explicit settings changes inspect parked elements. The normal
    // park pass propagates each request to its connected group before solve.
    pub(crate) fn change_weather(&mut self, next: Weather) {
        if self.weather == next {
            return;
        }
        let before = self.wind_field();
        self.park.crossings = None;
        let changed_breeze = self.weather.breeze != next.breeze;
        self.weather = next;
        if !self.park.on || self.park.wake_all != 0 || self.air.rho0 == 0. {
            return;
        }
        let after = self.wind_field();
        for e in 0..self.aero_el.kind.len() {
            let el = &self.aero_el;
            let start = el.node_start[e] as usize;
            let nodes = &el.node[start..start + el.node_count[e] as usize];
            if !nodes.iter().any(|&n| self.node_parked(n)) {
                continue;
            }
            let Some(st) = self.element_state(e) else {
                continue;
            };
            let rho = self.air.density(st.py);
            let old = before.velocity(st.pos);
            let new = after.velocity(st.pos);
            // Compare both absolute contributions, so repeated small edits
            // cannot walk a parked craft into a large wind unnoticed.
            let delta = (old - self.air.wind)
                .length()
                .max((new - self.air.wind).length());
            let pressure = rho * delta * (self.air.wind.length() + delta);
            if (old != new && pressure >= REST_PRESSURE)
                || ((changed_breeze || old != new) && self.gust_can_move(rho, new))
            {
                for &n in nodes {
                    if self.node_parked(n) {
                        self.park.pending.push((n, WAKE_WIND));
                    }
                }
            }
        }
    }
}
