//! Blasts (plan 022, phases 22.0 and 22.1): one command, a centre, a yield and a cut-off radius,
//! that gives every node in range an impulse by a stated law.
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
//! **A node's share.** `J = I · A` along `(p − centre) / r`, where `A = π · max(radius, 0.05 m)²`,
//! the footprint area ground contact uses ([`crate::terrain::MIN_FOOTPRINT_RADIUS`]). There is no
//! shielding in version 1: a node behind a wall takes the same impulse as one in the open.
//!
//! **Delivery.** At the command, as a force `J / Δt` for the coming step through
//! [`World::add_env_force`], so the solver, rigid bodies and the stress estimate take it like any
//! other force, and the force-jump wake never counts it as a host push. The node's speed change
//! `|J| / m` is clipped to the world's `max_speed` and the clip counted. A pinned, dead, packed or
//! frozen node, or one exactly at the centre, takes nothing. No beam is broken here: damage comes
//! from the solver breaking beams the impulse loads past their strain, as in any crash.
//!
//! **Wakes and events.** Every segment with a node reached wakes at the coming step with
//! [`WAKE_BLAST`], and every parked node reached unparks with it. At the start of the coming step
//! the core sends one [`EVENT_EXPLOSION`] per blast, before that step's other events: `index` is
//! the blast's row in that step's blast list (`rc_blast_ptr`), `value` its yield. The row holds
//! what the event cannot: [`BLAST_ROW`] numbers, see [`Blast::last`].
//!
//! **Hash.** A blast leaves no state of its own between steps beyond its pending event and its
//! row; its effect is the motion it starts, which the state hash already covers. A world with no
//! blast hashes and steps as before.

use crate::event::{Event, EVENT_EXPLOSION};
use crate::maths::{cbrt, exp, ln, PI};
use crate::pack::NODE_PACKED;
use crate::real::{Real, Vec3};
use crate::terrain::MIN_FOOTPRINT_RADIUS;
use crate::vessel::NO_VESSEL;
use crate::world::{World, NODE_ALIVE, NODE_FROZEN};

/// Wake reason: a blast reached one of the segment's nodes (plan 022, phase 22.1).
pub const WAKE_BLAST: u32 = 14;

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

/// Numbers per row of the blast list: centre x, y, z; yield (kg TNT); cut-off radius (m); vessel
/// (`u32::MAX` for none); nodes reached; nodes clipped; the impulse given, x, y, z (N·s); and the
/// sum of the impulses' sizes (N·s).
pub const BLAST_ROW: usize = 12;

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

/// The blast state. Saved; in no hash.
#[derive(Clone, Debug, Default)]
pub struct Blast {
    /// `EVENT_EXPLOSION`s waiting for their step.
    pub pending: Vec<Event>,
    /// The rows of the blasts sent since the last step, [`BLAST_ROW`] numbers each.
    pub rows: Vec<Real>,
    /// The rows of the blasts the last step started with: what `EVENT_EXPLOSION`'s index points
    /// into. Read by nothing in the step.
    pub last: Vec<Real>,
    /// Segments to wake with [`WAKE_BLAST`] at the coming step, ascending, once each.
    pub wake: Vec<u32>,
}

impl World {
    /// `CMD_BLAST`: a blast of `yield_kg` kg of TNT at `centre`, reaching nodes within `radius`
    /// metres (and within the law's [`Z_MAX`]). Refused, and nothing changed, for a centre that
    /// is not finite or a yield or radius that is not finite and above zero. Returns the number of
    /// nodes it gave an impulse.
    pub fn blast(&mut self, centre: Vec3, yield_kg: Real, radius: Real, vessel: u32) -> Option<u32> {
        let ok = |x: Real| x.is_finite() && x > 0.0;
        if !(centre.x.is_finite() && centre.y.is_finite() && centre.z.is_finite() && ok(yield_kg) && ok(radius)) {
            return None;
        }
        let w3 = cbrt(yield_kg);
        let reach = if radius < Z_MAX * w3 { radius } else { Z_MAX * w3 };
        let (mut nodes, mut clipped) = (0u32, 0u32);
        let mut total = Vec3::ZERO;
        let mut size = 0.0;
        let mut segs: Vec<u32> = Vec::new();
        for i in 0..self.pos.len() {
            let flags = self.node_flags[i];
            if flags & NODE_ALIVE == 0 || flags & (NODE_PACKED | NODE_FROZEN) != 0 || self.inv_mass[i] == 0.0 {
                continue;
            }
            let d = self.pos[i] - centre;
            let r = d.dot(d).sqrt();
            if !(r <= reach) || r == 0.0 {
                continue;
            }
            let rf = if self.radius[i] > MIN_FOOTPRINT_RADIUS { self.radius[i] } else { MIN_FOOTPRINT_RADIUS };
            let mut j = w3 * scaled_impulse(r / w3) * PI * rf * rf;
            if !(j > 0.0) {
                continue;
            }
            let dv = j * self.inv_mass[i];
            if dv > self.max_speed {
                j *= self.max_speed / dv;
                clipped += 1;
            }
            let jv = d * (j / r);
            self.add_env_force(i as u32, jv * (1.0 / crate::STEP_SECONDS));
            total = total + jv;
            size += j;
            nodes += 1;
            if self.park.ever {
                self.park.pending.push((i as u32, WAKE_BLAST));
            }
            if let Some(&s) = self.node_segment.get(i) {
                if s != crate::segment::NO_SEGMENT {
                    segs.push(s);
                }
            }
        }
        segs.sort_unstable();
        segs.dedup();
        for s in segs {
            if let Err(k) = self.blast.wake.binary_search(&s) {
                self.blast.wake.insert(k, s);
            }
        }
        let row = (self.blast.rows.len() / BLAST_ROW) as u32;
        let v = if vessel == NO_VESSEL { u32::MAX as Real } else { vessel as Real };
        self.blast.rows.extend_from_slice(&[
            centre.x, centre.y, centre.z, yield_kg, radius, v, nodes as Real, clipped as Real, total.x, total.y, total.z, size,
        ]);
        self.blast.pending.push(Event { kind: EVENT_EXPLOSION, index: row, step: self.step_count + 1, value: yield_kg });
        Some(nodes)
    }

    /// The start of a step: this step's blasts become the readable list and their events go out.
    pub(crate) fn blast_begin_step(&mut self) {
        if self.blast.pending.is_empty() && self.blast.last.is_empty() && self.blast.rows.is_empty() {
            return;
        }
        self.blast.last = core::mem::take(&mut self.blast.rows);
        self.events.append(&mut self.blast.pending);
    }
}
