//! Blasts (plan 022, phases 22.0 to 22.2c): one command, a centre, a yield and a cut-off radius,
//! that sends a shock front out from the centre and gives every node it reaches an impulse by a
//! stated law, over the time the front takes to pass.
//!
//! **The law.** Hopkinson-Cranz scaling: with the yield `W` in kilograms of TNT and a node at
//! distance `r` from the centre, the scaled distance is `Z = r / W^(1/3)` and the impulse per unit
//! area is `I = W^(1/3) · i_s(Z)`, in pascal-seconds. `i_s` is [`scaled_impulse`]: a polynomial of
//! degree 7 in `ln Z`, fitted in phase 22.0 (`scripts/fit-blast-law.mjs`) to the Kingery-Bulmash
//! positive-phase impulse for a hemispherical surface burst in Swisdak's piecewise form, over
//! `Z` from [`Z_FLOOR`] to [`Z_MAX`], and frozen in [`COEF`]. It is within 2% of that source over the
//! whole range; its worst point is the source's own 2.4% step between two of its pieces at
//! `Z = 2.38`. Below the floor the source dips (a near-field hump, peaking at `Z ≈ 0.96`); the law
//! holds its floor value there, so a nearer node never takes less. Beyond `Z_MAX` a node takes
//! nothing, as it does beyond the command's own cut-off radius.
//!
//! **The front** (phase 22.2b). The impulse arrives at `t_a = W^(1/3) · t_a(Z)` after the blast and
//! is given over the positive phase that follows, `t_d = W^(1/3) · t_d(Z)`, both from the same
//! source's tables ([`scaled_arrival`], [`scaled_duration`]), used as published, so they carry no
//! fit error, only the source's own small steps where its pieces join (0.2% in `t_a`, about 1% in
//! `t_d`; `scripts/fit-blast-times.mjs` prints them and checks that `t_a` rises everywhere and
//! slows to the speed of sound far out). Below `Z = 0.06` the arrival time runs in a straight line
//! to zero at the centre; below [`Z_FLOOR`] the duration holds, as the impulse does. A 100 kg blast
//! reaches a node 6 m away in 3.5 ms and one 60 m away in 138 ms, about eight steps later; 500 t
//! reaches 1 km in 2.3 s and pushes there for 0.41 s.
//!
//! The pressure falls linearly over the positive phase, so by a time `t` a node has taken the
//! share `1 − (1 − u)²` of its impulse, `u = (t − t_a) / t_d` held to `[0, 1]` ([`share_by`]). Each
//! step gives what the share grew by over the step, so the shares add up to the whole impulse
//! whatever the step, and a small yield whose whole positive phase fits in one step gives it all
//! in the step the front arrives, as phase 22.1 did.
//!
//! **A node's share.** `J = I · A` along `(p − centre) / r`, where `A = π · max(radius, 0.05 m)²`,
//! the footprint area ground contact uses ([`crate::terrain::MIN_FOOTPRINT_RADIUS`]), or `π · radius²`
//! with no floor for a node of a segment flagged [`SEG_BLAST_OWN_RADIUS`] (plan 028, 28.9). There is no
//! shielding in version 1: a node behind a wall takes the same impulse as one in the open.
//!
//! **A surface's share** (phase 22.2). A live aero plate (scaled by its deploy fraction) or wing
//! strip with a full frame also takes `J = I · A · |n · r̂|` at its weighted point, along its unit
//! frame normal `n` away from the centre, split over its nodes by weight, so a wall square on to
//! the blast takes its whole area, one edge on nothing, and the nodes behind one face do not take
//! the blast once each. A plate whose coefficient slot 2 is [`BLAST_ONE_SIDED`] takes it only on
//! the side its normal points to, the outer face of a closed wall. A node's own footprint share
//! is given as well; it is small beside a wall's. The row's node count counts each node once.
//!
//! **A beam's share** (phase 22.2c). A beam given a blast width `w` (`CMD_SET_BEAM_BLAST_WIDTH`)
//! takes `J = I · w · L · s` at its midpoint, with `L` its length when the front reaches it and
//! `s = |r̂ × a|` its facing, `a` its unit axis: a beam square on to the line from the centre
//! catches its whole `w · L`, one end on nothing, one at 30° half. The push is `r̂` less its part
//! along the beam, made unit (square to the beam, away from the centre), half on each end node that
//! can take it; a pinned end's half goes into its support, as a node's own share does. A frame
//! with no clad walls catches the blast this way; its nodes' own footprints are given as well.
//! A beam end on when the front meets it takes nothing then and nothing later, however it turns.
//! The width is 0 by default, so a beam catches nothing unless told; a member that already has
//! walls on it should keep 0, or the walls' area is caught twice. A dead or broken beam takes
//! nothing new; one that breaks after the front reached it still gives its ends the rest.
//!
//! **Frozen at first touch.** In each step a front checks, by its distance then, every node and
//! surface it has not reached; one whose arrival time falls before the step's end is reached, and
//! its impulse (size, direction, the times, and for a surface its split over its nodes) is frozen
//! there, so the momentum a front gives is exactly what the law gave each target as the front
//! met it, however the target moves after. A node or surface that moves into reach later is
//! reached when the front gets to it.
//!
//! **Delivery.** Each step, as a force `share · J / Δt` through [`World::add_env_force`], so the
//! solver, rigid bodies and the stress estimate take it like any other force, and the force-jump
//! wake never counts it as a host push. Each impulse's speed change `|J| / m` is clipped, when it
//! is frozen, to the world's `max_speed` and the clip counted. A pinned, dead, packed or frozen
//! node, or one exactly at the centre, takes nothing; a node that becomes one mid-front loses the
//! rest of its share. No beam is broken here: damage comes from the solver breaking beams the
//! impulse loads past their strain, as in any crash.
//!
//! **Wakes and events.** Every segment with a node taking a share wakes in that step with
//! [`WAKE_BLAST`], and every parked node taking one unparks with it. A parked node pushed too weakly
//! to shift takes nothing and stays parked (plan 038, phase 38.1): the ground's grip would stop it
//! within [`PARK_DRIFT`], the distance that already counts as lying still, so the push goes into the
//! ground as a pinned node's does (`World::front_wakes`). Without this a blast woke every resting
//! piece within its reach, and a covered field was solved whole for a second. A world may set a longer
//! distance for its loose pieces (phase 38.6, `crate::park`); such a piece is judged whole, by its
//! hardest pushed node, so it takes all of its push or none. A front's first step is the
//! one after its command; at its start the core sends one [`EVENT_EXPLOSION`] per new front, before
//! that step's other events: `index` is the front's row in that step's blast list (`rc_blast_ptr`),
//! `value` its yield. The list has a row for every front live in the step, [`BLAST_ROW`] numbers,
//! see [`Blast::last`]; a front's last row is the step it gives its last share in.
//!
//! **Solids** take it by their faces: [`crate::blast_solid`].
//!
//! **Hash.** A live front is state: its targets and what they have taken are in the state hash
//! and the save. A world with no front hashes and steps as before, and one whose fronts have all
//! passed hashes as the same motion with no blast would.

use crate::aero::{AERO_PLATE, AERO_STRIP, BLAST_ONE_SIDED, NO_FRAME};
use crate::event::{Event, EVENT_EXPLOSION};
use crate::maths::{cbrt, exp, ln, PI};
use crate::pack::NODE_PACKED;
use crate::real::{Real, Vec3};
use crate::segment::{NO_SEGMENT, SEG_BLAST_OWN_RADIUS};
use crate::terrain::MIN_FOOTPRINT_RADIUS;
use crate::park::{NODE_PARKED, PARK_DRIFT};
use crate::vessel::NO_VESSEL;
use crate::world::{World, BEAM_ALIVE, BEAM_BROKEN, NODE_ALIVE, NODE_FROZEN};
use crate::STEP_SECONDS;

/// Wake reason: a blast reached one of the segment's nodes (plan 022, phase 22.1).
pub const WAKE_BLAST: u32 = 14;

/// The least share of its weight the ground's grip is taken to hold a parked node with, against a
/// blast. Lower than any dry ground's friction, for slopes and for what leans on it.
pub(crate) const HOLD: Real = 0.3;

/// The floor of the law's scaled distance, m/kg^(1/3): closer nodes take the value here.
pub const Z_FLOOR: Real = 0.96;
/// The end of the law's scaled distance, m/kg^(1/3): farther nodes take nothing.
pub const Z_MAX: Real = 40.0;
/// The frozen fit (phase 22.0): `ln i_s = Σ COEF[j] · (ln Z)^j`, `i_s` in Pa·s/kg^(1/3).
pub const COEF: [Real; 8] = [
    5.464_047_709_550_700_7,
    -0.253_947_665_762_911_06,
    -1.816_263_974_358_337_5,
    2.210_757_968_377_084_8,
    -1.370_820_893_579_931_5,
    0.453_684_861_012_240_76,
    -0.076_596_704_910_444_319,
    0.005_188_214_873_364_416_4,
];

/// The start of the arrival-time table, m/kg^(1/3): closer, the time runs straight to zero.
pub const Z_ARRIVAL_FLOOR: Real = 0.06;
/// Arrival time (phase 22.2b), Swisdak (1994), hemispherical surface burst, metric: each row is
/// `[Z from, Z to, A, B, C, D, E, F]` with `ln t_a = A + B L + C L² + D L³ + E L⁴ + F L⁵`,
/// `L = ln Z`, `t_a` in ms/kg^(1/3).
pub const TA_PIECES: [[Real; 8]; 2] = [
    [0.06, 1.5, -0.7604, 1.8058, 0.1257, -0.0437, -0.0310, -0.00669],
    [1.5, 40.0, -0.7137, 1.5732, 0.5561, -0.4213, 0.1054, -0.00929],
];
/// Positive-phase duration (phase 22.2b), the same source and form as [`TA_PIECES`], ms/kg^(1/3).
pub const TD_PIECES: [[Real; 8]; 3] = [
    [0.2, 1.02, 0.5426, 3.2299, -1.5931, -5.9667, -4.0815, -0.9149],
    [1.02, 2.8, 0.5440, 2.7082, -9.7354, 14.3425, -9.7791, 2.8535],
    [2.8, 40.0, -2.4608, 7.1639, -5.6215, 2.2711, -0.44994, 0.03486],
];

/// Numbers per row of the blast list: centre x, y, z; yield (kg TNT); cut-off radius (m); vessel
/// (`u32::MAX` for none); nodes reached so far; impulses clipped so far; the impulse given so far,
/// x, y, z (N·s); the sum of its sizes so far (N·s); the front's radius at the step's end (m, at
/// most its reach); and the time since the blast at the step's end (s).
pub const BLAST_ROW: usize = 14;

/// Bisection steps for the front's radius: well past a double's precision on any reach.
const RADIUS_STEPS: u32 = 60;

/// The scaled impulse `i_s(Z)` in Pa·s/kg^(1/3): the frozen fit, held at [`Z_FLOOR`] below it and
/// zero beyond [`Z_MAX`] (and for a `Z` that is not a number).
pub fn scaled_impulse(z: Real) -> Real {
    if !(z <= Z_MAX) {
        return 0.0;
    }
    let l = ln(if z < Z_FLOOR { Z_FLOOR } else { z });
    let mut p = COEF[7];
    let mut j = 7;
    while j > 0 {
        j -= 1;
        p = p * l + COEF[j];
    }
    exp(p)
}

/// The impulse per unit area, Pa·s, at distance `r` metres from a blast of `yield_kg` kg of TNT.
pub fn impulse_per_area(r: Real, yield_kg: Real) -> Real {
    let w3 = cbrt(yield_kg);
    w3 * scaled_impulse(r / w3)
}

/// One piece of the source's tables at `z`.
fn piece(p: &[Real; 8], z: Real) -> Real {
    let l = ln(z);
    exp(p[2] + l * (p[3] + l * (p[4] + l * (p[5] + l * (p[6] + l * p[7])))))
}

/// The scaled arrival time `t_a(Z)` in ms/kg^(1/3): [`TA_PIECES`] from [`Z_ARRIVAL_FLOOR`] to
/// [`Z_MAX`], a straight line to zero at `Z = 0` below, held at `Z_MAX` beyond; zero for a `Z`
/// that is not a number.
pub fn scaled_arrival(z: Real) -> Real {
    let z = if z > Z_MAX { Z_MAX } else { z };
    if !(z >= Z_ARRIVAL_FLOOR) {
        return if z > 0.0 { piece(&TA_PIECES[0], Z_ARRIVAL_FLOOR) * (z / Z_ARRIVAL_FLOOR) } else { 0.0 };
    }
    piece(if z < TA_PIECES[1][0] { &TA_PIECES[0] } else { &TA_PIECES[1] }, z)
}

/// The scaled positive-phase duration `t_d(Z)` in ms/kg^(1/3): [`TD_PIECES`] from [`Z_FLOOR`] to
/// [`Z_MAX`], held at either end (and at the floor for a `Z` that is not a number).
pub fn scaled_duration(z: Real) -> Real {
    let z = if !(z >= Z_FLOOR) {
        Z_FLOOR
    } else if z > Z_MAX {
        Z_MAX
    } else {
        z
    };
    let p = if z < TD_PIECES[1][0] {
        &TD_PIECES[0]
    } else if z < TD_PIECES[2][0] {
        &TD_PIECES[1]
    } else {
        &TD_PIECES[2]
    };
    piece(p, z)
}

/// When the front of a blast of `yield_kg` kg of TNT reaches `r` metres, in seconds after it.
pub fn arrival_time(r: Real, yield_kg: Real) -> Real {
    let w3 = cbrt(yield_kg);
    0.001 * w3 * scaled_arrival(r / w3)
}

/// How long the front pushes at `r` metres from a blast of `yield_kg` kg of TNT, in seconds.
pub fn positive_duration(r: Real, yield_kg: Real) -> Real {
    let w3 = cbrt(yield_kg);
    0.001 * w3 * scaled_duration(r / w3)
}

/// The share of a target's impulse given by `t` seconds after the blast, for a front arriving at
/// `arrive` and pushing for `duration` with a linearly falling pressure: `1 − (1 − u)²`,
/// `u = (t − arrive) / duration` held to `[0, 1]`.
pub fn share_by(t: Real, arrive: Real, duration: Real) -> Real {
    let u = (t - arrive) / duration;
    if !(u > 0.0) {
        0.0
    } else if u >= 1.0 {
        1.0
    } else {
        let v = 1.0 - u;
        1.0 - v * v
    }
}

/// One node, surface or beam a front has reached, frozen when it reached it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Hit {
    /// The node, the surface's aero element, the beam or the shape.
    pub id: u32,
    /// When the front reached it and how long it pushes, seconds after the blast.
    pub arrive: Real,
    pub duration: Real,
    /// The share of its impulse given so far, 0 to 1.
    pub taken: Real,
    /// Its impulses in the front's [`Front::gives`]: the first and how many.
    pub first: u32,
    pub count: u32,
}

/// One blast's shock front, from its command until every node and surface it reached has taken
/// its whole impulse.
#[derive(Clone, Debug, Default)]
pub struct Front {
    pub centre: Vec3,
    pub yield_kg: Real,
    /// The command's cut-off radius, and the front's reach: the smaller of it and
    /// `Z_MAX · W^(1/3)` (m).
    pub radius: Real,
    pub reach: Real,
    /// The command's vessel, kept for the host.
    pub vessel: u32,
    /// The step the front starts in, its `EVENT_EXPLOSION`'s: step `start + k` gives what arrives
    /// between `k Δt` and `(k + 1) Δt` after the blast.
    pub start: u64,
    /// The nodes it has reached, by index ascending, the surfaces, by element ascending, and the
    /// beams, by beam ascending (phase 22.2c).
    pub nodes: Vec<Hit>,
    pub surfaces: Vec<Hit>,
    pub beams: Vec<Hit>,
    /// Every hit's impulses: the node and its whole impulse (N·s), clipped when frozen.
    pub gives: Vec<(u32, Vec3)>,
    /// The shapes it has reached, by shape ascending (phase 38.8, [`crate::blast_solid`]), each with
    /// one row of `shape_gives`: its whole impulse and the angular impulse about its centre.
    pub shapes: Vec<Hit>,
    pub shape_gives: Vec<(Vec3, Vec3)>,
    /// Every node that has taken a share, ascending, once each.
    pub reached: Vec<u32>,
    /// Impulses clipped so far; the impulse given so far and the sum of its sizes (N·s).
    pub clipped: u32,
    pub total: Vec3,
    pub size: Real,
}

/// The blast state: the live fronts and the last step's rows. Saved; the fronts are hashed.
#[derive(Clone, Debug, Default)]
pub struct Blast {
    /// The live fronts, in the order their commands came.
    pub fronts: Vec<Front>,
    /// The rows of the fronts live in the last step, [`BLAST_ROW`] numbers each, in order: what
    /// `EVENT_EXPLOSION`'s index points into. Read by nothing in the step.
    pub last: Vec<Real>,
    /// Segments to wake with [`WAKE_BLAST`] in this step, ascending, once each: filled at the
    /// step's start and taken by the sleep pass the same step.
    pub wake: Vec<u32>,
    /// The centres and yields of the fronts that start this step, in front order, while a ground
    /// row craters (plan 022, phase 22.3b): filled at the step's start and taken by the ground
    /// pass the same step, so empty between steps (not saved).
    pub craters: Vec<(Vec3, Real)>,
}

impl World {
    /// `CMD_BLAST`: a blast of `yield_kg` kg of TNT at `centre`, reaching nodes within `radius`
    /// metres (and within the law's [`Z_MAX`]). Refused, and nothing changed, for a centre that
    /// is not finite or a yield or radius that is not finite and above zero. Starts its front at
    /// the coming step and returns the number of nodes within its reach now (a node's own or
    /// through a surface or a beam), each once.
    pub fn blast(&mut self, centre: Vec3, yield_kg: Real, radius: Real, vessel: u32) -> Option<u32> {
        let ok = |x: Real| x.is_finite() && x > 0.0;
        if !(centre.x.is_finite() && centre.y.is_finite() && centre.z.is_finite() && ok(yield_kg) && ok(radius)) {
            return None;
        }
        let w3 = cbrt(yield_kg);
        let reach = if radius < Z_MAX * w3 { radius } else { Z_MAX * w3 };
        let mut near = vec![false; self.pos.len()];
        for (i, n) in near.iter_mut().enumerate() {
            *n = self.blast_node_impulse(i, centre, w3, reach).is_some();
        }
        for e in 0..self.aero_el.kind.len() {
            if self.blast_surface_impulse(e, centre, w3, reach).is_some() {
                let (s, n) = (self.aero_el.node_start[e] as usize, self.aero_el.node_count[e] as usize);
                for k in s..s + n {
                    let i = self.aero_el.node[k] as usize;
                    if self.blast_takes(i) {
                        near[i] = true;
                    }
                }
            }
        }
        if self.beam_blast_on {
            for k in 0..self.rest.len() {
                if self.blast_beam_impulse(k, centre, w3, reach).is_some_and(|(j, _, _)| j > 0.0) {
                    for i in [self.beam_a[k] as usize, self.beam_b[k] as usize] {
                        if self.blast_takes(i) {
                            near[i] = true;
                        }
                    }
                }
            }
        }
        self.blast.fronts.push(Front { centre, yield_kg, radius, reach, vessel, start: self.step_count + 1, ..Front::default() });
        Some(near.iter().filter(|&&b| b).count() as u32)
    }

    /// Whether node `i` can take a blast: alive, not packed or frozen, not pinned.
    fn blast_takes(&self, i: usize) -> bool {
        let flags = self.node_flags[i];
        flags & NODE_ALIVE != 0 && flags & (NODE_PACKED | NODE_FROZEN) == 0 && self.inv_mass[i] != 0.0
    }

    /// Whether node `i`'s segment takes a blast by its nodes' own radii ([`SEG_BLAST_OWN_RADIUS`]).
    fn blast_own_radius(&self, i: usize) -> bool {
        let s = self.node_segment.get(i).copied().unwrap_or(NO_SEGMENT);
        s != NO_SEGMENT && self.seg_flags[s as usize] & SEG_BLAST_OWN_RADIUS != 0
    }

    /// Node `i`'s own impulse from a blast at `centre` now: its size, its unit direction and the
    /// distance; `None` for a node that cannot take it, is at the centre or out of `reach`.
    fn blast_node_impulse(&self, i: usize, centre: Vec3, w3: Real, reach: Real) -> Option<(Real, Vec3, Real)> {
        if !self.blast_takes(i) {
            return None;
        }
        let d = self.pos[i] - centre;
        let r = d.dot(d).sqrt();
        if !(r <= reach) || r == 0.0 {
            return None;
        }
        let rf = if self.radius[i] > MIN_FOOTPRINT_RADIUS || self.blast_own_radius(i) { self.radius[i] } else { MIN_FOOTPRINT_RADIUS };
        let j = w3 * scaled_impulse(r / w3) * PI * rf * rf;
        if j > 0.0 { Some((j, d * (1.0 / r), r)) } else { None }
    }

    /// Surface `e`'s impulse from a blast at `centre` now: `I · A · |n · r̂|` at its weighted point,
    /// its unit direction (its normal, away from the centre), the distance and the sum of its node
    /// weights; `None` for an element that is not a live surface, faces away (one-sided), is edge
    /// on, at the centre or out of `reach`.
    fn blast_surface_impulse(&self, e: usize, centre: Vec3, w3: Real, reach: Real) -> Option<(Real, Vec3, Real, Real)> {
        let (area, normal, st) = self.blast_surface(e)?;
        let d = st.pos - centre;
        let r = d.dot(d).sqrt();
        if !(r <= reach) || r == 0.0 {
            return None;
        }
        let c = normal.dot(d) / r;
        // A one-sided wall faces the blast when its normal points back at the centre.
        if self.aero_el.kind[e] == AERO_PLATE && self.aero_el.coef[2][e] == BLAST_ONE_SIDED && !(c < 0.0) {
            return None;
        }
        let facing = if c < 0.0 { -c } else { c };
        let j = w3 * scaled_impulse(r / w3) * area * facing;
        if !(j > 0.0) {
            return None;
        }
        Some((j, if c < 0.0 { normal * -1.0 } else { normal }, r, st.wsum))
    }

    /// Beam `k`'s impulse from a blast at `centre` now (phase 22.2c): `I · width · L · s` at its
    /// midpoint, its unit direction (square to the beam, away from the centre) and the distance.
    /// A beam end on is met with nothing, size 0 and no direction, so the front passes it once
    /// and does not hit it later if it turns. `None` for a beam with no width, dead or broken, of
    /// no length, at the centre or out of `reach`, or neither of whose end nodes can take it.
    fn blast_beam_impulse(&self, k: usize, centre: Vec3, w3: Real, reach: Real) -> Option<(Real, Vec3, Real)> {
        let width = self.beam_blast_width[k];
        if !(width > 0.0) {
            return None;
        }
        let flags = self.beam_flags[k];
        if flags & BEAM_ALIVE == 0 || flags & BEAM_BROKEN != 0 {
            return None;
        }
        let (a, b) = (self.beam_a[k] as usize, self.beam_b[k] as usize);
        if !self.blast_takes(a) && !self.blast_takes(b) {
            return None;
        }
        let axis = self.pos[b] - self.pos[a];
        let len = axis.dot(axis).sqrt();
        if !(len > 0.0) || !len.is_finite() {
            return None;
        }
        let ax = axis * (1.0 / len);
        let d = (self.pos[a] + self.pos[b]) * 0.5 - centre;
        let r = d.dot(d).sqrt();
        if !(r <= reach) || r == 0.0 {
            return None;
        }
        let rh = d * (1.0 / r);
        // r̂ less its part along the beam: its length is the facing |r̂ × a|.
        let across = rh - ax * rh.dot(ax);
        let facing = across.dot(across).sqrt();
        let j = w3 * scaled_impulse(r / w3) * width * len * facing;
        if j > 0.0 { Some((j, across * (1.0 / facing), r)) } else { Some((0.0, Vec3::ZERO, r)) }
    }

    /// A plate's or wing strip's catching area (a plate's scaled by its deploy fraction), unit
    /// normal and weighted point; `None` for another kind, a dead or torn element or a flat frame.
    fn blast_surface(&self, e: usize) -> Option<(Real, Vec3, crate::aero::ElementState)> {
        let el = &self.aero_el;
        let kind = el.kind[e];
        if kind != AERO_PLATE && kind != AERO_STRIP {
            return None;
        }
        let frame = el.frame[e];
        if frame[2] == NO_FRAME || frame[3] == NO_FRAME {
            return None;
        }
        let st = self.element_state(e)?;
        let at = |k: usize| self.pos[frame[k] as usize];
        let normal = (at(1) - at(0)).cross(at(3) - at(2));
        let nl = normal.length();
        if !(nl > 0.0) || !nl.is_finite() {
            return None;
        }
        let area = if kind == AERO_PLATE {
            let d = el.deflection[e];
            el.coef[0][e] * if d < 0.0 { 0.0 } else if d > 1.0 { 1.0 } else { d }
        } else {
            el.coef[0][e]
        };
        if area > 0.0 { Some((area, normal * (1.0 / nl), st)) } else { None }
    }

    /// Freezes an impulse of size `j` along unit `dir` for node `i` in front `f`: its speed change
    /// clipped to `max_speed` (and the clip counted).
    fn front_freeze(&self, f: &mut Front, i: usize, mut j: Real, dir: Vec3) {
        let dv = j * self.inv_mass[i];
        if dv > self.max_speed {
            j *= self.max_speed / dv;
            f.clipped += 1;
        }
        f.gives.push((i as u32, dir * j));
    }

    /// Gives hit `h` of front `f` what its share grew by up to `t1` seconds after the blast, as a
    /// force for this step, and lists the nodes that took some in `took`. A parked node's part waits
    /// in `held` with the size of its whole impulse, for [`World::front_wakes`].
    fn front_give(&mut self, f: &mut Front, h: &mut Hit, t1: Real, took: &mut Vec<u32>, held: &mut Vec<(u32, Vec3, Real)>) {
        if !(h.taken < 1.0) {
            return;
        }
        let now = share_by(t1, h.arrive, h.duration);
        let s = now - h.taken;
        if !(s > 0.0) {
            return;
        }
        h.taken = now;
        for g in h.first..h.first + h.count {
            let (i, jv) = f.gives[g as usize];
            if (i as usize) >= self.pos.len() || !self.blast_takes(i as usize) {
                continue;
            }
            let part = jv * s;
            if self.node_flags[i as usize] & NODE_PARKED != 0 {
                held.push((i, part, jv.length()));
                continue;
            }
            self.front_push(f, i, part, took);
        }
    }

    fn front_push(&mut self, f: &mut Front, i: u32, part: Vec3, took: &mut Vec<u32>) {
        self.add_env_force(i, part * (1.0 / STEP_SECONDS));
        f.total = f.total + part;
        f.size += part.length();
        took.push(i);
    }

    /// The parked nodes' parts of a step of front `f`. One whose whole impulses (its own, its
    /// walls' and its beams' together) would set it moving no faster than [`HOLD`] of its weight
    /// stops within [`PARK_DRIFT`], `v² < 2 · HOLD · g · PARK_DRIFT` (0.08 m/s on Earth), takes
    /// nothing. Judged for each node by its own mass, so a light panel on a heavy craft still takes
    /// its push. A vessel with a node in water has no grip and always takes it.
    fn front_wakes(&mut self, f: &mut Front, held: &mut Vec<(u32, Vec3, Real)>, took: &mut Vec<u32>) {
        if held.is_empty() {
            return;
        }
        let mut wet: Vec<u32> = self.sleep_afloat_nodes().iter().map(|&i| self.node_vessel(i)).collect();
        wet.sort_unstable();
        wet.dedup();
        held.sort_by_key(|h| h.0);
        let nudge = self.park.loose_nudge;
        let stays = |w: &World, one: &[(u32, Vec3, Real)]| {
            let i = one[0].0;
            let vessel = w.node_vessel(i);
            let v = one.iter().map(|h| h.2).sum::<Real>() * w.inv_mass[i as usize];
            let g = crate::planet::gravity_at(&w.planet, w.pos[i as usize]).length();
            let slide = if nudge > PARK_DRIFT && w.is_loose(vessel) { nudge } else { PARK_DRIFT };
            v * v < 2.0 * HOLD * g * slide && wet.binary_search(&vessel).is_err()
        };
        // Loose pieces with a node pushed past their nudge: every node of theirs takes its push.
        let mut shoved: Vec<u32> = Vec::new();
        if nudge > PARK_DRIFT {
            shoved.extend(held.chunk_by(|a, b| a.0 == b.0).filter(|one| !stays(self, one)).map(|one| self.node_vessel(one[0].0)));
            shoved.retain(|&v| self.is_loose(v));
            shoved.sort_unstable();
            shoved.dedup();
        }
        for one in held.chunk_by(|a, b| a.0 == b.0) {
            if stays(self, one) && shoved.binary_search(&self.node_vessel(one[0].0)).is_err() {
                continue;
            }
            for &(i, part, _) in one {
                self.front_push(f, i, part, took);
            }
        }
    }

    /// A new hit for `id` at scaled distance `z`, with `count` impulses from `first` on.
    pub(crate) fn front_hit(id: u32, z: Real, w3: Real, first: usize, count: usize) -> Hit {
        let count = count as u32;
        Hit {
            id,
            arrive: 0.001 * w3 * scaled_arrival(z),
            duration: 0.001 * w3 * scaled_duration(z),
            taken: if count == 0 { 1.0 } else { 0.0 },
            first: first as u32,
            count,
        }
    }

    /// One step of front `f`'s nodes, up to `t1` seconds after the blast: the nodes it reached
    /// take their shares, and every node it reaches now is frozen and takes its first, in one
    /// ascending walk.
    fn front_nodes(&mut self, f: &mut Front, w3: Real, t1: Real, took: &mut Vec<u32>, held: &mut Vec<(u32, Vec3, Real)>) {
        let old = core::mem::take(&mut f.nodes);
        let mut hits = Vec::with_capacity(old.len());
        let mut c = 0;
        for i in 0..self.pos.len() {
            if c < old.len() && old[c].id as usize == i {
                let mut h = old[c];
                c += 1;
                self.front_give(f, &mut h, t1, took, held);
                hits.push(h);
                continue;
            }
            let Some((j, dir, r)) = self.blast_node_impulse(i, f.centre, w3, f.reach) else { continue };
            let z = r / w3;
            if !(0.001 * w3 * scaled_arrival(z) < t1) {
                continue;
            }
            // A tagged tank's node met first may rupture it (phase 22.3), from the next step.
            if self.explode.ever {
                self.explode_blast_hit(i as u32, w3 * scaled_impulse(z));
            }
            let first = f.gives.len();
            self.front_freeze(f, i, j, dir);
            let mut h = Self::front_hit(i as u32, z, w3, first, f.gives.len() - first);
            self.front_give(f, &mut h, t1, took, held);
            hits.push(h);
        }
        hits.extend_from_slice(&old[c..]);
        f.nodes = hits;
    }

    /// The same for front `f`'s surfaces: a surface reached now freezes its impulse split over its
    /// nodes by weight.
    fn front_surfaces(&mut self, f: &mut Front, w3: Real, t1: Real, took: &mut Vec<u32>, held: &mut Vec<(u32, Vec3, Real)>) {
        let old = core::mem::take(&mut f.surfaces);
        let mut hits = Vec::with_capacity(old.len());
        let mut c = 0;
        for e in 0..self.aero_el.kind.len() {
            if c < old.len() && old[c].id as usize == e {
                let mut h = old[c];
                c += 1;
                self.front_give(f, &mut h, t1, took, held);
                hits.push(h);
                continue;
            }
            let Some((j, dir, r, wsum)) = self.blast_surface_impulse(e, f.centre, w3, f.reach) else { continue };
            let z = r / w3;
            if !(0.001 * w3 * scaled_arrival(z) < t1) {
                continue;
            }
            let first = f.gives.len();
            let (s, n) = (self.aero_el.node_start[e] as usize, self.aero_el.node_count[e] as usize);
            for k in s..s + n {
                let (i, w) = (self.aero_el.node[k] as usize, self.aero_el.weight[k]);
                let ji = j * (w / wsum);
                if self.blast_takes(i) && ji > 0.0 {
                    self.front_freeze(f, i, ji, dir);
                }
            }
            let mut h = Self::front_hit(e as u32, z, w3, first, f.gives.len() - first);
            self.front_give(f, &mut h, t1, took, held);
            hits.push(h);
        }
        hits.extend_from_slice(&old[c..]);
        f.surfaces = hits;
    }

    /// The same for front `f`'s beams (phase 22.2c), once any beam has had a blast width: a beam
    /// reached now freezes its impulse, half on each end node that can take it; one end on is
    /// reached with nothing to give.
    fn front_beams(&mut self, f: &mut Front, w3: Real, t1: Real, took: &mut Vec<u32>, held: &mut Vec<(u32, Vec3, Real)>) {
        if !self.beam_blast_on {
            return;
        }
        let old = core::mem::take(&mut f.beams);
        let mut hits = Vec::with_capacity(old.len());
        let mut c = 0;
        for k in 0..self.rest.len() {
            if c < old.len() && old[c].id as usize == k {
                let mut h = old[c];
                c += 1;
                self.front_give(f, &mut h, t1, took, held);
                hits.push(h);
                continue;
            }
            let Some((j, dir, r)) = self.blast_beam_impulse(k, f.centre, w3, f.reach) else { continue };
            let z = r / w3;
            if !(0.001 * w3 * scaled_arrival(z) < t1) {
                continue;
            }
            let first = f.gives.len();
            for i in [self.beam_a[k] as usize, self.beam_b[k] as usize] {
                if j > 0.0 && self.blast_takes(i) {
                    self.front_freeze(f, i, 0.5 * j, dir);
                }
            }
            let mut h = Self::front_hit(k as u32, z, w3, first, f.gives.len() - first);
            self.front_give(f, &mut h, t1, took, held);
            hits.push(h);
        }
        hits.extend_from_slice(&old[c..]);
        f.beams = hits;
    }

    /// The start of a step: every live front moves on by a step and gives its shares, a new one
    /// sends its event, the fronts' rows become the readable list, the nodes that took a share
    /// queue their wakes, and the fronts that have passed are dropped.
    pub(crate) fn blast_begin_step(&mut self) {
        self.solids.blast.clear();
        if self.blast.fronts.is_empty() {
            self.blast.last.clear();
            return;
        }
        let now = self.step_count + 1;
        let mut fronts = core::mem::take(&mut self.blast.fronts);
        let mut rows = core::mem::take(&mut self.blast.last);
        rows.clear();
        let mut took_all: Vec<u32> = Vec::new();
        let (mut segs, mut riders) = (Vec::new(), Vec::new());
        let mut keep = vec![true; fronts.len()];
        for (row, f) in fronts.iter_mut().enumerate() {
            let k = now.saturating_sub(f.start);
            let t1 = (k + 1) as Real * STEP_SECONDS;
            if k == 0 {
                self.events.push(Event { kind: EVENT_EXPLOSION, index: row as u32, step: now, value: f.yield_kg });
                if self.loads.craters.any() {
                    self.blast.craters.push((f.centre, f.yield_kg));
                }
            }
            let w3 = cbrt(f.yield_kg);
            let (mut took, mut held) = (Vec::new(), Vec::new());
            self.front_nodes(f, w3, t1, &mut took, &mut held);
            self.front_surfaces(f, w3, t1, &mut took, &mut held);
            self.front_beams(f, w3, t1, &mut took, &mut held);
            self.front_wakes(f, &mut held, &mut took);
            self.front_shapes(f, w3, t1, &mut segs, &mut riders);
            took.sort_unstable();
            took.dedup();
            f.reached = merge(&f.reached, &took);
            took_all.extend_from_slice(&took);
            let z_reach = f.reach / w3;
            let t_reach = 0.001 * w3 * scaled_arrival(z_reach);
            let radius = if t1 >= t_reach { f.reach } else { front_radius(z_reach, t1 * 1000.0 / w3) * w3 };
            let v = if f.vessel == NO_VESSEL { u32::MAX as Real } else { f.vessel as Real };
            let t = f.total;
            rows.extend_from_slice(&[
                f.centre.x,
                f.centre.y,
                f.centre.z,
                f.yield_kg,
                f.radius,
                v,
                f.reached.len() as Real,
                f.clipped as Real,
                t.x,
                t.y,
                t.z,
                f.size,
                if radius < f.reach { radius } else { f.reach },
                t1,
            ]);
            // Passed: no node within reach is left for it, and every target has its whole share.
            keep[row] = !(t1 >= t_reach && f.nodes.iter().chain(f.surfaces.iter()).chain(f.beams.iter()).chain(f.shapes.iter()).all(|h| !(h.taken < 1.0)));
        }
        let mut k = 0;
        fronts.retain(|_| {
            k += 1;
            keep[k - 1]
        });
        self.blast.fronts = fronts;
        self.blast.last = rows;
        took_all.sort_unstable();
        took_all.dedup();
        self.front_wake_riders(&riders);
        for &i in &took_all {
            if self.park.ever {
                self.park.pending.push((i, WAKE_BLAST));
            }
            if let Some(&s) = self.node_segment.get(i as usize) {
                if s != crate::segment::NO_SEGMENT {
                    segs.push(s);
                }
            }
        }
        segs.sort_unstable();
        segs.dedup();
        self.blast.wake = merge(&self.blast.wake, &segs);
    }
}

/// Two ascending lists as one, ascending, once each.
pub(crate) fn merge(a: &[u32], b: &[u32]) -> Vec<u32> {
    let mut out = Vec::with_capacity(a.len() + b.len());
    let (mut i, mut j) = (0, 0);
    while i < a.len() || j < b.len() {
        let x = if j >= b.len() || (i < a.len() && a[i] <= b[j]) {
            i += 1;
            a[i - 1]
        } else {
            j += 1;
            b[j - 1]
        };
        if out.last() != Some(&x) {
            out.push(x);
        }
    }
    out
}

/// The front's scaled radius at scaled time `t` (ms/kg^(1/3)), held at `z_reach`: where
/// [`scaled_arrival`] reaches `t`, by bisection (it rises everywhere).
pub fn front_radius(z_reach: Real, t: Real) -> Real {
    if !(scaled_arrival(z_reach) > t) {
        return z_reach;
    }
    let (mut lo, mut hi) = (0.0, z_reach);
    for _ in 0..RADIUS_STEPS {
        let mid = 0.5 * (lo + hi);
        if scaled_arrival(mid) <= t {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    lo
}
