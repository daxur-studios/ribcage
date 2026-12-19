//! Standalone small tank fire for ER 035, on the heat lab. Not part of the core library: it reads
//! the engine's impact table and break events, and acts only through `set_fuel` and `explode_tank`.
//!
//! A tank that is hurt but not burst leaks. A leak may light. A flame heats what is near it until
//! the tank runs dry, or until a wall gets hot enough to burst the tank. Every choice is a limit,
//! never chance. The caller declares `mod heat` beside this module.
#![allow(dead_code)]

use crate::heat::{Heat, Surroundings};
use beam_core::event::{EVENT_BREAK, EVENT_IMPACT};
use beam_core::real::{Real, Vec3};
use beam_core::world::{World, BEAM_ALIVE, BEAM_BROKEN};

#[derive(Clone, Copy)]
pub struct FireSpec {
    /// A hit on the tank at this speed opens a leak, m/s. So does any broken beam of its own.
    pub leak_speed: Real,
    /// A hit this fast also lights it, m/s.
    pub spark_speed: Real,
    /// kg/s while there is fuel.
    pub leak_rate: Real,
    /// J per kg burned.
    pub fuel_heat: Real,
    /// Share of that heat that lands on the craft. The rest goes into the air.
    pub landed: Real,
    /// J/(kg·K) of the fuel itself.
    pub fuel_specific_heat: Real,
    /// A wall this hot lights a leak, K.
    pub ignition: Real,
    /// A wall this hot bursts a tank that still holds fuel, K.
    pub cook_off: Real,
    /// The share of the fuel that mixes when it cooks off: 0 bursts, above 0 blasts.
    pub cook_mix: Real,
    /// Holds its own oxidiser, so it burns without air.
    pub own_oxidiser: bool,
    /// The flame heats nodes within this distance of its centre, m.
    pub reach: Real,
    /// In air the flame's centre stands this far above the leak, m.
    pub rise: Real,
}

impl FireSpec {
    /// DRAFT numbers: kerosene's heat, and game values for the rest.
    pub const KEROSENE: FireSpec = FireSpec {
        leak_speed: 3.0,
        spark_speed: 4.5,
        leak_rate: 0.06,
        fuel_heat: 43e6,
        landed: 0.05,
        fuel_specific_heat: 2000.0,
        ignition: 500.0,
        cook_off: 900.0,
        cook_mix: 0.0,
        own_oxidiser: false,
        reach: 1.2,
        rise: 1.1,
    };
}

pub struct TankFire {
    pub spec: FireSpec,
    pub tank: u32,
    /// The node the fuel leaves from.
    pub leak: Option<u32>,
    pub lit: bool,
    /// A spark waiting for the next heat tick, which decides whether the leak can light.
    sparked: bool,
    /// A wall passed the cook-off limit and the tank was told to burst.
    pub cooked: bool,
    /// kg lost so far, and the part of it that burned.
    pub leaked: Real,
    pub burned: Real,
    /// Heat capacity of each tank node with no fuel, J/K.
    dry: Vec<Real>,
    /// The flame's summed weights when it lit. Pieces that fall away take their share of the flame
    /// off the craft instead of passing it to the rest.
    full: Real,
    heated: Vec<u32>,
    weight: Vec<(u32, Real)>,
}

impl TankFire {
    /// Splits the tank nodes' heat capacity into metal and fuel. `specific_heat` is the metal's.
    pub fn new(w: &World, h: &mut Heat, tank: u32, specific_heat: Real, spec: FireSpec) -> TankFire {
        let dry = w.fuel.base[tank as usize].iter().map(|m| m * specific_heat).collect();
        let f = TankFire {
            spec, tank, leak: None, lit: false, sparked: false, cooked: false, leaked: 0.0, burned: 0.0, dry,
            full: 0.0, heated: Vec::new(), weight: Vec::new(),
        };
        f.soak(w, h);
        f
    }

    /// Fuel holds heat with its wall: draining keeps the temperature and shrinks the capacity.
    fn soak(&self, w: &World, h: &mut Heat) {
        let t = self.tank as usize;
        for (k, &n) in w.fuel.nodes[t].iter().enumerate() {
            h.capacity[n as usize] = self.dry[k] + w.fuel.share[t][k] * w.fuel.fuel[t] * self.spec.fuel_specific_heat;
        }
    }

    /// Call after every step: opens and lights a leak from that step's hits and breaks.
    pub fn watch(&mut self, w: &World) {
        let nodes = &w.fuel.nodes[self.tank as usize];
        for e in &w.events {
            let (at, spark) = match e.kind {
                EVENT_IMPACT => {
                    let hit = &w.hooks.impacts[e.index as usize];
                    let Some(&n) = nodes.iter().find(|&&n| n == hit.node_a || n == hit.node_b) else { continue };
                    if hit.speed < self.spec.leak_speed {
                        continue;
                    }
                    (n, hit.speed >= self.spec.spark_speed)
                }
                EVENT_BREAK => {
                    let (a, b) = (w.beam_a[e.index as usize], w.beam_b[e.index as usize]);
                    if !nodes.contains(&a) || !nodes.contains(&b) {
                        continue;
                    }
                    (a, false)
                }
                _ => continue,
            };
            let at = *self.leak.get_or_insert(at);
            debug_assert!(nodes.contains(&at));
            self.sparked |= spark;
        }
    }

    /// Something outside lights the leak, such as an engine beside it.
    pub fn light(&mut self) {
        self.sparked = self.leak.is_some();
    }

    /// One heat tick: drains the leak, sets the flame's heat on the nodes, and checks the walls.
    /// Call just before `Heat::tick` with the same `dt`.
    pub fn tick(&mut self, w: &mut World, h: &mut Heat, s: &Surroundings, dt: Real) {
        for n in self.heated.drain(..) {
            h.set_power(n as usize, 0.0);
        }
        let t = self.tank as usize;
        let burst = w.explode.gone.get(t).copied().unwrap_or(false);
        let fuel = w.fuel.fuel[t];
        let Some(leak) = self.leak.filter(|_| !burst && fuel > 0.0) else {
            self.lit = false;
            return;
        };
        let wall = w.fuel.nodes[t].iter().map(|&n| h.temp[n as usize]).fold(0.0, Real::max);
        self.lit |= self.sparked || wall >= self.spec.ignition;
        self.sparked = false;
        // With no air nothing burns, whatever sparked.
        self.lit &= self.spec.own_oxidiser || s.exchange > 0.0;
        let out = (self.spec.leak_rate * dt).min(fuel);
        w.set_fuel(self.tank, if out == fuel { 0.0 } else { fuel - out });
        self.leaked += out;
        self.soak(w, h);
        if self.lit {
            self.burned += out;
            let rise = if s.exchange > 0.0 { self.spec.rise } else { 0.0 };
            let centre = w.pos[leak as usize] + Vec3::new(0.0, rise, 0.0);
            self.weight.clear();
            let mut sum = 0.0;
            for i in 0..w.pos.len() {
                let d = w.pos[i] - centre;
                let v = 1.0 - d.dot(d) / (self.spec.reach * self.spec.reach);
                if v > 0.0 && w.inv_mass[i] > 0.0 {
                    self.weight.push((i as u32, v));
                    sum += v;
                }
            }
            self.full = self.full.max(sum);
            let watts = out * self.spec.fuel_heat * self.spec.landed / dt;
            for &(n, v) in &self.weight {
                h.set_power(n as usize, watts * v / self.full);
                self.heated.push(n);
            }
        }
        if wall >= self.spec.cook_off && !self.cooked {
            self.cooked = w.explode_tank(self.tank, self.spec.cook_mix);
        }
    }
}

/// Pieces of the craft still joined by whole beams, as each node's lowest joined node.
pub fn pieces(w: &World) -> Vec<u32> {
    let mut root: Vec<u32> = (0..w.pos.len() as u32).collect();
    loop {
        let mut changed = false;
        for k in 0..w.beam_a.len() {
            if w.beam_flags[k] & (BEAM_ALIVE | BEAM_BROKEN) != BEAM_ALIVE {
                continue;
            }
            let (a, b) = (w.beam_a[k] as usize, w.beam_b[k] as usize);
            let low = root[a].min(root[b]);
            changed |= root[a] != low || root[b] != low;
            root[a] = low;
            root[b] = low;
        }
        if !changed {
            return root;
        }
    }
}
