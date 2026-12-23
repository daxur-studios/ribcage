//! Optional spatial wind. The clock counts world steps plus parked weather ticks.
//! No weather grid, per-tick commands or random generator state.
use crate::{
    maths::{atan2, sin, sin_cos, PI, TAU},
    planet::{altitude, up_at, Planet},
    real::{Real, Vec3},
    world::World,
};

pub const WAKE_WIND: u32 = 15;
// Gameplay threshold for changes to parked loads, in Pa. Active craft
// always receive the actual flow, however small.
pub(crate) const REST_PRESSURE: Real = 1.;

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

/// A storm with constant surface speed and an initial local heading.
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
    orbit: Option<Orbit>,
}

// A single rotation per step, independent of probe count. Both the
// distance along the track and the footprint use the base's radius.
struct Orbit {
    origin: Vec3,
    radius: Real,
    eye: Vec3,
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
        let orbit = planet.and_then(|body| {
            let radius = (self.base - body.centre).length();
            if radius == 0. { return None; }
            let speed = travel.length();
            let eye = if speed > 0. {
                let (s, c) = sin_cos((speed * seconds / radius) % TAU);
                axis * c + (travel / speed) * s
            } else { axis };
            Some(Orbit { origin: body.centre, radius, eye })
        });
        Track {
            orbit,
            storm: self,
            axis,
            travel,
            centre: self.base + travel * seconds,
        }
    }
}

impl Track {
    fn velocity(&self, p: Vec3, up: Vec3, circumference: Option<Real>) -> Vec3 {
        let mut radius = self.storm.radius;
        let (radial, height) = if let Some(o) = &self.orbit {
            // Arc length in the tangent plane at the receiver. A chord
            // outside the footprint rejects distant stations before atan2.
            radius = radius.min(PI * o.radius);
            let chord = up - o.eye;
            if chord.length_squared() >= (radius / o.radius) * (radius / o.radius) {
                return Vec3::ZERO;
            }
            let tangent = chord - up * chord.dot(up);
            let sine = tangent.length();
            let r = o.radius * atan2(sine, o.eye.dot(up));
            if r >= radius { return Vec3::ZERO; }
            let radial = if sine > 0. { tangent * (r / sine) } else { Vec3::ZERO };
            (radial, (p - o.origin).length() - o.radius)
        } else {
            let mut d = p - self.centre;
            if let Some(c) = circumference {
                radius = radius.min(c * 0.5);
                d.x -= (d.x / c).round() * c;
            }
            (Vec3::new(d.x, 0., d.z), d.y)
        };
        let r2 = radial.length_squared();
        if r2 >= radius * radius || height.abs() >= 12. * radius {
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
        (radial.cross(up) - radial * 0.32) * spin + up * lift
    }

    // First interval touching the disk, even when both endpoints miss it.
    // Use the original base so rebuilding after a load gives the same tick.
    fn crossing(&self, p: Vec3, up: Vec3, now: u64, circumference: Option<Real>) -> Option<u64> {
        let speed = self.travel.length();
        let along = self.travel / speed;
        let scale = crate::STEP_HZ as Real / speed;
        let elapsed = now.saturating_sub(self.storm.start) as Real;
        let at = |distance: Real| self.storm.start.saturating_add((distance * scale) as u64);
        if let Some(o) = &self.orbit {
            let radius = self.storm.radius.min(PI * o.radius);
            if ((p - o.origin).length() - o.radius).abs() >= 12. * radius { return None; }
            // On the great circle the dot product with the parked normal
            // is amplitude * cos(phase - closest). Solve for entry and
            // exit. Using sin² - side² keeps metre-wide storms on planets.
            let (s, c) = sin_cos(radius / o.radius);
            let side = up.dot(self.axis.cross(along));
            let disc = s * s - side * side;
            if disc <= 0. { return (c <= 0.).then_some(now); }
            let half = atan2(disc.sqrt(), c);
            let closest = atan2(up.dot(along), up.dot(self.axis));
            let phase = elapsed / scale / o.radius;
            let lap = ((phase - closest - half) / TAU).ceil();
            return Some(at((closest + lap * TAU - half) * o.radius));
        }

        let offset = p - self.storm.base;
        let radius = circumference.map_or(self.storm.radius, |c| self.storm.radius.min(c * 0.5));
        if offset.y.abs() >= 12. * radius { return None; }
        let disk = |x: Real| {
            let radial = Vec3::new(x, 0., offset.z);
            let distance = radial.dot(along);
            let side2 = (radial - along * distance).length_squared();
            if side2 >= radius * radius { return None; }
            let half = (radius * radius - side2).sqrt();
            ((distance + half) * scale > elapsed).then(|| at(distance - half))
        };
        let Some(c) = circumference else { return disk(offset.x) };
        if along.x == 0. {
            return disk(offset.x - (offset.x / c).round() * c);
        }
        // Reflect westbound motion so copies pass in increasing x order.
        // Intersect the future half-line with the strip within one radius
        // of the track. Only the first copy can already have passed.
        let sign = along.x.signum();
        let x = offset.x * sign;
        let dx = along.x.abs();
        let mut lower = elapsed / scale * dx - radius;
        if along.z != 0. {
            lower = lower.max((offset.z * dx * along.z.signum() - radius) / along.z.abs());
        }
        let first = x + ((lower - x) / c).ceil() * c;
        disk(first * sign).or_else(|| disk((first + c) * sign))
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
            track: self.vortex.filter(|v| planet.is_none_or(|body| v.base != body.centre))
                .map(|v| v.track(&planet, tick)),
            planet,
            wind,
            phase,
            wall: None,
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
    wall: Option<Wall>,
    axis: Vec3,
}

impl Field {
    // Conservative support of a local edit in world coordinates. Use
    // the current eye, not the storm's starting point. On a sphere the
    // chord test bounds the lateral distance by one radius at eye height.
    // Add the vertical cutoff (12 radii) and round out for large origins.
    fn touches(&self, bounds: crate::park_air::Bounds) -> bool {
        if let Some(t) = self.thermal {
            let reach = t.extent + 180.;
            if bounds.touches(t.base, reach * reach) { return true; }
        }
        if let Some(track) = &self.track {
            let mut reach = 14. * track.storm.radius;
            let eye = if let Some(o) = &track.orbit {
                reach += 32. * Real::EPSILON * (o.origin.length() + o.radius);
                o.origin + o.eye * o.radius
            } else { track.centre };
            return bounds.touches(eye, reach * reach);
        }
        false
    }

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
        self.over(p, self.wind)
    }

    pub(crate) fn over(&self, p: Vec3, wind: Vec3) -> Vec3 {
        let Some(wall) = self.wall else { return self.sample(p, None, wind) };
        if self.breeze.is_none() && self.thermal.is_none() && self.track.is_none() {
            return wind;
        }
        let (radial, axial) = wall.split(p);
        let r = radial.length();
        if r == 0. { return wind; }
        let outward = radial / r;
        let axis = wall.cylinder.axis();
        let east = axis.cross(outward);
        let radius = wall.cylinder.radius;
        let v = self.sample(wall.point(radial, axial, r), Some(TAU * radius), Vec3::ZERO);
        // At the spin axis there is no unique wall normal.
        wind + (east * v.x + outward * (wall.sign() * v.y) + axis * v.z)
            * (r / radius * 1000.).min(1.)
    }

    // A cylinder unwraps to the same flat field in (east, height, axial)
    // metres. Only the east coordinate repeats. Uniform wind stays local.
    fn sample(&self, p: Vec3, circumference: Option<Real>, mut v: Vec3) -> Vec3 {
        let up = up_at(&self.planet, p);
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
            v = v + track.velocity(p, up, circumference);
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
}

/// Host-supplied wall geometry. Only the sign of height and lift changes
/// on the outside. Bearing and the positive axial coordinate stay fixed.
#[derive(Clone, Copy)]
pub struct Wall {
    pub cylinder: Cylinder,
    pub pivot: Vec3,
    pub outside: bool,
}

impl Wall {
    fn sign(self) -> Real { if self.outside { 1. } else { -1. } }

    fn split(self, p: Vec3) -> (Vec3, Real) {
        let axis = self.cylinder.axis();
        let d = p - self.pivot;
        let axial = d.dot(axis);
        (d - axis * axial, axial)
    }

    fn point(self, radial: Vec3, axial: Real, r: Real) -> Vec3 {
        let radius = self.cylinder.radius;
        Vec3::new(radius * self.cylinder.angle(radial), self.sign() * (r - radius), axial)
    }

    pub fn height(self, p: Vec3) -> Real {
        self.sign() * (self.split(p).0.length() - self.cylinder.radius)
    }
}

impl World {
    pub fn air_height(&self, p: Vec3) -> Real {
        self.cylinder_air.map_or_else(|| altitude(&self.planet, p), |wall| wall.height(p))
    }

    pub(crate) fn weather_tick(&self) -> u64 {
        self.step_count.saturating_add(self.weather_skip)
    }

    /// Probe a given frame without changing the field used for edits.
    pub fn field_on(&self, wall: Option<Wall>) -> Field {
        let mut field = self.weather.field(self.planet, self.air.wind, self.weather_tick());
        field.wall = wall;
        field
    }

    pub fn wind_field(&self) -> Field {
        self.field_on(self.cylinder_air)
    }

    /// After a native frame load, restore the saved patch before editing weather.
    pub fn restore_air_wall(&mut self, wall: Wall) {
        self.cylinder_air = Some(wall);
        self.park.crossings = None;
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
    pub(crate) fn next_vortex_wake(&mut self) -> Option<u64> {
        let v = self.weather.vortex?;
        if self.planet.is_some_and(|body| v.base == body.centre) { return None; }
        if !self.park.on || (self.air.rho0 == 0. && self.regions.is_empty())
            || v.speed == 0. || (v.east == 0. && v.north == 0.)
        {
            return None;
        }
        if self.park.wake_all != 0 {
            self.park.crossings = None;
            return None;
        }
        let now = self.weather_tick();
        if self.park.crossings.is_none() {
            let track = v.track(&self.planet, now);
            if track.travel.length_squared() == 0. {
                return None;
            }
            // Bound the change even if a background gust peaks just as the
            // vortex arrives. Swirl, inflow and lift together are below 1.3 V.
            let ambient = |wind: Vec3| wind.length()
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
                let air = self.background_at(st.pos);
                if air.density(st.py) * swing * (ambient(air.wind) + swing) < REST_PRESSURE {
                    continue;
                }
                let up = up_at(&self.planet, st.pos);
                let (p, circumference) = if let Some(wall) = self.cylinder_air {
                    let (radial, axial) = wall.split(st.pos);
                    let r = radial.length();
                    if r == 0. { continue; }
                    (wall.point(radial, axial, r), Some(TAU * wall.cylinder.radius))
                } else { (st.pos, None) };
                if let Some(tick) = track.crossing(p, up, now, circumference) {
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
        self.park.crossings.as_ref()?.last().map(|&(tick, _)| tick)
    }

    pub(crate) fn vortex_wakes(&mut self) {
        if self.next_vortex_wake().is_none() { return; }
        let now = self.weather_tick();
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
        if !self.park.on || self.park.wake_all != 0 || (self.air.rho0 == 0. && self.regions.is_empty()) {
            return;
        }
        let after = self.wind_field();
        // A breeze is global. Cylinders use periodic wall coordinates
        // rather than these world-space bounds. Keep their exact scan.
        let local = !changed_breeze && self.cylinder_air.is_none();
        for e in self.air_candidates(local, |b| before.touches(b) || after.touches(b)) {
            let el = &self.aero_el;
            let start = el.node_start[e] as usize;
            let nodes = &el.node[start..start + el.node_count[e] as usize];
            if !nodes.iter().any(|&n| self.node_parked(n)) {
                continue;
            }
            let Some(st) = self.element_state(e) else {
                continue;
            };
            let air = self.background_at(st.pos);
            let rho = air.density(st.py);
            let old = before.over(st.pos, air.wind);
            let new = after.over(st.pos, air.wind);
            // Compare both absolute contributions, so repeated small edits
            // cannot walk a parked craft into a large wind unnoticed.
            let delta = (old - air.wind)
                .length()
                .max((new - air.wind).length());
            let pressure = rho * delta * (air.wind.length() + delta);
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
