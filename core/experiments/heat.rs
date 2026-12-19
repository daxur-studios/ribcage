//! Standalone heat lab for ER 035. Not part of the core library: it owns its temperatures and the
//! cold strengths, and writes hot strengths into a live `World` between steps. No ABI, save or hash
//! change. Shared by `tests/heat_trial.rs` and `examples/heat_cost.rs` through `#[path]`.
//!
//! One tick reads every temperature from one snapshot, then applies the sums:
//! - conduction along unbroken beams, the same joules leaving one end as enter the other;
//! - radiation to the sky and exchange with the air, neither carried past what it meets;
//! - power put into a node by the caller.
//!
//! Only nodes on the hot list do work. A beam takes the strength of its hotter end.
#![allow(dead_code)]

use beam_core::real::Real;
use beam_core::world::{World, BEAM_ALIVE, BEAM_BROKEN};

/// Stefan-Boltzmann constant, W/(m²·K⁴).
pub const SIGMA: Real = 5.670374419e-8;
/// A node this close to its surroundings leaves the hot list, kelvin.
const SETTLED: Real = 1.0;

/// Strength left against temperature, straight lines between points. DRAFT numbers: steel and
/// aluminium are the Eurocode 3 and 9 fire tables from memory, carbon fibre a game value. Phase
/// 35.0 checks them against a source.
pub struct Material {
    /// J/(kg·K).
    pub specific_heat: Real,
    /// W/(m·K).
    pub conductivity: Real,
    /// (kelvin, share of cold strength), ascending.
    pub strength: &'static [(Real, Real)],
}

pub const STEEL: Material = Material {
    specific_heat: 490.0,
    conductivity: 45.0,
    strength: &[(673.0, 1.0), (773.0, 0.78), (873.0, 0.47), (973.0, 0.23), (1073.0, 0.11), (1173.0, 0.06), (1273.0, 0.04), (1473.0, 0.0)],
};
pub const ALUMINIUM: Material = Material {
    specific_heat: 900.0,
    conductivity: 170.0,
    strength: &[(293.0, 1.0), (373.0, 0.95), (423.0, 0.91), (473.0, 0.79), (523.0, 0.55), (573.0, 0.31), (623.0, 0.10), (823.0, 0.0)],
};
pub const CARBON: Material = Material { specific_heat: 900.0, conductivity: 5.0, strength: &[(400.0, 1.0), (500.0, 0.5), (700.0, 0.0)] };

impl Material {
    pub fn share(&self, t: Real) -> Real {
        let s = self.strength;
        if t <= s[0].0 {
            return s[0].1;
        }
        for w in s.windows(2) {
            if t < w[1].0 {
                return w[0].1 + (w[1].1 - w[0].1) * (t - w[0].0) / (w[1].0 - w[0].0);
            }
        }
        s[s.len() - 1].1
    }

    /// The temperature where `share` has fallen to `f`.
    pub fn temperature_at(&self, f: Real) -> Real {
        for w in self.strength.windows(2) {
            if w[1].1 <= f && f < w[0].1 {
                return w[0].0 + (w[0].1 - f) / (w[0].1 - w[1].1) * (w[1].0 - w[0].0);
            }
        }
        self.strength[0].0
    }
}

#[derive(Clone, Copy)]
pub struct Surroundings {
    pub air: Real,
    pub sky: Real,
    /// Air exchange, W/(m²·K). 0 is vacuum.
    pub exchange: Real,
    /// Share of black-body radiation given off.
    pub emissivity: Real,
    /// In vacuum nothing cools below this. Colder changes no strength, and letting a parked craft
    /// drift down to 3 K would keep all of it on the hot list for hours.
    pub idle: Real,
}

impl Surroundings {
    pub const EARTH: Surroundings = Surroundings { air: 288.0, sky: 288.0, exchange: 10.0, emissivity: 0.85, idle: 288.0 };
    pub const VACUUM: Surroundings = Surroundings { air: 288.0, sky: 3.0, exchange: 0.0, emissivity: 0.85, idle: 288.0 };
    /// Dense air at 737 K. The exchange rate is a guess, not a measurement of Venus.
    pub const HOT_WORLD: Surroundings = Surroundings { air: 737.0, sky: 737.0, exchange: 100.0, emissivity: 0.85, idle: 288.0 };
    /// No losses at all.
    pub const INSULATED: Surroundings = Surroundings { air: 288.0, sky: 288.0, exchange: 0.0, emissivity: 0.0, idle: 0.0 };
}

pub struct Heat {
    pub temp: Vec<Real>,
    /// J/K per node.
    pub capacity: Vec<Real>,
    /// Outside area per node, m².
    pub area: Vec<Real>,
    /// Watts put into each node by the caller.
    pub power: Vec<Real>,
    /// W/K per beam.
    pub conductance: Vec<Real>,
    material: Vec<&'static Material>,
    cold_yield: Vec<Real>,
    cold_break: Vec<Real>,
    /// Beams at each node, ascending: `beams[first[n]..first[n + 1]]`.
    first: Vec<u32>,
    beams: Vec<u32>,
    /// The hot list, ascending, and the same as a flag per node.
    hot: Vec<u32>,
    is_hot: Vec<bool>,
    joules: Vec<Real>,
    touched: Vec<u32>,
    is_touched: Vec<bool>,
    surroundings: Surroundings,
}

impl Heat {
    /// Every node at `start`, with a node's heat capacity from its mass, and every beam a tube of
    /// `section` m² of one material. Pinned nodes have no mass and take `pinned_mass` kg.
    pub fn new(w: &World, m: &'static Material, section: Real, area: Real, pinned_mass: Real, start: Real, s: Surroundings) -> Heat {
        let (n, b) = (w.pos.len(), w.beam_a.len());
        let mut first = vec![0u32; n + 1];
        for k in 0..b {
            first[w.beam_a[k] as usize + 1] += 1;
            first[w.beam_b[k] as usize + 1] += 1;
        }
        for i in 0..n {
            first[i + 1] += first[i];
        }
        let mut next = first.clone();
        let mut beams = vec![0u32; 2 * b];
        for k in 0..b {
            for e in [w.beam_a[k] as usize, w.beam_b[k] as usize] {
                beams[next[e] as usize] = k as u32;
                next[e] += 1;
            }
        }
        let mass = |i: usize| if w.inv_mass[i] > 0.0 { 1.0 / w.inv_mass[i] } else { pinned_mass };
        let mut h = Heat {
            temp: vec![start; n],
            capacity: (0..n).map(|i| mass(i) * m.specific_heat).collect(),
            area: vec![area; n],
            power: vec![0.0; n],
            conductance: (0..b).map(|k| m.conductivity * section / w.rest0[k]).collect(),
            material: vec![m; b],
            cold_yield: w.yield_strain.clone(),
            cold_break: w.break_strain.clone(),
            first,
            beams,
            hot: Vec::new(),
            is_hot: vec![false; n],
            joules: vec![0.0; n],
            touched: Vec::new(),
            is_touched: vec![false; n],
            surroundings: s,
        };
        h.wake_all();
        h
    }

    pub fn set_surroundings(&mut self, s: Surroundings) {
        self.surroundings = s;
        self.wake_all();
    }

    /// Call after changing a node's temperature or power by hand.
    pub fn wake_all(&mut self) {
        self.hot.clear();
        for i in 0..self.temp.len() {
            self.is_hot[i] = !self.settled(i);
            if self.is_hot[i] {
                self.hot.push(i as u32);
            }
        }
    }

    /// Sets the watts put into node `i`, waking only that node.
    pub fn set_power(&mut self, i: usize, watts: Real) {
        self.power[i] = watts;
        if watts != 0.0 && !self.is_hot[i] {
            self.is_hot[i] = true;
            self.hot.push(i as u32);
        }
    }

    pub fn hot_count(&self) -> usize {
        self.hot.len()
    }

    /// Joules held above 0 K.
    pub fn total(&self) -> Real {
        self.temp.iter().zip(&self.capacity).map(|(t, c)| t * c).sum()
    }

    fn settled(&self, i: usize) -> bool {
        let s = &self.surroundings;
        if self.power[i] != 0.0 {
            return false;
        }
        if s.exchange > 0.0 {
            (self.temp[i] - s.air).abs() < SETTLED
        } else {
            self.temp[i] < s.idle + SETTLED
        }
    }

    fn touch(&mut self, i: usize) {
        if !self.is_touched[i] {
            self.is_touched[i] = true;
            self.touched.push(i as u32);
        }
    }

    /// Moves heat for `dt` seconds, then writes the strength of every beam at a changed node.
    pub fn tick(&mut self, w: &mut World, dt: Real) {
        if self.hot.is_empty() {
            return;
        }
        let s = self.surroundings;
        let hot = std::mem::take(&mut self.hot);
        for &n in &hot {
            let i = n as usize;
            self.touch(i);
            for at in self.first[i]..self.first[i + 1] {
                let k = self.beams[at as usize] as usize;
                if w.beam_flags[k] & (BEAM_ALIVE | BEAM_BROKEN) != BEAM_ALIVE {
                    continue;
                }
                let j = (if w.beam_a[k] == n { w.beam_b[k] } else { w.beam_a[k] }) as usize;
                if self.is_hot[j] && j < i {
                    continue; // done from the other end
                }
                let q = self.conductance[k] * (self.temp[i] - self.temp[j]) * dt;
                self.joules[i] -= q;
                self.joules[j] += q;
                self.touch(j);
            }
        }
        self.touched.sort_unstable();
        let touched = std::mem::take(&mut self.touched);
        for &n in &touched {
            let i = n as usize;
            let (t, c) = (self.temp[i], self.capacity[i]);
            let mut to = t + (self.joules[i] + self.power[i] * dt) / c;
            if s.exchange > 0.0 {
                let gap = s.air - t;
                to += gap * (s.exchange * self.area[i] * dt / c).min(1.0);
            }
            if s.emissivity > 0.0 {
                let (t2, sky2) = (t * t, s.sky * s.sky);
                // (sky⁴ - t⁴) as gap × rate, so the share closed can be capped at all of it.
                let rate = s.emissivity * SIGMA * self.area[i] * (t2 + sky2) * (t + s.sky);
                to += (s.sky - t) * (rate * dt / c).min(1.0);
            }
            if s.exchange == 0.0 {
                to = to.max(s.idle);
            }
            self.temp[i] = to;
            self.joules[i] = 0.0;
            self.is_touched[i] = false;
        }
        for &n in &touched {
            let i = n as usize;
            self.weaken(w, i);
            self.is_hot[i] = !self.settled(i);
            if self.is_hot[i] {
                self.hot.push(n);
            }
        }
        let mut spare = touched;
        spare.clear();
        self.touched = spare;
    }

    fn weaken(&self, w: &mut World, i: usize) {
        for at in self.first[i]..self.first[i + 1] {
            let k = self.beams[at as usize] as usize;
            let t = self.temp[w.beam_a[k] as usize].max(self.temp[w.beam_b[k] as usize]);
            let share = self.material[k].share(t);
            if share <= 0.0 {
                // Melted. A yield of 0 means "never yields" to the solver, so melting has to be a
                // break. Any strain at all passes this limit, so the ordinary event is sent.
                w.break_strain[k] = -1.0;
            } else if self.cold_yield[k] > 0.0 {
                w.yield_strain[k] = self.cold_yield[k] * share;
            } else {
                w.break_strain[k] = self.cold_break[k] * share;
            }
        }
    }
}
