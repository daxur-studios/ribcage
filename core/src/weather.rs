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

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Weather {
    pub breeze: Option<Breeze>,
    pub thermal: Option<Thermal>,
}

impl Weather {
    pub fn enabled(&self) -> bool {
        self.breeze.is_some() || self.thermal.is_some()
    }

    pub(crate) fn shift(&mut self, delta: Vec3) {
        if let Some(b) = &mut self.breeze {
            b.origin = b.origin + delta;
        }
        if let Some(t) = &mut self.thermal {
            t.base = t.base + delta;
        }
    }

    pub fn field(self, planet: Option<Planet>, wind: Vec3, tick: u64) -> Field {
        let phase = self.breeze.map_or(0., |b| {
            TAU * ((tick % 480) as Real / 480. + (b.seed % 1024) as Real / 1024.)
        });
        let axis = self.thermal.map_or(Vec3::ZERO, |t| up_at(&planet, t.base));
        Field {
            weather: self,
            planet,
            wind,
            phase,
            axis,
        }
    }
}

pub struct Field {
    weather: Weather,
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
        let up = up_at(&self.planet, p);
        let mut v = self.wind;
        if let Some(b) = self.weather.breeze {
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
                let along = (fixed.x * 0.031 + fixed.z * 0.017) % TAU;
                b.gust * sin(along - self.phase)
            };
            v = v + (east * b.east + north * b.north) * (shear * (1. + gust));
        }
        if let Some(t) = self.weather.thermal {
            v = v + up * self.column(p, up, t);
        }
        v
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

    // Only explicit settings changes inspect parked elements. The normal
    // park pass propagates each request to its connected group before solve.
    pub(crate) fn change_weather(&mut self, next: Weather) {
        if self.weather == next {
            return;
        }
        let before = self.wind_field();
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
