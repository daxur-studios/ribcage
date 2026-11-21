//! Island tasks (plan 008, phase 8.1). Each island of a step is solved by one call to
//! [`solve_island_task`], a pure function of the island's own buffer and the step's read-only
//! [`Shared`] settings: it finds the island's ground contacts, picks its substep count and runs the
//! solve. It never sees the world, so a task cannot read another task's output, and any thread
//! may run it. The step ([`crate::sim`]) builds the islands and `Shared`, hands the tasks to
//! [`run_tasks`], and merges the outputs on one thread in island order.
//!
//! [`run_tasks`] runs the tasks on `threads` threads (`std::thread::scope`, no new dependency;
//! islands handed out in a fixed order by an atomic counter, outputs stored by island index, never
//! by completion order). [`TaskOrder`] is a test setting that runs the tasks in a different fixed
//! order: with 1, 2 and 8 threads it is the proof that order and thread count change no bit.
//!
//! This module names no world type, and nothing it calls does (`core/tests/threads.rs` checks
//! the source).

use crate::contact::find_contacts;
use crate::event::Event;
use crate::island::Island;
use crate::real::{Real, Vec3};
use crate::solver::{solve_island, substep_count_with, SubstepRule};
use crate::terrain::Terrain;

/// How each island's substep count is chosen this step.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Substeps {
    /// By the rule from the island's own stiffest beam ([`substep_count_with`]).
    Rule(SubstepRule),
    /// Exactly this many (demos and comparisons).
    Fixed(u32),
}

/// What every island task of one step reads and nothing writes during the solve phase.
#[derive(Clone, Copy)]
pub struct Shared<'a> {
    /// The ground as it was at the step's start (deform grid included), if there is one.
    pub terrain: Option<&'a Terrain>,
    /// The world's speed limit for the movement clamp.
    pub max_speed: Real,
    /// The stress estimate is on: each task records its nodes' contact impulses.
    pub estimate: bool,
    pub substeps: Substeps,
}

/// What one island task returns. Events, counters and the freeze flag; the solved state itself
/// (positions, velocities, rest lengths, flags, bodies, joints, contact impulses and the contact
/// arrays the ground stamp reads) stays in the island's own buffer, which the merge copies back.
#[derive(Debug, Default, PartialEq)]
pub struct IslandOut {
    /// False for an island skipped because it holds a frozen node: nothing else is set.
    pub solved: bool,
    /// Events in ascending beam order, `step` left at zero for the merge to stamp.
    pub events: Vec<Event>,
    /// Nodes clamped to the speed limit at least once this step.
    pub clamped: u32,
    /// The island hit a bad number and was frozen (the merge flags its movable nodes).
    pub frozen: bool,
    /// The substep count the island used.
    pub substeps: u32,
    /// Node and beam-midpoint ground contacts found for the step.
    pub contacts: u32,
    pub beam_contacts: u32,
}

/// Solves one island for one step: ground contacts, substep count, solve. A pure function of
/// `isl` and `shared`; an island marked `skipped` is left untouched.
pub fn solve_island_task(isl: &mut Island, shared: &Shared) -> IslandOut {
    if isl.skipped {
        return IslandOut::default();
    }
    if let Some(terrain) = shared.terrain {
        find_contacts(isl, terrain);
    }
    if shared.estimate {
        // Asks the solver to read off each node's contact impulse (output only).
        isl.contact_impulse = vec![Vec3::ZERO; isl.node_world.len()];
    }
    let n = match shared.substeps {
        Substeps::Rule(rule) => substep_count_with(isl, rule),
        Substeps::Fixed(n) => n,
    };
    let out = solve_island(isl, n, shared.max_speed);
    IslandOut {
        solved: true,
        events: out.events,
        clamped: out.clamped,
        frozen: out.frozen,
        substeps: n,
        contacts: isl.contact_node.len() as u32,
        beam_contacts: isl.beam_contact.len() as u32,
    }
}

/// The order tasks are started in. Results never depend on it; only the tests change it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TaskOrder {
    /// Ascending island order (the default).
    #[default]
    Forward,
    /// Descending island order.
    Reversed,
    /// A fixed shuffle of the island order from this seed (a counter-based mix, no global state).
    Permuted(u64),
}

/// The order of the `n` island indices tasks are started in.
pub fn task_order(n: usize, order: TaskOrder) -> Vec<usize> {
    let mut idx: Vec<usize> = (0..n).collect();
    match order {
        TaskOrder::Forward => {}
        TaskOrder::Reversed => idx.reverse(),
        TaskOrder::Permuted(seed) => {
            // Fisher-Yates driven by SplitMix64 on a counter: the same seed gives the same order.
            for i in (1..n).rev() {
                let r = splitmix(seed.wrapping_add(i as u64));
                idx.swap(i, (r % (i as u64 + 1)) as usize);
            }
        }
    }
    idx
}

fn splitmix(x: u64) -> u64 {
    let mut z = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

/// Runs every island's task and returns the outputs by island index. With `threads` above one
/// (natively), the calling thread and `threads − 1` scoped threads take islands from one atomic
/// counter over [`task_order`]; each task locks only its own island, so the solve is the same
/// arithmetic on any thread. In WebAssembly (no threads in this build) and with one thread the
/// tasks run on the calling thread, in the same order.
pub fn run_tasks(islands: &mut [Island], shared: &Shared, threads: u32, order: TaskOrder) -> Vec<IslandOut> {
    let n = islands.len();
    let start = task_order(n, order);
    let workers = (threads.max(1) as usize).min(n);
    if workers <= 1 || cfg!(target_arch = "wasm32") {
        return run_sequential(islands, shared, &start);
    }
    run_threaded(islands, shared, workers, &start)
}

fn run_sequential(islands: &mut [Island], shared: &Shared, start: &[usize]) -> Vec<IslandOut> {
    let mut outs: Vec<IslandOut> = (0..islands.len()).map(|_| IslandOut::default()).collect();
    for &i in start {
        outs[i] = solve_island_task(&mut islands[i], shared);
    }
    outs
}

#[cfg(not(target_arch = "wasm32"))]
fn run_threaded(islands: &mut [Island], shared: &Shared, workers: usize, start: &[usize]) -> Vec<IslandOut> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;
    let slots: Vec<Mutex<(&mut Island, IslandOut)>> =
        islands.iter_mut().map(|isl| Mutex::new((isl, IslandOut::default()))).collect();
    let next = AtomicUsize::new(0);
    let work = || loop {
        let k = next.fetch_add(1, Ordering::Relaxed);
        let Some(&i) = start.get(k) else { break };
        let mut slot = slots[i].lock().expect("an island task panicked");
        let (isl, out) = &mut *slot;
        *out = solve_island_task(isl, shared);
    };
    std::thread::scope(|s| {
        for _ in 1..workers {
            s.spawn(work);
        }
        work();
    });
    slots
        .into_iter()
        .map(|m| m.into_inner().expect("an island task panicked").1)
        .collect()
}

#[cfg(target_arch = "wasm32")]
fn run_threaded(islands: &mut [Island], shared: &Shared, _workers: usize, start: &[usize]) -> Vec<IslandOut> {
    // `std::thread::spawn` panics in this build; never reached (`run_tasks` checks first).
    run_sequential(islands, shared, start)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_order_is_a_permutation() {
        for n in [0usize, 1, 2, 7, 16, 100] {
            for order in [TaskOrder::Forward, TaskOrder::Reversed, TaskOrder::Permuted(1), TaskOrder::Permuted(0xdead_beef)] {
                let mut o = task_order(n, order);
                o.sort_unstable();
                assert_eq!(o, (0..n).collect::<Vec<_>>());
            }
        }
        assert_eq!(task_order(4, TaskOrder::Reversed), vec![3, 2, 1, 0]);
        assert_ne!(task_order(16, TaskOrder::Permuted(7)), task_order(16, TaskOrder::Forward));
        assert_eq!(task_order(16, TaskOrder::Permuted(7)), task_order(16, TaskOrder::Permuted(7)));
    }
}
