//! Tank fires (plan 035, phase 35.2b): a tank that is hurt but not burst leaks, a leak may burn,
//! and the flame heats what is near it until the tank runs dry, the structure gives way or a wall
//! gets hot enough to burst the tank.
//!
//! **Off until asked for.** A tank takes part once `CMD_SET_TANK_FIRE` has tagged it. A world with
//! no tag steps and hashes as before ([`Fires::ever`]). Tanks without a tag never leak.
//!
//! **Leak.** A contact or a blast at [`FireSpec::leak_speed`] or faster, or any broken beam of the
//! tank's own, opens one leak at that node. It then loses [`FireSpec::leak_rate`] until it is empty.
//! A craft with an open leak stays awake, because its mass is changing.
//!
//! **Light.** An open leak lights when the hit was at [`FireSpec::spark_speed`] or faster, when a
//! wall reaches [`FireSpec::ignition`], or when a running engine's nozzle is within the flame's
//! reach. Every choice is a limit, never chance. It cannot burn under water, nor in air thinner
//! than [`THIN_AIR`] unless the tank holds its own oxidiser.
//!
//! **Burn.** The flame heats every node within [`FireSpec::reach`] of its centre, most at the
//! middle. The centre stands above the leak in air and at the leak in vacuum. Pieces that fall
//! away take their share of the flame with them, so a thinning craft does not get a hotter fire.
//!
//! **The fuel soaks up heat** with its wall, so a full tank warms more slowly than an empty one.
//!
//! **Cook-off.** A tank holding fuel whose wall reaches [`FireSpec::cook_off`] fails by the
//! explosive tank's path ([`crate::explode`]), leaking or not. A tank with no explosive tag cannot.
//!
//! **When.** [`tick`] runs with the heat tick, just before it, on one thread in tank order.

use crate::event::{Event, EVENT_TANK_FIRE_OUT, EVENT_TANK_LEAK, EVENT_TANK_LIT};
use crate::heat::{EXCHANGE_DENSITY, HEAT_EVERY};
use crate::real::Real;
use crate::world::{World, NODE_FROZEN};

/// Share of sea-level air density below which fuel with no oxidiser of its own cannot burn.
pub const THIN_AIR: Real = 0.1;
/// No leak, in [`Fires::leak`].
pub const NO_LEAK: u32 = u32::MAX;
/// Wake reason: a parked craft's tank is losing fuel.
pub const WAKE_LEAK: u32 = 17;

/// How one tank leaks and burns.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FireSpec {
    /// m/s: a hit this fast opens a leak.
    pub leak_speed: Real,
    /// m/s: a hit this fast also lights it.
    pub spark_speed: Real,
    /// kg/s lost while there is fuel.
    pub leak_rate: Real,
    /// J that land on the craft per kg burned. The rest of the fuel's heat goes into the air.
    pub heat: Real,
    /// K: a wall this hot lights a leak.
    pub ignition: Real,
    /// K: a wall this hot bursts a tank that still holds fuel.
    pub cook_off: Real,
    /// Burns with no air.
    pub own_oxidiser: bool,
    /// m: how far from its centre the flame heats.
    pub reach: Real,
    /// m: how far above the leak the flame's centre stands in full air.
    pub rise: Real,
    /// J/(kg·K) of the fuel.
    pub specific_heat: Real,
    /// The mixing share of a cook-off: 0 bursts, above 0 blasts.
    pub cook_mix: Real,
}

/// Every tank's fire state. Arrays are empty until `ever`, then one entry per tank tagged so far.
#[derive(Clone, Debug, Default)]
pub struct Fires {
    /// A tank has been tagged: hashed from then.
    pub ever: bool,
    pub spec: Vec<Option<FireSpec>>,
    /// Place in the tank's node list that the fuel leaves from, or [`NO_LEAK`].
    pub leak: Vec<u32>,
    pub lit: Vec<bool>,
    /// A spark waiting for the next tick, which decides whether the leak can burn.
    pub sparked: Vec<bool>,
    /// kg lost through the leak, and the part of it that burned.
    pub lost: Vec<Real>,
    pub burned: Vec<Real>,
    /// The largest sum of flame weights so far (module docs, Burn).
    pub full: Vec<Real>,
}

impl Fires {
    fn grow(&mut self, n: usize) {
        if self.spec.len() < n {
            self.spec.resize(n, None);
            self.leak.resize(n, NO_LEAK);
            self.lit.resize(n, false);
            self.sparked.resize(n, false);
            self.lost.resize(n, 0.0);
            self.burned.resize(n, 0.0);
            self.full.resize(n, 0.0);
        }
    }

    fn spec_of(&self, t: u32) -> Option<FireSpec> {
        self.spec.get(t as usize).copied().flatten()
    }
}

impl World {
    /// `CMD_SET_TANK_FIRE`: tags tank `tank`, or with `None` clears its tag and any leak.
    pub fn set_tank_fire(&mut self, tank: u32, spec: Option<FireSpec>) -> bool {
        let t = tank as usize;
        if t >= self.fuel.capacity.len() || self.tank_gone(tank) {
            return false;
        }
        if let Some(s) = &spec {
            let all = [s.leak_speed, s.spark_speed, s.leak_rate, s.heat, s.ignition, s.cook_off, s.reach, s.rise, s.specific_heat, s.cook_mix];
            let fine = all.iter().all(|x| x.is_finite() && *x >= 0.0);
            if !fine || !(s.leak_speed > 0.0) || !(s.ignition > 0.0) || !(s.cook_off > 0.0) || !(s.reach > 0.0) || s.cook_mix > 1.0 {
                return false;
            }
        }
        let f = &mut self.fire;
        f.grow(t + 1);
        f.ever = true;
        f.spec[t] = spec;
        if spec.is_none() {
            f.leak[t] = NO_LEAK;
            f.lit[t] = false;
            f.sparked[t] = false;
            self.fire_soak(tank, 0.0);
        }
        true
    }

    /// `CMD_LEAK_TANK`: opens a leak in a tagged tank holding fuel, at `node` or (`NO_LEAK`) its
    /// first live node, and with `spark` tries to light it.
    pub fn leak_tank(&mut self, tank: u32, node: u32, spark: bool) -> bool {
        let t = tank as usize;
        if self.fire.spec_of(tank).is_none() || self.tank_gone(tank) || !(self.fuel.fuel[t] > 0.0) {
            return false;
        }
        let place = if node == NO_LEAK {
            self.tank_place(t)
        } else {
            self.fuel.nodes[t].iter().position(|&n| n == node).filter(|&k| self.tank_node(t, k).is_some())
        };
        let Some(place) = place else { return false };
        if self.fire_open(tank, self.fuel.nodes[t][place], spark) {
            // The coming step clears its event list first, so the event waits for it.
            self.fuel.staged.push(Event { kind: EVENT_TANK_LEAK, index: tank, step: self.step_count + 1, value: 0.0 });
        }
        true
    }

    fn tank_gone(&self, t: u32) -> bool {
        self.explode.gone.get(t as usize).copied().unwrap_or(false)
    }

    /// The tank's `k`th node if it is still the one that joined.
    fn tank_node(&self, t: usize, k: usize) -> Option<usize> {
        let n = *self.fuel.nodes[t].get(k)?;
        (self.node_alive(n) && self.node_gen[n as usize] == self.fuel.node_gen[t][k]).then_some(n as usize)
    }

    fn tank_place(&self, t: usize) -> Option<usize> {
        (0..self.fuel.nodes[t].len()).find(|&k| self.tank_node(t, k).is_some())
    }

    /// During a step: node `i` of tank `t` was hit at `speed`, m/s.
    pub(crate) fn fire_hit(&mut self, t: u32, i: u32, speed: Real) {
        let Some(s) = self.fire.spec_of(t) else { return };
        if speed >= s.leak_speed && self.fire_open(t, i, speed >= s.spark_speed) {
            self.events.push(Event { kind: EVENT_TANK_LEAK, index: t, step: self.step_count + 1, value: speed });
        }
    }

    /// During a step: a beam of tank `t`'s own broke at node `i`.
    pub(crate) fn fire_tear(&mut self, t: u32, i: u32) {
        if self.fire_open(t, i, false) {
            self.events.push(Event { kind: EVENT_TANK_LEAK, index: t, step: self.step_count + 1, value: 0.0 });
        }
    }

    /// Opens tank `t`'s leak at its node `i`, and keeps a spark for the next tick. Returns whether
    /// this opened it: a tank has one leak.
    fn fire_open(&mut self, t: u32, i: u32, spark: bool) -> bool {
        let u = t as usize;
        if self.fire.spec_of(t).is_none() || self.tank_gone(t) || !(self.fuel.fuel[u] > 0.0) {
            return false;
        }
        let new = self.fire.leak[u] == NO_LEAK;
        if new {
            let Some(place) = self.fuel.nodes[u].iter().position(|&n| n == i) else { return false };
            self.fire.leak[u] = place as u32;
        }
        self.fire.sparked[u] |= spark;
        new
    }

    /// Shares `per_kelvin` J/K of fuel over tank `t`'s nodes.
    fn fire_soak(&mut self, t: u32, per_kelvin: Real) {
        if !self.heat.ever {
            return;
        }
        let t = t as usize;
        for k in 0..self.fuel.nodes[t].len() {
            if let Some(n) = self.tank_node(t, k) {
                self.heat.soak[n] = self.fuel.share[t][k] * per_kelvin;
            }
        }
    }

    /// Whether a running engine's nozzle is within `reach` of node `n`.
    fn fire_engine_near(&self, n: usize, reach: Real) -> bool {
        (0..self.thr_tail.len()).any(|k| {
            let d = self.pos[self.thr_tail[k] as usize] - self.pos[n];
            self.thr_throttle[k] > 0.0 && d.dot(d) <= reach * reach && self.thruster_nodes_live(k)
        })
    }
}

/// One tick, on the steps that have one (module docs). `done` is the step being taken.
pub(crate) fn tick(w: &mut World, done: u64) {
    if !w.fire.ever || done % HEAT_EVERY != 0 {
        return;
    }
    let dt = HEAT_EVERY as Real * crate::STEP_SECONDS;
    if w.heat.ever {
        w.heat_ready();
    }
    for t in 0..w.fire.spec.len() {
        let Some(s) = w.fire.spec[t] else { continue };
        let tank = t as u32;
        let fuel = w.fuel.fuel[t];
        if !(fuel > 0.0) || w.tank_gone(tank) {
            w.fire_soak(tank, 0.0);
            fire_out(w, t, done);
            continue;
        }
        w.fire_soak(tank, fuel * s.specific_heat);
        let mut wall: Real = 0.0;
        for k in 0..w.fuel.nodes[t].len() {
            if let Some(n) = w.tank_node(t, k) {
                let kelvin = w.temperature(n as u32);
                if kelvin > wall {
                    wall = kelvin;
                }
            }
        }
        if w.heat.ever && wall >= s.cook_off {
            w.explode_tank(tank, s.cook_mix);
        }
        if w.fire.leak[t] == NO_LEAK {
            continue;
        }
        // The node it leaked from may be gone; the tank is still open.
        let place = w.tank_node(t, w.fire.leak[t] as usize).map(|_| w.fire.leak[t] as usize).or_else(|| w.tank_place(t));
        let Some(place) = place else {
            fire_out(w, t, done);
            continue;
        };
        w.fire.leak[t] = place as u32;
        let n = w.fuel.nodes[t][place] as usize;
        if w.node_flags[n] & (NODE_FROZEN | crate::pack::NODE_PACKED) != 0 {
            continue; // frozen or packed: the leak waits with its craft
        }

        let thick = w.air.density(crate::planet::altitude(&w.planet, w.pos[n])) / EXCHANGE_DENSITY;
        let can = !w.heat_under_water(n) && (s.own_oxidiser || thick >= THIN_AIR);
        let sparked = std::mem::take(&mut w.fire.sparked[t]);
        if !can {
            fire_out(w, t, done);
        } else if !w.fire.lit[t] && (sparked || (w.heat.ever && wall >= s.ignition) || w.fire_engine_near(n, s.reach)) {
            w.fire.lit[t] = true;
            w.events.push(Event { kind: EVENT_TANK_LIT, index: tank, step: done, value: wall });
        }

        let want = s.leak_rate * dt;
        let out = if want < fuel { want } else { fuel };
        w.set_fuel(tank, if want < fuel { fuel - out } else { 0.0 });
        w.fire.lost[t] += out;
        if w.park.ever {
            w.park.pending.push((n as u32, WAKE_LEAK));
        }
        if w.fire.lit[t] {
            w.fire.burned[t] += out;
            burn(w, t, n, &s, out * s.heat, thick);
        }
        if want >= fuel {
            fire_out(w, t, done);
        }
    }
}

fn fire_out(w: &mut World, t: usize, done: u64) {
    if std::mem::take(&mut w.fire.lit[t]) {
        w.events.push(Event { kind: EVENT_TANK_FIRE_OUT, index: t as u32, step: done, value: w.fuel.fuel[t] });
    }
}

/// Puts `joules` of tank `t`'s flame into what is near its leak at node `n`.
fn burn(w: &mut World, t: usize, n: usize, s: &FireSpec, joules: Real, thick: Real) {
    if !w.heat.on {
        return;
    }
    let up = crate::planet::up_at(&w.planet, w.pos[n]);
    let centre = w.pos[n] + up * (s.rise * if thick < 1.0 { thick } else { 1.0 });
    let mut near: Vec<(usize, Real)> = Vec::new();
    let mut sum = 0.0;
    for i in 0..w.pos.len() {
        if w.heat.capacity[i] <= 0.0 || w.node_flags[i] & (NODE_FROZEN | crate::pack::NODE_PACKED) != 0 {
            continue;
        }
        let d = w.pos[i] - centre;
        let v = 1.0 - d.dot(d) / (s.reach * s.reach);
        if v > 0.0 {
            near.push((i, v));
            sum += v;
        }
    }
    if sum > w.fire.full[t] {
        w.fire.full[t] = sum;
    }
    let share = joules / w.fire.full[t];
    for (i, v) in near {
        w.heat.add_joules(i, share * v);
    }
}
