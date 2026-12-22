//! Fuel (plan 021, phase 21.1): tanks that hold fuel on their nodes, and feeds that burn it.
//!
//! A **tank** is a set of nodes, each with a fixed share of the tank's fuel (the shares are meant
//! to sum to 1; the host's part generator gives them). When a node joins a tank, its mass at that
//! moment is taken as its own mass plus its share of the fuel the tank holds then, so its fuel-free
//! "base" mass is `m − share · fuel`, which must be above zero. From then on the node's mass is
//! `base + share · fuel`, set whenever the tank's fuel changes.
//!
//! A **feed** links one thruster to its tanks, in draw order, with a flow in kg/s at full
//! throttle. Each step, before the sleep and park passes and before thrust (so the step's thrust
//! acts on the mass the step has), [`drain`] takes `throttle · flow · Δt` from the feed's tanks in
//! order. A feed that cannot get all it wants this step burns what is left, its thruster's throttle
//! is scaled to the share it got for this step's thrust, then set to zero after the thrust, and a
//! [`EVENT_FLAMEOUT`] is sent. A thruster with no feed burns nothing and never runs out, as before.
//!
//! **Mass leaves at the local velocity.** A node keeps its velocity when its mass drops, because
//! thrust is already the separate force that pushes the craft. So momentum falls by the mass that
//! left times its velocity, and kinetic energy can only fall. A node riding a rigid body changes
//! only its mass; the body is refreshed once per step after every feed has drawn
//! ([`World::refresh_body`]: mass, centre and inertia again, the same `ω`, and every rider keeps its
//! velocity). The group is never rebuilt, asleep or awake.
//!
//! A world with no tank and no feed steps and hashes exactly as before fuel existed.

use crate::body::NO_BODY;
use crate::event::{Event, EVENT_FLAMEOUT};
use crate::real::Real;
use crate::segment::NO_SEGMENT;
use crate::world::World;

/// The tanks and feeds of a world. Indices are stable: nothing is ever removed.
#[derive(Clone, Debug, Default)]
pub struct Fuel {
    /// Per tank: the most fuel it holds, in kg.
    pub capacity: Vec<Real>,
    /// Per tank: the fuel it holds now, in kg, from 0 to its capacity.
    pub fuel: Vec<Real>,
    /// Per tank: its nodes, in the order they were added.
    pub nodes: Vec<Vec<u32>>,
    /// Per tank and node: the node's generation when it joined. A node deleted since (even if its
    /// slot was reused) is left alone.
    pub node_gen: Vec<Vec<u32>>,
    /// Per tank and node: the node's share of the tank's fuel.
    pub share: Vec<Vec<Real>>,
    /// Per tank and node: the node's mass with no fuel, in kg.
    pub base: Vec<Vec<Real>>,
    /// Per feed: its thruster.
    pub feed_thruster: Vec<u32>,
    /// Per feed: kg/s at full throttle.
    pub feed_flow: Vec<Real>,
    /// Per feed: its tanks, in draw order.
    pub feed_tanks: Vec<Vec<u32>>,
    /// Bodies refreshed in place because a rider's fuel changed, since the world was made. A count
    /// for tests (no group is rebuilt); not hashed.
    pub body_refreshes: u64,
    /// Staged events of decouplers fired since the last step (phase 21.3, [`crate::stage`]),
    /// handed to the coming step, which clears the event list first. Not hashed: the fire's breaks
    /// and push are.
    pub staged: Vec<Event>,
}

impl Fuel {
    pub fn tank_count(&self) -> u32 {
        self.capacity.len() as u32
    }

    pub fn feed_count(&self) -> u32 {
        self.feed_thruster.len() as u32
    }

    /// True once a tank or a feed exists: only then is fuel part of the hash and the step.
    pub fn any(&self) -> bool {
        !self.capacity.is_empty() || !self.feed_thruster.is_empty()
    }
}

impl World {
    /// Adds an empty-noded tank holding `fuel` of at most `capacity` kg; returns its index, or
    /// `None` for a capacity not above zero or a fuel level outside `0..=capacity`.
    pub fn add_tank(&mut self, capacity: Real, fuel: Real) -> Option<u32> {
        if !(capacity.is_finite() && capacity > 0.0 && fuel.is_finite() && (0.0..=capacity).contains(&fuel)) {
            return None;
        }
        let f = &mut self.fuel;
        f.capacity.push(capacity);
        f.fuel.push(fuel);
        f.nodes.push(Vec::new());
        f.node_gen.push(Vec::new());
        f.share.push(Vec::new());
        f.base.push(Vec::new());
        Some(f.tank_count() - 1)
    }

    /// Adds nodes to tank `tank`, each with its share of the fuel. All or nothing: refused for an
    /// unknown tank, a node that is not live, pinned or already in a tank (this one or another), a
    /// node listed twice, a share not above zero or not finite, or a node whose mass is not above
    /// its share of the fuel the tank holds now.
    pub fn add_tank_nodes(&mut self, tank: u32, nodes: &[(u32, Real)]) -> bool {
        let t = tank as usize;
        if t >= self.fuel.capacity.len() || nodes.is_empty() {
            return false;
        }
        let fuel = self.fuel.fuel[t];
        for (k, &(n, share)) in nodes.iter().enumerate() {
            if !self.node_alive(n) || self.inv_mass[n as usize] <= 0.0 || !(share.is_finite() && share > 0.0) {
                return false;
            }
            if nodes[..k].iter().any(|&(m, _)| m == n) || self.node_in_tank(n) {
                return false;
            }
            let base = 1.0 / self.inv_mass[n as usize] - share * fuel;
            if !(base > 0.0) {
                return false;
            }
        }
        for &(n, share) in nodes {
            let base = 1.0 / self.inv_mass[n as usize] - share * fuel;
            let gen = self.node_gen[n as usize];
            let f = &mut self.fuel;
            f.nodes[t].push(n);
            f.node_gen[t].push(gen);
            f.share[t].push(share);
            f.base[t].push(base);
        }
        true
    }

    /// Whether live node `n` is in a tank. A tank's lost node does not count, even when its slot is
    /// `n`'s now.
    fn node_in_tank(&self, n: u32) -> bool {
        let gen = self.node_gen[n as usize];
        let f = &self.fuel;
        f.nodes.iter().zip(&f.node_gen).any(|(ns, gs)| ns.iter().zip(gs).any(|(&m, &g)| m == n && g == gen))
    }

    /// Adds a feed from `tanks` (in draw order) to thruster `thruster` at `flow` kg/s at full
    /// throttle; returns its index. Refused for an unknown thruster or one already fed, no tanks,
    /// an unknown tank, a tank listed twice, or a flow not above zero.
    pub fn add_feed(&mut self, thruster: u32, flow: Real, tanks: &[u32]) -> Option<u32> {
        if thruster >= self.thruster_count() || self.fuel.feed_thruster.contains(&thruster) {
            return None;
        }
        if !(flow.is_finite() && flow > 0.0) || tanks.is_empty() {
            return None;
        }
        for (k, &tk) in tanks.iter().enumerate() {
            if tk >= self.fuel.tank_count() || tanks[..k].contains(&tk) {
                return None;
            }
        }
        let f = &mut self.fuel;
        f.feed_thruster.push(thruster);
        f.feed_flow.push(flow);
        f.feed_tanks.push(tanks.to_vec());
        Some(f.feed_count() - 1)
    }

    /// Sets tank `tank`'s fuel to `fuel` kg at once (a valve, or a refill), and its nodes' masses
    /// with it. Refused for an unknown tank or a level outside `0..=capacity`.
    pub fn set_fuel(&mut self, tank: u32, fuel: Real) -> bool {
        let t = tank as usize;
        if t >= self.fuel.capacity.len() || !(fuel.is_finite() && (0.0..=self.fuel.capacity[t]).contains(&fuel)) {
            return false;
        }
        self.fuel.fuel[t] = fuel;
        let mut changed = vec![false; self.fuel.capacity.len()];
        changed[t] = true;
        self.apply_tank_masses(&changed);
        true
    }

    /// Sets the masses of the nodes of every tank marked in `changed` from its fuel, then
    /// recomputes each segment that holds one once and refreshes each body that carries one once,
    /// both in ascending order.
    fn apply_tank_masses(&mut self, changed: &[bool]) {
        let mut segments: Vec<u32> = Vec::new();
        let mut bodies: Vec<u32> = Vec::new();
        for t in 0..changed.len() {
            if !changed[t] {
                continue;
            }
            let fuel = self.fuel.fuel[t];
            for k in 0..self.fuel.nodes[t].len() {
                let n = self.fuel.nodes[t][k];
                let u = n as usize;
                if !self.node_alive(n) || self.node_gen[u] != self.fuel.node_gen[t][k] {
                    continue;
                }
                let m = self.fuel.base[t][k] + self.fuel.share[t][k] * fuel;
                self.inv_mass[u] = 1.0 / m;
                let s = self.node_segment[u];
                if s != NO_SEGMENT {
                    segments.push(s);
                }
                let b = self.node_body[u];
                if b != NO_BODY {
                    bodies.push(b);
                }
            }
        }
        segments.sort_unstable();
        segments.dedup();
        for s in segments {
            self.recompute_segment_mass(s);
        }
        bodies.sort_unstable();
        bodies.dedup();
        for b in bodies {
            self.refresh_body(b);
            self.fuel.body_refreshes += 1;
        }
    }
}

/// Draws this step's fuel for every feed, in feed order, and sets the tank nodes' masses. Returns
/// the thrusters that flamed out this step: their throttle is already scaled to the share of fuel
/// they got, and the caller sets it to zero once the step's thrust is in. Sends one
/// [`EVENT_FLAMEOUT`] per such thruster (`index` = the thruster, `value` = the share of this step's
/// wanted fuel it got, from 0 to below 1). No-op in a world without feeds.
pub fn drain(world: &mut World, dt: Real, step: u64) -> Vec<u32> {
    if let Some(rows) = &mut world.engine_burns {
        rows.clear();
        rows.resize(world.thr_tail.len(), [0.0; 7]);
    }
    let mut out = Vec::new();
    if world.fuel.feed_thruster.is_empty() {
        return out;
    }
    let mut changed = vec![false; world.fuel.capacity.len()];
    for f in 0..world.fuel.feed_thruster.len() {
        let t = world.fuel.feed_thruster[f] as usize;
        let throttle = world.thr_throttle[t];
        if throttle <= 0.0 || !world.thruster_nodes_live(t) {
            continue;
        }
        let want = throttle * world.fuel.feed_flow[f] * dt;
        let mut drawn: Real = 0.0;
        for k in 0..world.fuel.feed_tanks[f].len() {
            let tk = world.fuel.feed_tanks[f][k] as usize;
            let have = world.fuel.fuel[tk];
            if have <= 0.0 {
                continue;
            }
            let take = have.min(want - drawn);
            world.fuel.fuel[tk] = if take == have { 0.0 } else { have - take };
            drawn += take;
            changed[tk] = true;
            if drawn >= want {
                break;
            }
        }
        if let Some(rows) = &mut world.engine_burns {
            rows[t][6] = drawn;
        }
        if drawn < want {
            let got = drawn / want;
            world.thr_throttle[t] = throttle * got;
            world.events.push(Event { kind: EVENT_FLAMEOUT, index: t as u32, step, value: got });
            out.push(t as u32);
        }
    }
    if changed.iter().any(|&c| c) {
        world.apply_tank_masses(&changed);
    }
    out
}
