//! Decouplers (plan 021, phase 21.3): a break group fired by command, with a stated push.
//!
//! A decoupler is a seam of beams in one break group (the host's decoupler part). Firing it breaks
//! every live member at once, as `CMD_BREAK_BEAM` would one by one, so the split into vessels is
//! the existing connectivity split at the coming step. Then the push: an explicit impulse pair
//! along a stated direction `d`. Each member's two ends are sorted by which lies further along
//! `d`; the ends behind get `−J d` shared evenly, the ends ahead `+J d` shared evenly, as forces
//! that last the coming step (`J / Δt`), so the solver, sleeping and rigid bodies see an ordinary
//! external force. The pair sums to zero, so the push adds no momentum; it does add energy, the
//! only energy fuel and staging add on purpose. Its size is logged as the impulse `J` in an
//! [`EVENT_STAGED`], sent at the start of the coming step.

use crate::event::{Event, EVENT_STAGED};
use crate::real::{Real, Vec3};
use crate::world::{World, BEAM_ALIVE, BEAM_BROKEN};

impl World {
    /// Fires break group `group` with a push of `impulse` newton-seconds along `dir` (any length
    /// above zero; it is made a unit vector). Refused, and nothing changed, for an unknown group, a
    /// group with no unbroken live member, an impulse below zero or not finite, a direction of zero
    /// length or not finite, or a member end that is ahead along `dir` in one member and behind in
    /// another (or level with its other end).
    pub fn fire_decoupler(&mut self, group: u32, impulse: Real, dir: Vec3) -> bool {
        let g = group as usize;
        if g >= self.group_share.len() || !(impulse.is_finite() && impulse >= 0.0) {
            return false;
        }
        let len2 = dir.dot(dir);
        if !(len2.is_finite() && len2 > 0.0) {
            return false;
        }
        let d = dir * (1.0 / len2.sqrt());
        let members: Vec<usize> = self.group_beams[g]
            .iter()
            .map(|&k| k as usize)
            .filter(|&k| self.beam_group[k] == group && self.beam_flags[k] & BEAM_ALIVE != 0)
            .collect();
        if !members.iter().any(|&k| self.beam_flags[k] & BEAM_BROKEN == 0) {
            return false;
        }
        // The ends behind and ahead, each ascending and once.
        let mut behind: Vec<u32> = Vec::new();
        let mut ahead: Vec<u32> = Vec::new();
        for &k in &members {
            let (a, b) = (self.beam_a[k], self.beam_b[k]);
            let along = (self.pos[b as usize] - self.pos[a as usize]).dot(d);
            let (back, front) = if along > 0.0 {
                (a, b)
            } else if along < 0.0 {
                (b, a)
            } else {
                return false;
            };
            behind.push(back);
            ahead.push(front);
        }
        behind.sort_unstable();
        behind.dedup();
        ahead.sort_unstable();
        ahead.dedup();
        if behind.iter().any(|n| ahead.binary_search(n).is_ok()) {
            return false;
        }
        for &k in &members {
            if self.beam_flags[k] & BEAM_BROKEN == 0 {
                self.beam_flags[k] |= BEAM_BROKEN;
                self.last_lambda[k] = 0.0;
                self.act_beam_broke(k as u32);
            }
        }
        self.vessel_structure_changed();
        if impulse > 0.0 {
            let force = impulse / crate::STEP_SECONDS;
            let back = d * (-force / behind.len() as Real);
            let front = d * (force / ahead.len() as Real);
            for &n in &behind {
                self.add_force(n, back);
            }
            for &n in &ahead {
                self.add_force(n, front);
            }
        }
        self.fuel.staged.push(Event { kind: EVENT_STAGED, index: group, step: self.step_count + 1, value: impulse });
        true
    }
}
