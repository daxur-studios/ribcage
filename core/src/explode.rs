//! Exploding tanks (plan 022, phase 22.3): a fuelled tank that fails bursts or blasts.
//!
//! A tank ([`crate::fuel`]) is **tagged explosive** by `CMD_SET_TANK_EXPLOSIVE` with its
//! propellant's TNT equivalence (kg of TNT per kg of fuel at full mixing), its rupture speed, its
//! mixing curve, its skin (the areal mass a blast pushes, kg/m²) and the share of its own beams
//! that tears it. An untagged tank never fails here; a world with no tag steps and hashes as
//! before.
//!
//! **Rupture.** A tagged tank ruptures in a step when one of these happens, each giving a speed:
//! - a contact (ground, a beam on the ground, or another craft) on one of its nodes takes load
//!   while closing at least its rupture speed; the speed is the fastest such closing speed;
//! - a blast's front first reaches one of its nodes with an impulse per area `I` such that
//!   `I / skin` is at least its rupture speed; the speed is `I / skin`;
//! - the step breaks one of its own beams (both ends on its nodes) and at least its rupture share
//!   of its own live beams are then broken; the speed is the tear speed, the largest speed between
//!   two of its live nodes.
//!
//! **Burst or blast.** A rupture acts at the start of the next step (a chain explosion too). At
//! most [`MAX_PER_STEP`] act in a step, in ascending tank order (the host makes tanks in part
//! order); the rest wait, keeping the fastest speed found. The mixing share is
//! `m = (v − v_lo) / (v_hi − v_lo)`, held to 0..1. A spread `u` in `[0, 1)`, hashed from the step
//! and the tank (no random state), decides: the tank blasts when `u < m`, with a yield of
//! `fuel · tnt · m` kg of TNT, and bursts otherwise. So a slow crash always bursts, a crash at
//! `v_hi` or faster always blasts, and the ones between differ by step and tank, the same on every
//! replay. `CMD_EXPLODE` names a tank and a mixing share and skips the spread: above 0 it blasts.
//!
//! Either way the tank breaks every one of its own beams (an [`EVENT_BREAK`] each), loses its
//! fuel, wakes its nodes and sends one [`EVENT_TANK_RUPTURED`] (`index` the tank, `value` the
//! yield, 0 for a burst). A blast is an ordinary front ([`World::blast`]) at the share-weighted
//! centre of its nodes, out to the law's reach, starting the same step, after the commands'
//! blasts: it pushes what is near and may rupture other tanks for the step after. The tank's own
//! nodes are thrown outward over that step at `I / skin`, the speed its blast gives its wall at
//! their distance (a node's own footprint catches too little of it). A tank that has ruptured
//! never ruptures again.
//!
//! **Hash and save.** The tags, the ruptured tanks and the waiting ruptures are in the save, and
//! in the state hash once a tank has been tagged.

use crate::event::{Event, EVENT_BREAK, EVENT_TANK_RUPTURED};
use crate::hooks::Closing;
use crate::island::{Island, NO_NODE};
use crate::maths::cbrt;
use crate::real::{Real, Vec3};
use crate::segment::NO_SEGMENT;
use crate::world::{World, BEAM_ALIVE, BEAM_BROKEN};

/// The most tanks that burst or blast in one step; the rest wait for the next.
pub const MAX_PER_STEP: usize = 4;
/// A node in no tank, in the lookup.
pub const NO_TANK: u32 = u32::MAX;
/// A waiting rupture with no commanded mixing share.
const NATURAL: Real = -1.0;

/// The explosive tags, the ruptured tanks and the ruptures waiting for their step.
#[derive(Clone, Debug, Default)]
pub struct Explosives {
    /// Set once a tank has been tagged: from then on the step looks for ruptures and the hash
    /// holds this state.
    pub ever: bool,
    /// Per tank, sized to the tank count when one is tagged (a tank made later is untagged until
    /// tagged): whether it is tagged, and its tag.
    pub tagged: Vec<bool>,
    /// kg of TNT per kg of fuel at full mixing.
    pub tnt: Vec<Real>,
    /// The closing speed (m/s) a contact, or `I / skin` a blast, must reach to rupture it.
    pub rupture_speed: Vec<Real>,
    /// The mixing curve: share 0 at or below `mix_lo`, 1 at or above `mix_hi` (m/s).
    pub mix_lo: Vec<Real>,
    pub mix_hi: Vec<Real>,
    /// Areal mass a blast pushes, kg/m² (its wall and the fuel behind it).
    pub skin: Vec<Real>,
    /// The share of its own live beams that, broken, tears it.
    pub rupture_share: Vec<Real>,
    /// Per tank: it has burst or blasted.
    pub gone: Vec<bool>,
    /// Waiting ruptures, by tank ascending, once each: the tank, its speed (m/s) and a commanded
    /// mixing share (below 0 for none).
    pub pending_tank: Vec<u32>,
    pub pending_speed: Vec<Real>,
    pub pending_mix: Vec<Real>,
    /// Node → tank and place in the tank's node list, rebuilt when tanks, their nodes or the node
    /// slots change. Not saved: rebuilt on first use.
    pub(crate) node_tank: Vec<u32>,
    pub(crate) node_place: Vec<u32>,
    pub(crate) built_for: Option<(usize, usize, usize)>,
}

impl Explosives {
    /// The mixing share of tank `t` at speed `v`, 0 to 1.
    pub fn mix(&self, t: usize, v: Real) -> Real {
        let (lo, hi) = (self.mix_lo[t], self.mix_hi[t]);
        let m = (v - lo) / (hi - lo);
        if !(m > 0.0) {
            0.0
        } else if m > 1.0 {
            1.0
        } else {
            m
        }
    }

    /// Whether tank `t` can still rupture.
    fn live(&self, t: u32) -> bool {
        let u = t as usize;
        u < self.tagged.len() && self.tagged[u] && !self.gone[u]
    }

    /// Adds or raises tank `t`'s waiting rupture; a commanded share stays.
    fn note(&mut self, t: u32, speed: Real, mix: Real) {
        match self.pending_tank.binary_search(&t) {
            Ok(k) => {
                if mix >= 0.0 {
                    self.pending_mix[k] = mix;
                }
                if speed > self.pending_speed[k] {
                    self.pending_speed[k] = speed;
                }
            }
            Err(k) => {
                self.pending_tank.insert(k, t);
                self.pending_speed.insert(k, speed);
                self.pending_mix.insert(k, mix);
            }
        }
    }

    /// Tank `t` left the world whole: it cannot rupture, and nothing waits on it.
    pub(crate) fn forget(&mut self, t: u32) {
        if let Some(g) = self.gone.get_mut(t as usize) {
            *g = true;
        }
        if let Ok(k) = self.pending_tank.binary_search(&t) {
            self.pending_tank.remove(k);
            self.pending_speed.remove(k);
            self.pending_mix.remove(k);
        }
    }

    fn grow(&mut self, n: usize) {
        if self.tagged.len() < n {
            self.tagged.resize(n, false);
            self.tnt.resize(n, 0.0);
            self.rupture_speed.resize(n, 0.0);
            self.mix_lo.resize(n, 0.0);
            self.mix_hi.resize(n, 0.0);
            self.skin.resize(n, 0.0);
            self.rupture_share.resize(n, 0.0);
            self.gone.resize(n, false);
        }
    }
}

/// The spread for tank `t` in step `step`: a number in `[0, 1)` from a fixed hash.
pub fn spread(step: u64, t: u32) -> Real {
    let mut z = step.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ (t as u64).wrapping_add(0x2545_f491_4f6c_dd1d);
    z = z.wrapping_add(0x9e37_79b9_7f4a_7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^= z >> 31;
    (z >> 11) as Real * (1.0 / (1u64 << 53) as Real)
}

impl World {
    /// `CMD_SET_TANK_EXPLOSIVE`: tags tank `tank` (see the module notes). Refused, and nothing
    /// changed, for an unknown tank or one that has ruptured, a TNT equivalence below 0, a rupture
    /// speed or skin not above 0, a mixing curve with `mix_lo` below 0 or `mix_hi` not above it, a
    /// rupture share outside `(0, 1]`, or any of them not finite.
    pub fn set_tank_explosive(&mut self, tank: u32, tnt: Real, rupture_speed: Real, mix_lo: Real, mix_hi: Real, skin: Real, share: Real) -> bool {
        let t = tank as usize;
        if t >= self.fuel.capacity.len() || self.explode.gone.get(t).copied().unwrap_or(false) {
            return false;
        }
        let fin = [tnt, rupture_speed, mix_lo, mix_hi, skin, share].iter().all(|x| x.is_finite());
        if !fin || tnt < 0.0 || !(rupture_speed > 0.0) || mix_lo < 0.0 || !(mix_hi > mix_lo) || !(skin > 0.0) || !(share > 0.0 && share <= 1.0) {
            return false;
        }
        let e = &mut self.explode;
        e.grow(t + 1);
        e.ever = true;
        e.tagged[t] = true;
        e.tnt[t] = tnt;
        e.rupture_speed[t] = rupture_speed;
        e.mix_lo[t] = mix_lo;
        e.mix_hi[t] = mix_hi;
        e.skin[t] = skin;
        e.rupture_share[t] = share;
        true
    }

    /// `CMD_SET_TANK_EXPLOSIVE` with `b = 0`: tank `tank` is no longer explosive, and a rupture it
    /// has waiting is dropped. Refused for an unknown tank or one that has ruptured.
    pub fn clear_tank_explosive(&mut self, tank: u32) -> bool {
        let t = tank as usize;
        if t >= self.fuel.capacity.len() || self.explode.gone.get(t).copied().unwrap_or(false) {
            return false;
        }
        let e = &mut self.explode;
        if t < e.tagged.len() {
            e.tagged[t] = false;
        }
        if let Ok(k) = e.pending_tank.binary_search(&tank) {
            e.pending_tank.remove(k);
            e.pending_speed.remove(k);
            e.pending_mix.remove(k);
        }
        true
    }

    /// `CMD_EXPLODE`: tank `tank` fails at the start of the coming step with mixing share `mix`
    /// (0 bursts, above 0 blasts with `fuel · tnt · mix`), within the step's cap like any rupture.
    /// Refused for a tank that is not tagged or has ruptured, or a share outside `0..=1`.
    pub fn explode_tank(&mut self, tank: u32, mix: Real) -> bool {
        if !self.explode.live(tank) || !(mix.is_finite() && (0.0..=1.0).contains(&mix)) {
            return false;
        }
        self.explode.note(tank, 0.0, mix);
        true
    }

    /// Makes the node → tank lookup current.
    pub(crate) fn explode_lookup(&mut self) {
        let nodes: usize = self.fuel.nodes.iter().map(|ns| ns.len()).sum();
        let key = (self.fuel.capacity.len(), nodes, self.pos.len());
        if self.explode.built_for == Some(key) {
            return;
        }
        let e = &mut self.explode;
        e.node_tank.clear();
        e.node_tank.resize(self.pos.len(), NO_TANK);
        e.node_place.clear();
        e.node_place.resize(self.pos.len(), 0);
        for (t, ns) in self.fuel.nodes.iter().enumerate() {
            for (k, &n) in ns.iter().enumerate() {
                if (n as usize) < e.node_tank.len() {
                    e.node_tank[n as usize] = t as u32;
                    e.node_place[n as usize] = k as u32;
                }
            }
        }
        e.built_for = Some(key);
    }

    /// The tank node `i` is in, as it joined (same generation), or [`NO_TANK`].
    pub(crate) fn tank_of(&self, i: u32) -> u32 {
        let e = &self.explode;
        let u = i as usize;
        let Some(&t) = e.node_tank.get(u) else { return NO_TANK };
        if t == NO_TANK || !self.node_alive(i) {
            return NO_TANK;
        }
        let k = e.node_place[u] as usize;
        if self.fuel.node_gen[t as usize].get(k) != Some(&self.node_gen[u]) {
            return NO_TANK;
        }
        t
    }

    /// The tagged tank node `i` is in that can still rupture, or [`NO_TANK`].
    fn live_tank_of(&self, i: u32) -> u32 {
        let t = self.tank_of(i);
        if t != NO_TANK && self.explode.live(t) { t } else { NO_TANK }
    }

    /// A blast's front first reached node `i` with `impulse` per area (Pa·s): its tank ruptures
    /// if `impulse / skin` reaches its rupture speed. Called by the front.
    pub(crate) fn explode_blast_hit(&mut self, i: u32, impulse: Real) {
        let t = self.live_tank_of(i);
        if t == NO_TANK {
            return;
        }
        let v = impulse / self.explode.skin[t as usize];
        self.fire_hit(t, i, v);
        if v >= self.explode.rupture_speed[t as usize] {
            self.explode.note(t, v, NATURAL);
        }
    }

    /// The start of a step, before the blast fronts move: the waiting ruptures act, at most
    /// [`MAX_PER_STEP`] of them in ascending tank order.
    pub(crate) fn explode_begin_step(&mut self) {
        if !self.explode.ever {
            return;
        }
        self.explode_lookup();
        if self.explode.pending_tank.is_empty() {
            return;
        }
        let n = self.explode.pending_tank.len().min(MAX_PER_STEP);
        let tanks: Vec<u32> = self.explode.pending_tank.drain(..n).collect();
        let speeds: Vec<Real> = self.explode.pending_speed.drain(..n).collect();
        let mixes: Vec<Real> = self.explode.pending_mix.drain(..n).collect();
        let now = self.step_count + 1;
        for k in 0..n {
            self.tank_fail(tanks[k], speeds[k], mixes[k], now);
        }
    }

    /// Tank `t` bursts or blasts in step `now`.
    fn tank_fail(&mut self, t: u32, speed: Real, forced: Real, now: u64) {
        if !self.explode.live(t) {
            return;
        }
        let u = t as usize;
        let e = &self.explode;
        let (mix, blasts) = if forced >= 0.0 {
            (forced, forced > 0.0)
        } else {
            let m = e.mix(u, speed);
            (m, spread(now, t) < m)
        };
        let fuel = self.fuel.fuel[u];
        let yield_kg = if blasts { fuel * e.tnt[u] * mix } else { 0.0 };
        // Its live nodes, the share-weighted centre and the vessel of its first.
        let mut nodes: Vec<u32> = Vec::new();
        let (mut sum, mut wsum) = (Vec3::ZERO, 0.0);
        for k in 0..self.fuel.nodes[u].len() {
            let i = self.fuel.nodes[u][k];
            if !self.node_alive(i) || self.node_gen[i as usize] != self.fuel.node_gen[u][k] {
                continue;
            }
            nodes.push(i);
            let s = self.fuel.share[u][k];
            sum = sum + self.pos[i as usize] * s;
            wsum += s;
        }
        // Its own beams break, in ascending order.
        let mut broke = false;
        for k in 0..self.rest.len() {
            if self.beam_flags[k] & BEAM_ALIVE == 0 || self.beam_flags[k] & BEAM_BROKEN != 0 {
                continue;
            }
            if self.tank_of(self.beam_a[k]) != t || self.tank_of(self.beam_b[k]) != t {
                continue;
            }
            self.beam_flags[k] |= BEAM_BROKEN;
            self.last_lambda[k] = 0.0;
            let r0 = self.rest0[k];
            let len = (self.pos[self.beam_b[k] as usize] - self.pos[self.beam_a[k] as usize]).length();
            let value = if r0 > 0.0 { (len - r0) / r0 } else { 0.0 };
            self.events.push(Event { kind: EVENT_BREAK, index: k as u32, step: now, value });
            broke = true;
        }
        if broke {
            self.vessel_structure_changed();
        }
        self.explode.gone[u] = true;
        self.set_fuel(t, 0.0);
        // Its nodes wake, as a blast's would.
        let mut segs: Vec<u32> = Vec::new();
        for &i in &nodes {
            if self.park.ever {
                self.park.pending.push((i, crate::blast::WAKE_BLAST));
            }
            let s = self.node_segment[i as usize];
            if s != NO_SEGMENT {
                segs.push(s);
            }
        }
        segs.sort_unstable();
        segs.dedup();
        if !segs.is_empty() {
            self.blast.wake = crate::blast::merge(&self.blast.wake, &segs);
        }
        self.events.push(Event { kind: EVENT_TANK_RUPTURED, index: t, step: now, value: yield_kg });
        if yield_kg > 0.0 && !nodes.is_empty() {
            let centre = if wsum > 0.0 {
                sum * (1.0 / wsum)
            } else {
                let mut c = Vec3::ZERO;
                for &i in &nodes {
                    c = c + self.pos[i as usize];
                }
                c * (1.0 / nodes.len() as Real)
            };
            let vessel = self.node_vessel(nodes[0]);
            let reach = crate::blast::Z_MAX * cbrt(yield_kg);
            // Its front starts this step (the step's blasts run after this pass), after the
            // commands' fronts.
            let _ = self.blast(centre, yield_kg, reach, vessel);
            // Its own wall is thrown outward at the speed its blast gives a skin at each node's
            // distance, `I / skin`, held to the world's top speed, as forces over this step.
            let skin = self.explode.skin[u];
            for &i in &nodes {
                let n = i as usize;
                let d = self.pos[n] - centre;
                let r = d.length();
                if !(r > 0.0) || self.inv_mass[n] == 0.0 {
                    continue;
                }
                let dv = crate::blast::impulse_per_area(r, yield_kg) / skin;
                let dv = if dv < self.max_speed { dv } else { self.max_speed };
                self.add_env_force(i, d * (dv / (r * self.inv_mass[n] * crate::STEP_SECONDS)));
            }
        }
    }

    /// The tear speed of tank `t`: the largest speed between two of its live nodes.
    fn tear_speed(&self, t: usize) -> Real {
        let live: Vec<usize> = (0..self.fuel.nodes[t].len())
            .filter(|&k| {
                let i = self.fuel.nodes[t][k];
                self.node_alive(i) && self.node_gen[i as usize] == self.fuel.node_gen[t][k]
            })
            .map(|k| self.fuel.nodes[t][k] as usize)
            .collect();
        let mut best: Real = 0.0;
        for a in 0..live.len() {
            for b in a + 1..live.len() {
                let d = self.vel[live[a]] - self.vel[live[b]];
                let s = d.dot(d);
                if s > best {
                    best = s;
                }
            }
        }
        best.sqrt()
    }
}

/// After an island's copy-back, from its contacts' closing speeds at the step's start: each tagged
/// tank with a node on a loaded contact closing at its rupture speed or faster ruptures. No-op in a
/// world with no tag. A tank tagged for fire may leak from the same contacts ([`crate::fire`]).
pub(crate) fn island_contacts(world: &mut World, isl: &Island, closing: &Closing) {
    if !world.explode.ever && !world.fire.ever {
        return;
    }
    world.explode_lookup();
    let w = |p: u32| isl.node_world[p as usize];
    let hit = |world: &mut World, i: u32, speed: Real| {
        let t = world.tank_of(i);
        if t == NO_TANK {
            return;
        }
        world.fire_hit(t, i, speed);
        if world.explode.live(t) && speed >= world.explode.rupture_speed[t as usize] {
            world.explode.note(t, speed, NATURAL);
        }
    };
    for c in 0..isl.contact_node.len() {
        if isl.contact_jn[c] > 0.0 {
            hit(world, w(isl.contact_node[c]), closing.node[c]);
        }
    }
    for c in 0..isl.beam_contact.len() {
        if isl.beam_contact_jn[c] > 0.0 {
            let (a, b) = isl.beam_ends(isl.beam_contact[c] as usize);
            hit(world, w(a), closing.beam[c]);
            hit(world, w(b), closing.beam[c]);
        }
    }
    for c in 0..isl.craft_a.len() {
        if !(isl.craft_jn.get(c).copied().unwrap_or(0.0) > 0.0) {
            continue;
        }
        for side in [isl.craft_a[c], isl.craft_b[c]] {
            hit(world, w(side.0), closing.craft[c]);
            if side.1 != NO_NODE {
                hit(world, w(side.1), closing.craft[c]);
            }
        }
    }
}

/// After the step's beam breaks (the solver's and the break groups'): each tagged tank that lost
/// one of its own beams this step, with its rupture share or more of them now broken, ruptures at
/// its tear speed. One broken beam is enough to make a tank tagged for fire leak. No-op in a world
/// with no tag.
pub(crate) fn after_breaks(world: &mut World) {
    if !world.explode.ever && !world.fire.ever {
        return;
    }
    world.explode_lookup();
    let mut touched: Vec<u32> = Vec::new();
    let mut torn: Vec<(u32, u32)> = Vec::new();
    for e in &world.events {
        if e.kind != EVENT_BREAK || e.index >= world.beam_count() {
            continue;
        }
        let k = e.index as usize;
        let t = world.tank_of(world.beam_a[k]);
        if t != NO_TANK && world.tank_of(world.beam_b[k]) == t {
            torn.push((t, world.beam_a[k]));
            if world.explode.live(t) {
                touched.push(t);
            }
        }
    }
    for (t, i) in torn {
        world.fire_tear(t, i);
    }
    if touched.is_empty() {
        return;
    }
    touched.sort_unstable();
    touched.dedup();
    for t in touched {
        let (mut live, mut broken) = (0u32, 0u32);
        for k in 0..world.rest.len() {
            let f = world.beam_flags[k];
            if f & BEAM_ALIVE == 0 || world.tank_of(world.beam_a[k]) != t || world.tank_of(world.beam_b[k]) != t {
                continue;
            }
            live += 1;
            if f & BEAM_BROKEN != 0 {
                broken += 1;
            }
        }
        if live > 0 && broken as Real >= world.explode.rupture_share[t as usize] * live as Real {
            let v = world.tear_speed(t as usize);
            world.explode.note(t, v, NATURAL);
        }
    }
}
