//! Heat (plan 035, phases 35.1 and 35.2): one temperature per node that spreads along beams and
//! cools into its surroundings, and beams that weaken, sag and melt.
//!
//! **Off until asked for.** Nothing is stored, hashed or looked at until the first heat command
//! ([`Heat::ever`]). A node takes part once it has a heat capacity and a beam once it has a heat
//! material; everything else neither carries heat nor weakens.
//!
//! **When.** [`tick`] runs at the start of a step, ten times a second ([`HEAT_EVERY`]), before
//! the park and sleep passes, so what it weakens is woken and packed in the same step. The
//! substeps never see it.
//!
//! **Cost follows what is hot.** Only nodes on the hot list move heat. A node leaves the list
//! within [`SETTLED`] kelvin of the temperature its surroundings would hold it at. Every node is
//! looked at once a second ([`SWEEP_TICKS`]), so a cold craft that flies into hot air, or sinks, is
//! picked up without anything having to announce it.
//!
//! **Order.** Flows are read from the temperatures the tick starts with and summed per node, in
//! hot list order; changed nodes and then changed beams are taken in ascending order. One thread,
//! arithmetic and square roots only (and the air's own density curve).
//!
//! **Strength, not stiffness.** A beam's `yield_strain` (its `break_strain` if it never yields) is
//! multiplied by [`Heat::share`] wherever the engine reads it ([`World::hot_yield`],
//! [`World::hot_break`]). The stored cold numbers never change, so a beam that cools gets its
//! strength back, and keeps the stretch it took. A material flagged as [`MATERIAL_KEEPS_LOSS`]
//! does not recover. At a share of zero the beam has melted: it breaks, in a rigid or sleeping
//! craft too.
//!
//! **Space is 288 K here.** The sky fades to [`SPACE`] as the air thins. Real space is 3 K, but
//! nothing here gets stronger or weaker below 288 K, and a craft drifting towards 3 K for hours
//! would never leave the hot list.

use crate::body::NO_BODY;
use crate::event::{Event, EVENT_BREAK, EVENT_MELTED};
use crate::real::Real;
use crate::segment::NO_SEGMENT;
use crate::world::{World, BEAM_ALIVE, BEAM_BROKEN, NODE_ALIVE, NODE_FROZEN};

/// Steps between heat ticks: 10 Hz. A tick at 60 Hz costs six times as much and moves the trial's
/// failure times by less than a tenth of a second.
pub const HEAT_EVERY: u64 = 6;
/// Ticks in which the sweep visits every node once: one second.
pub const SWEEP_TICKS: u64 = 10;
/// Kelvin from its resting temperature at which a node leaves the hot list.
pub const SETTLED: Real = 1.0;
/// What anything in vacuum cools down to, K (module docs).
pub const SPACE: Real = 288.0;
/// Air density the exchange rate is quoted at, kg/m³. It scales with the square root of density.
pub const EXCHANGE_DENSITY: Real = 1.225;
/// Heat taken by water, W/(m²·K): still water round hot metal, no boiling film.
pub const WATER_EXCHANGE: Real = 800.0;
/// Stefan-Boltzmann, W/(m²·K⁴).
const SIGMA: Real = 5.670374419e-8;
/// A beam moves at most this share of its smaller end's heat gap in a tick, so no conductance a
/// host sends can make a temperature swing.
const FLOW_SHARE: Real = 1.0 / 32.0;
/// A parked live beam wakes its craft at this share of its hot strength, before it can yield.
const PARK_WAKE: Real = 0.9;
/// How much further a metal beam may be squashed or stretched before it breaks, as a share of its
/// original length, when it has no strength left. It grows in step with the strength lost, so hot
/// metal crumples where cold metal snaps. A beam that cools keeps the part it has used.
pub const HOT_GIVE: Real = 0.35;
/// A node left with no beams stops touching craft if one of them broke below this share of its
/// cold strength.
const GONE_SHARE: Real = 0.5;
/// Metres: the most a node's collision radius stays once one of its beams has melted. Hull nodes are
/// made large to seal the gaps between them, and a hull that has melted open has nothing to seal:
/// left large, its two halves would rest a metre apart on balls nothing draws.
const RIM_RADIUS: Real = 0.1;
/// Most strength points in one material.
pub const MAX_POINTS: usize = 16;

/// No heat material: the beam carries no heat and never weakens.
pub const NO_MATERIAL: u32 = u32::MAX;
/// Material flag: strength lost to heat does not come back on cooling (wood, carbon fibre).
pub const MATERIAL_KEEPS_LOSS: u32 = 1;
/// Wake reason: heat left a beam close to failing under the load it carries, or melted it.
pub const WAKE_HEAT: u32 = 16;

/// One material's heat numbers, set by command.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct HeatMaterial {
    /// W/(m·K).
    pub conductivity: Real,
    pub flags: u32,
    /// `(kelvin, share of cold strength)`, temperatures rising, shares never rising. The share is
    /// a straight line between points, the first below them and the last above. No points: full
    /// strength at any temperature. A last share of zero is the melting point.
    pub strength: Vec<(Real, Real)>,
}

impl HeatMaterial {
    pub fn share(&self, t: Real) -> Real {
        let Some(first) = self.strength.first() else { return 1.0 };
        if t <= first.0 {
            return first.1;
        }
        for p in self.strength.windows(2) {
            if t < p[1].0 {
                return p[0].1 + (t - p[0].0) / (p[1].0 - p[0].0) * (p[1].1 - p[0].1);
            }
        }
        self.strength[self.strength.len() - 1].1
    }
}

/// All heat state. Arrays are empty until `ever`, then one entry per node or beam slot.
#[derive(Clone, Debug)]
pub struct Heat {
    /// A heat command has run: hashed from then.
    pub ever: bool,
    /// Heat moves. Off, temperatures and strengths stay as they are.
    pub on: bool,
    /// Air temperature, K.
    pub air: Real,
    /// What the sky radiates at under thick air, K.
    pub sky: Real,
    /// Heat taken by air at [`EXCHANGE_DENSITY`], W/(m²·K).
    pub exchange: Real,
    /// Share of black-body radiation given off and taken in.
    pub emissivity: Real,
    /// Water temperature, K.
    pub water: Real,
    pub materials: Vec<HeatMaterial>,
    /// Per node: K.
    pub temp: Vec<Real>,
    /// Per node: J/K. Zero takes no part.
    pub capacity: Vec<Real>,
    /// Per node: J/K of the fuel behind it, set from its tank by [`crate::fire`]. Added to the
    /// capacity of a node that has one.
    pub soak: Vec<Real>,
    /// Per node: outside area, m².
    pub area: Vec<Real>,
    /// Per node: watts put in by the host, until changed.
    pub power: Vec<Real>,
    /// Per beam: its material, or [`NO_MATERIAL`].
    pub material: Vec<u32>,
    /// Per beam: W/K.
    pub conductance: Vec<Real>,
    /// Per beam: the share of cold strength it has now.
    pub share: Vec<Real>,
    /// Per beam: extra strain allowed before it breaks ([`HOT_GIVE`]).
    pub give: Vec<Real>,
    /// Nodes that move heat, in the order they joined.
    pub hot: Vec<u32>,
    pub is_hot: Vec<bool>,
    /// Segments to wake this step, taken by the sleep pass.
    pub wake: Vec<u32>,
    /// Beams at each node: `beams[first[n]..first[n + 1]]`, ascending. Rebuilt when `stale`.
    pub(crate) first: Vec<u32>,
    pub(crate) beams: Vec<u32>,
    pub(crate) stale: bool,
    pub(crate) joules: Vec<Real>,
    pub(crate) is_touched: Vec<bool>,
}

impl Default for Heat {
    fn default() -> Heat {
        Heat {
            ever: false,
            on: false,
            air: 288.0,
            sky: 288.0,
            exchange: 10.0,
            emissivity: 0.85,
            water: 288.0,
            materials: Vec::new(),
            temp: Vec::new(),
            capacity: Vec::new(),
            soak: Vec::new(),
            area: Vec::new(),
            power: Vec::new(),
            material: Vec::new(),
            conductance: Vec::new(),
            share: Vec::new(),
            give: Vec::new(),
            hot: Vec::new(),
            is_hot: Vec::new(),
            wake: Vec::new(),
            first: Vec::new(),
            beams: Vec::new(),
            stale: true,
            joules: Vec::new(),
            is_touched: Vec::new(),
        }
    }
}

/// What surrounds one node: `(fluid K, W/(m²·K) exchanged with it, sky K)`.
type Around = (Real, Real, Real);

impl Heat {
    fn size(&mut self, nodes: usize, beams: usize) {
        self.temp.resize(nodes, self.air);
        self.capacity.resize(nodes, 0.0);
        self.soak.resize(nodes, 0.0);
        self.area.resize(nodes, 0.0);
        self.power.resize(nodes, 0.0);
        self.is_hot.resize(nodes, false);
        self.joules.resize(nodes, 0.0);
        self.is_touched.resize(nodes, false);
        self.material.resize(beams, NO_MATERIAL);
        self.conductance.resize(beams, 0.0);
        self.share.resize(beams, 1.0);
        self.give.resize(beams, 0.0);
    }

    /// Heat put into node `i` by the coming tick of this step.
    pub(crate) fn add_joules(&mut self, i: usize, joules: Real) {
        self.joules[i] += joules;
        self.join(i);
    }

    /// J/K of node `i` and the fuel behind it.
    fn holds(&self, i: usize) -> Real {
        self.capacity[i] + self.soak[i]
    }

    fn join(&mut self, i: usize) {
        if !self.is_hot[i] && self.capacity[i] > 0.0 {
            self.is_hot[i] = true;
            self.hot.push(i as u32);
        }
    }

    /// W/(m²·K) radiated per kelvin of gap to a sky at `sky`: `(sky⁴ − t⁴)` as a gap and a rate.
    fn radiance(&self, t: Real, sky: Real) -> Real {
        self.emissivity * SIGMA * (t * t + sky * sky) * (t + sky)
    }

    /// Nothing left to do at `t`: no power, and within [`SETTLED`] of where the fluid and the sky
    /// together would hold it.
    fn settled(&self, i: usize, t: Real, (fluid, exchange, sky): Around) -> bool {
        if self.power[i] != 0.0 {
            return false;
        }
        let rate = self.radiance(t, sky);
        let all = exchange + rate;
        if all <= 0.0 || self.area[i] <= 0.0 {
            // Nothing outside to settle to; its neighbours reach it while they are hot.
            return (t - self.air).abs() < SETTLED;
        }
        (exchange * (fluid - t) + rate * (sky - t)).abs() < SETTLED * all
    }

    fn rebuild(&mut self, w: &World) {
        let n = w.pos.len();
        self.first.clear();
        self.first.resize(n + 1, 0);
        let live = |k: &usize| w.beam_flags[*k] & BEAM_ALIVE != 0;
        for k in (0..w.beam_a.len()).filter(live) {
            self.first[w.beam_a[k] as usize + 1] += 1;
            self.first[w.beam_b[k] as usize + 1] += 1;
        }
        for i in 0..n {
            self.first[i + 1] += self.first[i];
        }
        let mut next = self.first.clone();
        self.beams.clear();
        self.beams.resize(self.first[n] as usize, 0);
        for k in (0..w.beam_a.len()).filter(live) {
            for e in [w.beam_a[k] as usize, w.beam_b[k] as usize] {
                self.beams[next[e] as usize] = k as u32;
                next[e] += 1;
            }
        }
        self.stale = false;
    }
}

impl World {
    /// Turns the heat arrays on and sized. Called by every heat command.
    pub(crate) fn heat_ready(&mut self) {
        let (n, b) = (self.pos.len(), self.beam_a.len());
        self.heat.ever = true;
        self.heat.size(n, b);
    }

    /// A node slot was filled or emptied: it starts cold and outside heat.
    pub(crate) fn heat_node_reset(&mut self, i: u32) {
        if !self.heat.ever {
            return;
        }
        self.heat_ready();
        let (h, i) = (&mut self.heat, i as usize);
        h.temp[i] = h.air;
        h.capacity[i] = 0.0;
        h.soak[i] = 0.0;
        h.area[i] = 0.0;
        h.power[i] = 0.0;
        h.stale = true;
        if std::mem::take(&mut h.is_hot[i]) {
            h.hot.retain(|&x| x as usize != i);
        }
    }

    /// A beam slot was filled or emptied: full strength, no material.
    pub(crate) fn heat_beam_reset(&mut self, k: u32) {
        if !self.heat.ever {
            return;
        }
        self.heat_ready();
        let (h, k) = (&mut self.heat, k as usize);
        h.material[k] = NO_MATERIAL;
        h.conductance[k] = 0.0;
        h.share[k] = 1.0;
        h.give[k] = 0.0;
        h.stale = true;
    }

    /// The strain beam `k` yields at now, or 0 if it never does.
    #[inline]
    pub fn hot_yield(&self, k: usize) -> Real {
        match self.heat.share.get(k) {
            Some(s) => self.yield_strain[k] * s,
            None => self.yield_strain[k],
        }
    }

    /// The strain beam `k` breaks at now. Heat lowers it for a beam that never yields, and raises it
    /// by [`Heat::give`] for a metal one.
    #[inline]
    pub fn hot_break(&self, k: usize) -> Real {
        match self.heat.share.get(k) {
            Some(s) if self.yield_strain[k] <= 0.0 => self.break_strain[k] * s,
            Some(_) => self.break_strain[k] + self.heat.give[k],
            None => self.break_strain[k],
        }
    }

    /// A node's temperature, K.
    pub fn temperature(&self, i: u32) -> Real {
        self.heat.temp.get(i as usize).copied().unwrap_or(self.heat.air)
    }

    pub(crate) fn heat_set_temperature(&mut self, i: u32, kelvin: Real) {
        self.heat.temp[i as usize] = kelvin;
        self.heat.join(i as usize);
    }

    pub(crate) fn heat_set_power(&mut self, i: u32, watts: Real) {
        self.heat.power[i as usize] = watts;
        self.heat.join(i as usize);
    }

    /// The next tick looks at beam `k`, whatever its ends' temperature.
    pub(crate) fn heat_touch_beam(&mut self, k: usize) {
        self.heat.join(self.beam_a[k] as usize);
        self.heat.join(self.beam_b[k] as usize);
    }

    /// The share of its hot strength beam `k` last carried.
    fn hot_load(&self, k: usize) -> Real {
        let strain = if self.yield_strain[k] > 0.0 { self.hot_yield(k) } else { self.hot_break(k) };
        let c = self.compliance[k];
        if !(strain > 0.0) || !(c > 0.0) || !(self.rest0[k] > 0.0) {
            return 0.0;
        }
        self.last_lambda[k].abs() * c / (strain * self.rest0[k])
    }

    pub(crate) fn heat_under_water(&self, i: usize) -> bool {
        if !self.water_present() {
            return false;
        }
        let p = self.pos[i];
        let depth = match crate::water::round_depth(&self.planet, p) {
            Some(d) => d,
            None => self.water.height(p.x, p.z, self.step_count) - crate::planet::altitude(&self.planet, p),
        };
        depth > 0.0
    }

    fn heat_around(&self, h: &Heat, i: usize, wet: bool) -> Around {
        let p = self.pos[i];
        let up = crate::planet::altitude(&self.planet, p);
        if wet && self.heat_under_water(i) {
            return (h.water, WATER_EXCHANGE, h.water);
        }
        let thick = self.air.density(up) / EXCHANGE_DENSITY;
        let shut = if thick < 1.0 { thick } else { 1.0 };
        (h.air, h.exchange * thick.sqrt(), SPACE + (h.sky - SPACE) * shut)
    }

    /// Wakes whatever holds beam `k`: its parked craft, its sleeping segments and, if it melted,
    /// rigid segments that never sleep.
    fn heat_wake(&mut self, h: &mut Heat, k: usize, melted: bool) {
        for i in [self.beam_a[k], self.beam_b[k]] {
            if self.park.ever {
                self.park.pending.push((i, WAKE_HEAT));
            }
            let s = self.node_segment[i as usize];
            if s == NO_SEGMENT {
                continue;
            }
            if self.sleep.asleep.get(s as usize).is_some_and(|&a| a != 0) {
                h.wake.push(s);
            } else if melted && self.seg_body[s as usize] != NO_BODY {
                self.release(&[s]);
            }
        }
    }
}

/// One heat tick, on the steps that have one (module docs). `done` is the step being taken.
pub(crate) fn tick(w: &mut World, done: u64) {
    if !w.heat.on || done % HEAT_EVERY != 0 {
        return;
    }
    let mut h = std::mem::take(&mut w.heat);
    h.size(w.pos.len(), w.beam_a.len());
    let wet = w.water_present();

    // The sweep: cold nodes whose surroundings have changed join the list.
    let mut i = (done / HEAT_EVERY % SWEEP_TICKS) as usize;
    while i < h.temp.len() {
        if !h.is_hot[i] && h.capacity[i] > 0.0 && w.node_flags[i] & NODE_ALIVE != 0 {
            let around = w.heat_around(&h, i, wet);
            if !h.settled(i, h.temp[i], around) {
                h.join(i);
            }
        }
        i += SWEEP_TICKS as usize;
    }
    if h.hot.is_empty() {
        w.heat = h;
        return;
    }
    if h.stale {
        h.rebuild(w);
    }

    let dt = HEAT_EVERY as Real * crate::STEP_SECONDS;
    let hot = std::mem::take(&mut h.hot);
    let mut touched: Vec<u32> = Vec::with_capacity(hot.len());
    let still = NODE_FROZEN | crate::pack::NODE_PACKED;
    for &n in &hot {
        let i = n as usize;
        if w.node_flags[i] & still != 0 {
            h.hot.push(n); // frozen or packed: its heat waits with it
            continue;
        }
        if !h.is_touched[i] {
            h.is_touched[i] = true;
            touched.push(n);
        }
        for at in h.first[i]..h.first[i + 1] {
            let k = h.beams[at as usize] as usize;
            if h.conductance[k] <= 0.0 || w.beam_flags[k] & (BEAM_ALIVE | BEAM_BROKEN) != BEAM_ALIVE {
                continue;
            }
            let j = (if w.beam_a[k] == n { w.beam_b[k] } else { w.beam_a[k] }) as usize;
            if (h.is_hot[j] && j < i) || h.capacity[j] <= 0.0 || w.node_flags[j] & still != 0 {
                continue; // done from the other end, or nothing there that can take heat
            }
            let (ci, cj) = (h.holds(i), h.holds(j));
            let smaller = if ci < cj { ci } else { cj };
            let most = smaller * FLOW_SHARE;
            let flow = h.conductance[k] * dt;
            let q = (if flow < most { flow } else { most }) * (h.temp[i] - h.temp[j]);
            h.joules[i] -= q;
            h.joules[j] += q;
            if !h.is_touched[j] {
                h.is_touched[j] = true;
                touched.push(j as u32);
            }
        }
    }
    touched.sort_unstable();

    for &n in &touched {
        let i = n as usize;
        let around = w.heat_around(&h, i, wet);
        let (fluid, exchange, sky) = around;
        let (t, c) = (h.temp[i], h.holds(i));
        let closed = |rate: Real| {
            let x = rate * h.area[i] * dt / c;
            if x < 0.5 { x } else { 0.5 }
        };
        let mut to = t + (h.joules[i] + h.power[i] * dt) / c;
        to += (fluid - t) * closed(exchange);
        to += (sky - t) * closed(h.radiance(t, sky));
        if !(to > 0.0) {
            to = 0.0;
        }
        h.temp[i] = to;
        h.joules[i] = 0.0;
        h.is_hot[i] = !h.settled(i, to, around);
        if h.is_hot[i] {
            h.hot.push(n);
        }
    }

    // Beams whose strength changed, then what that does, both in ascending beam order.
    let mut changed: Vec<u32> = Vec::new();
    for &n in &touched {
        let i = n as usize;
        for at in h.first[i]..h.first[i + 1] {
            let k = h.beams[at as usize] as usize;
            let j = (if w.beam_a[k] == n { w.beam_b[k] } else { w.beam_a[k] }) as usize;
            if (h.is_touched[j] && j < i) || w.beam_flags[k] & (BEAM_ALIVE | BEAM_BROKEN) != BEAM_ALIVE {
                continue;
            }
            let Some(m) = h.materials.get(h.material[k] as usize) else { continue };
            let t = if h.temp[i] > h.temp[j] { h.temp[i] } else { h.temp[j] };
            let mut share = m.share(t);
            if m.flags & MATERIAL_KEEPS_LOSS != 0 && share > h.share[k] {
                share = h.share[k];
            }
            if share != h.share[k] {
                h.share[k] = share;
                if w.yield_strain[k] > 0.0 && m.flags & MATERIAL_KEEPS_LOSS == 0 {
                    // Cooling takes back only the give it has not used, so the new shape holds.
                    let now = HOT_GIVE * (1.0 - share);
                    if now < h.give[k] && w.rest0[k] > 0.0 {
                        let used = (w.rest[k] - w.rest0[k]).abs() / w.rest0[k];
                        let kept = if used < h.give[k] { used } else { h.give[k] };
                        h.give[k] = if now > kept { now } else { kept };
                    } else {
                        h.give[k] = now;
                    }
                }
                changed.push(k as u32);
            }
        }
    }
    for &n in &touched {
        h.is_touched[n as usize] = false;
    }
    changed.sort_unstable();

    // The shares must be readable through the world from here on.
    w.heat.share = std::mem::take(&mut h.share);
    for &k in &changed {
        let u = k as usize;
        if w.heat.share[u] <= 0.0 {
            let (a, b) = (w.beam_a[u] as usize, w.beam_b[u] as usize);
            let r0 = w.rest0[u];
            let len = (w.pos[b] - w.pos[a]).length();
            let value = if r0 > 0.0 { (len - r0) / r0 } else { 0.0 };
            let t = if h.temp[a] > h.temp[b] { h.temp[a] } else { h.temp[b] };
            w.beam_flags[u] |= BEAM_BROKEN;
            w.last_lambda[u] = 0.0;
            w.events.push(Event { kind: EVENT_MELTED, index: k, step: done, value: t });
            w.events.push(Event { kind: EVENT_BREAK, index: k, step: done, value });
            w.vessel_structure_changed();
            w.heat_wake(&mut h, u, true);
            continue;
        }
        let load = w.hot_load(u);
        if load < crate::sleep::SLEEP_LEVEL {
            continue;
        }
        // A sleeping rigid segment wakes to carry its load live; a parked live one only when the
        // load is about to win.
        let asleep = [w.beam_a[u], w.beam_b[u]].iter().any(|&i| {
            let s = w.node_segment[i as usize];
            s != NO_SEGMENT && w.sleep.asleep.get(s as usize).is_some_and(|&a| a != 0)
        });
        if load >= if asleep { crate::sleep::WAKE_LEVEL } else { PARK_WAKE } {
            w.heat_wake(&mut h, u, false);
        }
    }
    h.share = std::mem::take(&mut w.heat.share);
    // A node whose last beam failed hot has melted away: craft fall through it instead of standing
    // on a ball nothing draws. It still lands on the ground. A melted beam's far end may be cold.
    let far = changed.iter().filter(|&&k| h.share[k as usize] <= 0.0).flat_map(|&k| [w.beam_a[k as usize], w.beam_b[k as usize]]);
    touched.extend(far);
    for &n in &touched {
        let i = n as usize;
        if !w.collide.node_flag(n) {
            continue;
        }
        let beams = &h.beams[h.first[i] as usize..h.first[i + 1] as usize];
        let bare = beams.iter().all(|&k| w.beam_flags[k as usize] & BEAM_BROKEN != 0);
        if bare && beams.iter().any(|&k| h.share[k as usize] < GONE_SHARE) {
            w.collide.unflag_node(n);
        } else if w.radius[i] > RIM_RADIUS && beams.iter().any(|&k| h.share[k as usize] <= 0.0) {
            w.radius[i] = RIM_RADIUS;
            w.collide.rest_purge(n, false);
        }
    }
    h.wake.sort_unstable();
    h.wake.dedup();
    w.heat = h;
}
