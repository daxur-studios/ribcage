//! Break groups (plan 013, phase 13.5b), run on the world once per step after the islands are
//! merged. Kept out of `failure.rs`, whose code an island task runs and which must not see the world.

use crate::event::{Event, EVENT_BREAK};
use crate::real::Real;
use crate::world::{World, BEAM_ALIVE, BEAM_BROKEN, NO_GROUP};

/// True when every unbroken member of group `g` touches one of at most two nodes: what is left of
/// the group is a ball joint or a hinge, which carries no turning load, however many members it
/// still has. Orientation-free: the first unbroken member's two ends are tried in turn, and the
/// members missing that end must all share one node.
fn held_by_two_nodes(w: &World, g: u32) -> bool {
    let ends: Vec<(u32, u32)> = w.group_beams[g as usize]
        .iter()
        .map(|&k| k as usize)
        .filter(|&k| w.beam_group[k] == g && w.beam_flags[k] & BEAM_ALIVE != 0 && w.beam_flags[k] & BEAM_BROKEN == 0)
        .map(|k| (w.beam_a[k], w.beam_b[k]))
        .collect();
    let Some(&(u, v)) = ends.first() else { return true };
    [u, v].into_iter().any(|x| {
        let mut rest = ends.iter().filter(|e| e.0 != x && e.1 != x);
        match rest.next() {
            None => true,
            Some(&(p, q)) => {
                let all: Vec<&(u32, u32)> = rest.collect();
                all.iter().all(|e| e.0 == p || e.1 == p) || all.iter().all(|e| e.0 == q || e.1 == q)
            }
        }
    })
}

/// Break groups (plan 013, phase 13.5b): beams that fail together, such as the beams of one seam
/// between parts or one leg's crush bay. Beams carry only stretch, so a part left on one or two
/// nodes is a free joint, and nothing would ever load what is left of the joint to break it: in
/// a real joint the prying of the part tears the last fasteners. Once a step's breaks bring the
/// broken share of a group's live members to its `group_share` or more, the rest of the group
/// breaks too, each with a break event whose `value` is the beam's total strain. The rest also
/// breaks, whatever the share, once every unbroken member passes through at most two nodes
/// ([`held_by_two_nodes`]): the group then holds as a ball or a hinge, the strand itself.
///
/// Runs once per step on the world, after the merge, so it sees every island's breaks; it only
/// visits groups that one of this step's break events belongs to, in ascending group order, and
/// each group's members in ascending order. A beam is in at most one group, so a release never
/// cascades into another group within the step. A beam broken by `CMD_BREAK_BEAM` counts, but a
/// group is only looked at on a step one of its beams breaks under load.
pub fn group_break_pass(w: &mut World, step: u64) {
    if w.group_share.is_empty() {
        return;
    }
    let mut touched: Vec<u32> = w
        .events
        .iter()
        .filter(|e| e.kind == EVENT_BREAK)
        .map(|e| w.beam_group[e.index as usize])
        .filter(|&g| g != NO_GROUP)
        .collect();
    if touched.is_empty() {
        return;
    }
    touched.sort_unstable();
    touched.dedup();
    for g in touched {
        let gu = g as usize;
        let (mut live, mut broken) = (0u32, 0u32);
        for &k in &w.group_beams[gu] {
            let f = w.beam_flags[k as usize];
            if w.beam_group[k as usize] != g || f & BEAM_ALIVE == 0 {
                continue;
            }
            live += 1;
            if f & BEAM_BROKEN != 0 {
                broken += 1;
            }
        }
        if broken == live {
            continue;
        }
        if (broken as Real) < w.group_share[gu] * live as Real && !held_by_two_nodes(w, g) {
            continue;
        }
        for m in 0..w.group_beams[gu].len() {
            let k = w.group_beams[gu][m] as usize;
            if w.beam_group[k] != g || w.beam_flags[k] & BEAM_ALIVE == 0 || w.beam_flags[k] & BEAM_BROKEN != 0 {
                continue;
            }
            w.beam_flags[k] |= BEAM_BROKEN;
            w.last_lambda[k] = 0.0;
            let r0 = w.rest0[k];
            let len = (w.pos[w.beam_b[k] as usize] - w.pos[w.beam_a[k] as usize]).length();
            let value = if r0 > 0.0 { (len - r0) / r0 } else { 0.0 };
            w.events.push(Event { kind: EVENT_BREAK, index: k as u32, step, value });
        }
    }
}
