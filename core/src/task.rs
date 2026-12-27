//! Island tasks (plan 008, phase 8.1). Each island of a step is solved by one call to
//! [`solve_island_task`], a pure function of the island's own buffer and the step's read-only
//! [`Shared`] settings: it finds the island's ground contacts, picks its substep count and runs the
//! solve. It never sees the world, so a task cannot read another task's output, and any thread
//! may run it. The step ([`crate::sim`]) builds the islands and `Shared`, hands the tasks to
//! [`run_tasks`], and merges the outputs on one thread in island order.
//!
//! [`run_tasks`] runs the tasks on `threads` threads of a [`Pool`] the world keeps between steps
//! (no new dependency; islands handed out in a fixed order by an atomic counter, outputs stored by
//! island index, never by completion order). By default the largest islands start first
//! ([`TaskOrder::Longest`]), so a big island's tail is not left running alone at the end. The other
//! [`TaskOrder`]s are test settings: with 1, 2 and 8 threads they are the proof that order and
//! thread count change no bit.
//!
//! Each task also makes its island's ground-stamp requests (phase 8.2) from its own buffer, the
//! positions after its last substep, which are the bits the merge copies back; the merge applies
//! every island's requests together in island order.
//!
//! This module names no world type, and nothing it calls does (`core/tests/threads.rs` checks
//! the source).

use crate::contact::find_contacts_with_waves;
use crate::event::Event;
use crate::island::Island;
use crate::real::{Real, Vec3};
use crate::solver::{solve_island, substep_count_with, SubstepRule};
use crate::terrain::{Ground, Stamp};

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
    /// The ground as it was at the step's start (deform grid included), if there is one: flat
    /// terrain or the planet's sphere (phase 20.3).
    pub ground: Option<Ground<'a>>,
    /// The world's speed limit for the movement clamp.
    pub max_speed: Real,
    /// The stress estimate is on: each task records its nodes' contact impulses.
    pub estimate: bool,
    pub substeps: Substeps,
    /// Active ground waves for this step (empty when none are running).
    pub ground_waves: &'a [crate::ground_wave::GroundWave],
    /// Step index (`world.step_count`) for ground wave sampling.
    pub step: u64,
}

/// What one island task returns. Events, ground-stamp requests, counters and the freeze flag; the
/// solved state itself (positions, velocities, rest lengths, flags, bodies, joints and contact
/// impulses) stays in the island's own buffer, which the merge copies back.
#[derive(Debug, Default, PartialEq)]
pub struct IslandOut {
    /// False for an island skipped because it holds a frozen node: nothing else is set.
    pub solved: bool,
    /// Events in ascending beam order, `step` left at zero for the merge to stamp.
    pub events: Vec<Event>,
    /// Nodes clamped to the speed limit at least once this step.
    pub clamped: u32,
    /// Sum over the step of the normal impulse of craft contacts inside one vessel (plan 016),
    /// N·s. Read off only.
    pub self_impulse: Real,
    /// The island hit a bad number and was frozen (the merge flags its movable nodes).
    pub frozen: bool,
    /// The substep count the island used.
    pub substeps: u32,
    /// Node and beam-midpoint ground contacts found for the step.
    pub contacts: u32,
    pub beam_contacts: u32,
    /// Requests to lower the deform grid, node contacts in contact order then beam-midpoint
    /// contacts (phase 8.2). Empty without a grid.
    pub stamps: Vec<Stamp>,
}

/// Solves one island for one step: ground contacts, substep count, solve. A pure function of
/// `isl` and `shared`; an island marked `skipped` is left untouched. The same as
/// [`prepare_island`], then [`solve_prepared`], then [`stamp_requests`].
pub fn solve_island_task(isl: &mut Island, shared: &Shared) -> IslandOut {
    if isl.skipped {
        return IslandOut::default();
    }
    prepare_island(isl, shared);
    let mut out = solve_prepared(isl, shared.max_speed, shared.substeps);
    out.stamps = match shared.ground {
        Some(g) if g.deforms() => stamp_requests(isl, &g),
        _ => Vec::new(),
    };
    out
}

/// The part of a task that reads the ground (phase 8.11 split it off): the island's ground
/// contacts, and its contact-impulse buffer sized when the estimate asks for it. What is left,
/// [`solve_prepared`], reads only the island, so a worker can run it on a copy without the
/// terrain.
pub fn prepare_island(isl: &mut Island, shared: &Shared) {
    if let Some(ground) = shared.ground {
        find_contacts_with_waves(isl, ground, shared.ground_waves, shared.step);
    }
    // Set gait targets while the terrain under the swinging feet is still available.
    // The prepared joint settings travel to the worker with the island.
    if !isl.chars.is_empty() {
        crate::character::drive_legs(isl, shared.ground);
    }
    if shared.estimate {
        // Asks the solver to read off each node's contact impulse (output only).
        isl.contact_impulse = vec![Vec3::ZERO; isl.node_world.len()];
        // And the damping pass's velocity change (phase 13.6b), the estimate's reference reads it.
        isl.damp_dv = vec![Vec3::ZERO; isl.node_world.len()];
        // And each beam's step-mean spring force (13.6b), the reference's other half.
        isl.mean_lambda = vec![0.0; isl.beam_world.len()];
    }
}

/// The substep count and the solve of a prepared island; `stamps` is left empty.
pub fn solve_prepared(isl: &mut Island, max_speed: Real, substeps: Substeps) -> IslandOut {
    let n = match substeps {
        Substeps::Rule(rule) => substep_count_with(isl, rule),
        Substeps::Fixed(n) => n,
    };
    let out = solve_island(isl, n, max_speed);
    IslandOut {
        solved: true,
        events: out.events,
        clamped: out.clamped,
        self_impulse: out.self_impulse,
        frozen: out.frozen,
        substeps: n,
        contacts: isl.contact_node.len() as u32,
        beam_contacts: isl.beam_contact.len() as u32,
        stamps: Vec::new(),
    }
}

/// The island's requests to the deform grid (plan 007, phase 7.2; made here since 8.2): one per
/// soft contact that pressed above its ground's bearing, from its normal impulse over the step
/// and its place after the solve. A node contact stamps at the node, a beam-midpoint contact at
/// the midpoint with the smaller end radius. Positions are the island's own, after its last
/// substep: the same bits the merge copies back to the world.
pub fn stamp_requests(isl: &Island, ground: &Ground) -> Vec<Stamp> {
    let mut stamps = Vec::new();
    for c in 0..isl.contact_node.len() {
        let k = isl.contact_node[c] as usize;
        let p = isl.pos[k];
        if let Some(s) = ground.contact_stamp(isl.contact_material[c], p, isl.radius[k], isl.contact_jn[c]) {
            stamps.push(s);
        }
    }
    for c in 0..isl.beam_contact.len() {
        let k = isl.beam_contact[c] as usize;
        let (a, b) = isl.beam_ends(k);
        let (a, b) = (a as usize, b as usize);
        let p = isl.ground_point(c, isl.pos[a], isl.pos[b]);
        let r = if isl.radius[a] < isl.radius[b] { isl.radius[a] } else { isl.radius[b] };
        if let Some(s) = ground.contact_stamp(isl.beam_contact_material[c], p, r, isl.beam_contact_jn[c]) {
            stamps.push(s);
        }
    }
    stamps.extend(crate::wheel::wheel_stamps(isl, ground, &|k| isl.pos[k]));
    stamps
}

/// The order tasks are started in. Results never depend on it; the tests change it to prove that.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TaskOrder {
    /// Largest island first by [`island_weight`], ties in ascending island order (the default
    /// since the B3 follow-up of phase 8.13).
    #[default]
    Longest,
    /// Ascending island order (the default before the B3 follow-up).
    Forward,
    /// Descending island order.
    Reversed,
    /// A fixed shuffle of the island order from this seed (a counter-based mix, no global state).
    Permuted(u64),
}

/// A guess at an island's solve time, read only to pick [`TaskOrder::Longest`]'s order: its beams,
/// nodes, joints and craft contacts. Never reaches a result.
pub fn island_weight(isl: &Island) -> usize {
    if isl.skipped {
        return 0;
    }
    isl.beam_a.len() + isl.node_world.len() + 4 * isl.joint_world.len() + 2 * isl.wheel_world.len() + 2 * isl.craft_radius.len() + 6 * isl.solid.len() + isl.body_world.len()
}

/// The order of the `n` island indices tasks are started in. `weight` is read only for
/// [`TaskOrder::Longest`].
pub fn task_order_by(n: usize, order: TaskOrder, weight: impl Fn(usize) -> usize) -> Vec<usize> {
    let mut idx: Vec<usize> = (0..n).collect();
    match order {
        TaskOrder::Longest => {
            let w: Vec<usize> = (0..n).map(weight).collect();
            // A stable sort: equal weights keep ascending island order.
            idx.sort_by(|&a, &b| w[b].cmp(&w[a]));
        }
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

/// [`task_order_by`] with every weight equal: [`TaskOrder::Longest`] is then ascending order.
pub fn task_order(n: usize, order: TaskOrder) -> Vec<usize> {
    task_order_by(n, order, |_| 0)
}

fn splitmix(x: u64) -> u64 {
    let mut z = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

/// Runs every island's task and returns the outputs by island index. With `threads` above one
/// (natively), the calling thread and `threads − 1` threads of `pool` take islands from one atomic
/// counter over [`task_order_by`]; each task locks only its own island, so the solve is the same
/// arithmetic on any thread. In WebAssembly (no threads in this build) and with one thread the
/// tasks run on the calling thread, in the same order.
pub fn run_tasks(islands: &mut [Island], shared: &Shared, pool: &mut Pool, threads: u32, order: TaskOrder) -> Vec<IslandOut> {
    run_tasks_timed(islands, shared, pool, threads, order).0
}

/// [`run_tasks`], and each task's own wall time by island index (nanoseconds, 0 in WebAssembly)
/// for the benchmark's profile.
pub fn run_tasks_timed(
    islands: &mut [Island],
    shared: &Shared,
    pool: &mut Pool,
    threads: u32,
    order: TaskOrder,
) -> (Vec<IslandOut>, Vec<u64>) {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;
    let n = islands.len();
    let start = task_order_by(n, order, |i| island_weight(&islands[i]));
    let workers = pool.ready(threads, n);
    if workers <= 1 {
        let mut outs: Vec<IslandOut> = (0..n).map(|_| IslandOut::default()).collect();
        let mut nanos = vec![0u64; n];
        for &i in &start {
            (outs[i], nanos[i]) = timed_task(&mut islands[i], shared);
        }
        return (outs, nanos);
    }
    let slots: Vec<Mutex<(&mut Island, IslandOut, u64)>> =
        islands.iter_mut().map(|isl| Mutex::new((isl, IslandOut::default(), 0))).collect();
    let next = AtomicUsize::new(0);
    pool.run(workers, &|| loop {
        let k = next.fetch_add(1, Ordering::Relaxed);
        let Some(&i) = start.get(k) else { break };
        let mut slot = slots[i].lock().expect("an island task panicked");
        let (isl, out, ns) = &mut *slot;
        (*out, *ns) = timed_task(isl, shared);
    });
    slots
        .into_iter()
        .map(|m| {
            let (_, out, ns) = m.into_inner().expect("an island task panicked");
            (out, ns)
        })
        .unzip()
}

fn timed_task(isl: &mut Island, shared: &Shared) -> (IslandOut, u64) {
    let mut sw = crate::clock::Stopwatch::start();
    let out = solve_island_task(isl, shared);
    (out, sw.lap())
}

/// `f` over the items `0..n` cut into `chunks` ranges, the ranges run on `workers` threads of
/// `pool`, and the results joined in range order (the B3 serial-share follow-up). `f(lo, hi)` must
/// give, for each item in order, what it gives for that item alone: then the joined list is the
/// one `f(0, n)` gives, item for item, on any number of threads and whichever thread took a range.
pub fn par_chunks<T: Send>(
    pool: &Pool,
    workers: usize,
    n: usize,
    chunks: usize,
    f: &(dyn Fn(usize, usize) -> Vec<T> + Sync),
) -> Vec<T> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;
    let chunks = chunks.clamp(1, n.max(1));
    if workers <= 1 || chunks <= 1 {
        return f(0, n);
    }
    let bound = |c: usize| c * n / chunks;
    let slots: Vec<Mutex<Vec<T>>> = (0..chunks).map(|_| Mutex::new(Vec::new())).collect();
    let next = AtomicUsize::new(0);
    pool.run(workers, &|| loop {
        let c = next.fetch_add(1, Ordering::Relaxed);
        if c >= chunks {
            break;
        }
        let out = f(bound(c), bound(c + 1));
        *slots[c].lock().expect("a search chunk panicked") = out;
    });
    let mut all = Vec::new();
    for s in slots {
        all.extend(s.into_inner().expect("a search chunk panicked"));
    }
    all
}

/// Worker threads kept for the life of a world (the B3 follow-up of phase 8.13: spawning three
/// scoped threads cost about 0.2 ms a step). [`Pool::run`] hands one job to the calling thread and
/// `workers − 1` pool threads and returns only when every one of them has finished it, so the job
/// may borrow from the caller's stack as a scoped thread's would. A pool decides nothing: which
/// thread runs which item never reaches a result. In WebAssembly it holds no threads and every job
/// runs on the calling thread.
#[derive(Default)]
pub struct Pool {
    #[cfg(not(target_arch = "wasm32"))]
    inner: Option<native::Threads>,
}

impl Pool {
    pub fn new() -> Self {
        Pool::default()
    }

    /// How many threads (the caller included) a job of `jobs` items runs on for a world set to
    /// `threads`, with the pool grown to match. 1 means "on the calling thread alone".
    pub fn ready(&mut self, threads: u32, jobs: usize) -> usize {
        let want = (threads.max(1) as usize).min(jobs);
        #[cfg(not(target_arch = "wasm32"))]
        {
            if want <= 1 {
                return 1;
            }
            let have = self.inner.as_ref().map_or(0, |t| t.count());
            if have < want - 1 {
                // Grown only. The old threads are joined first; no job is in flight between steps.
                self.inner = None;
                self.inner = Some(native::Threads::spawn(want - 1));
            }
            want
        }
        #[cfg(target_arch = "wasm32")]
        {
            let _ = want;
            1
        }
    }

    /// Runs `job` on the calling thread and on `workers − 1` pool threads (after [`Pool::ready`]
    /// returned at least `workers`), and returns once all of them have returned from it. A panic
    /// on any of them is raised here, after all have finished.
    pub fn run(&self, workers: usize, job: &(dyn Fn() + Sync)) {
        #[cfg(not(target_arch = "wasm32"))]
        if workers > 1 {
            if let Some(t) = self.inner.as_ref() {
                t.run(workers - 1, job);
                return;
            }
        }
        let _ = workers;
        job();
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    use std::panic::{catch_unwind, resume_unwind, AssertUnwindSafe};
    use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
    use std::sync::{Arc, Condvar, Mutex};
    use std::thread::JoinHandle;

    /// A job's address with its lifetime removed. Only [`Threads::run`] makes one, and it does not
    /// return while any thread can still call it.
    #[derive(Clone, Copy)]
    struct Job(*const (dyn Fn() + Sync + 'static));
    // SAFETY: the pointee is `Sync`, and `Threads::run` keeps it alive while any thread holds it.
    unsafe impl Send for Job {}

    struct State {
        job: Option<Job>,
        /// Pool threads that take this job: the first `wanted` by thread number.
        wanted: usize,
        quit: bool,
    }

    struct Shared {
        state: Mutex<State>,
        wake: Condvar,
        /// Bumped once per job; a thread looks at each generation once.
        generation: AtomicU64,
        /// Pool threads still inside the current job.
        running: AtomicUsize,
        idle: Mutex<()>,
        done: Condvar,
        panicked: AtomicBool,
    }

    pub(super) struct Threads {
        shared: Arc<Shared>,
        handles: Vec<JoinHandle<()>>,
    }

    /// How long a thread spins for the next job, or the caller for the last helper, before it
    /// sleeps. A step runs its jobs well under a millisecond apart, and a sleeping thread takes
    /// tens of microseconds to wake.
    const SPIN: std::time::Duration = std::time::Duration::from_micros(300);

    impl Threads {
        pub(super) fn spawn(count: usize) -> Threads {
            let shared = Arc::new(Shared {
                state: Mutex::new(State { job: None, wanted: 0, quit: false }),
                wake: Condvar::new(),
                generation: AtomicU64::new(0),
                running: AtomicUsize::new(0),
                idle: Mutex::new(()),
                done: Condvar::new(),
                panicked: AtomicBool::new(false),
            });
            let handles = (0..count)
                .map(|k| {
                    let sh = Arc::clone(&shared);
                    std::thread::Builder::new()
                        .name(format!("island-{}", k + 1))
                        .spawn(move || worker(&sh, k))
                        .expect("cannot start an island thread")
                })
                .collect();
            Threads { shared, handles }
        }

        pub(super) fn count(&self) -> usize {
            self.handles.len()
        }

        pub(super) fn run(&self, helpers: usize, job: &(dyn Fn() + Sync)) {
            let helpers = helpers.min(self.handles.len());
            let sh = &*self.shared;
            let ptr: *const (dyn Fn() + Sync + '_) = job;
            // SAFETY: only the lifetime changes. This function returns after `running` is back to
            // zero, and a pool thread lowers it only after its last call into the job.
            let ptr: *const (dyn Fn() + Sync + 'static) = unsafe { std::mem::transmute(ptr) };
            {
                let mut st = sh.state.lock().unwrap();
                st.job = Some(Job(ptr));
                st.wanted = helpers;
                sh.running.store(helpers, Ordering::SeqCst);
                sh.generation.fetch_add(1, Ordering::SeqCst);
            }
            sh.wake.notify_all();
            let mine = catch_unwind(AssertUnwindSafe(job));
            let t0 = std::time::Instant::now();
            while sh.running.load(Ordering::Acquire) != 0 && t0.elapsed() < SPIN {
                std::hint::spin_loop();
            }
            if sh.running.load(Ordering::Acquire) != 0 {
                let mut g = sh.idle.lock().unwrap();
                while sh.running.load(Ordering::Acquire) != 0 {
                    g = sh.done.wait(g).unwrap();
                }
            }
            sh.state.lock().unwrap().job = None;
            if let Err(e) = mine {
                resume_unwind(e);
            }
            if sh.panicked.swap(false, Ordering::SeqCst) {
                panic!("an island task panicked on a pool thread");
            }
        }
    }

    fn worker(sh: &Shared, k: usize) {
        let mut seen = 0u64;
        loop {
            // Spin briefly for the next generation, then sleep on the condition variable.
            let t0 = std::time::Instant::now();
            while sh.generation.load(Ordering::Acquire) == seen && t0.elapsed() < SPIN {
                std::hint::spin_loop();
            }
            let job = {
                let mut st = sh.state.lock().unwrap();
                while sh.generation.load(Ordering::Acquire) == seen && !st.quit {
                    st = sh.wake.wait(st).unwrap();
                }
                if st.quit {
                    return;
                }
                seen = sh.generation.load(Ordering::Acquire);
                if k >= st.wanted {
                    continue;
                }
                st.job.expect("a job is set while its generation runs")
            };
            // SAFETY: `Threads::run` keeps the job alive until `running` reaches zero below.
            let r = catch_unwind(AssertUnwindSafe(|| unsafe { (*job.0)() }));
            if r.is_err() {
                sh.panicked.store(true, Ordering::SeqCst);
            }
            if sh.running.fetch_sub(1, Ordering::AcqRel) == 1 {
                let _g = sh.idle.lock().unwrap();
                sh.done.notify_all();
            }
        }
    }

    impl Drop for Threads {
        fn drop(&mut self) {
            self.shared.state.lock().unwrap().quit = true;
            self.shared.wake.notify_all();
            for h in self.handles.drain(..) {
                let _ = h.join();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_order_is_a_permutation() {
        for n in [0usize, 1, 2, 7, 16, 100] {
            for order in [TaskOrder::Longest, TaskOrder::Forward, TaskOrder::Reversed, TaskOrder::Permuted(1), TaskOrder::Permuted(0xdead_beef)] {
                let mut o = task_order(n, order);
                o.sort_unstable();
                assert_eq!(o, (0..n).collect::<Vec<_>>());
            }
        }
        assert_eq!(task_order(4, TaskOrder::Reversed), vec![3, 2, 1, 0]);
        assert_ne!(task_order(16, TaskOrder::Permuted(7)), task_order(16, TaskOrder::Forward));
        assert_eq!(task_order(16, TaskOrder::Permuted(7)), task_order(16, TaskOrder::Permuted(7)));
        let w = [3usize, 9, 3, 0, 9];
        assert_eq!(task_order_by(5, TaskOrder::Longest, |i| w[i]), vec![1, 4, 0, 2, 3]);
    }

    #[test]
    fn a_pool_runs_every_item_once_over_many_jobs() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let mut pool = Pool::new();
        for job in 0..300usize {
            let threads = [1u32, 2, 4, 8][job % 4];
            let items = 1 + job % 37;
            let w = pool.ready(threads, items);
            let next = AtomicUsize::new(0);
            let hits: Vec<AtomicUsize> = (0..items).map(|_| AtomicUsize::new(0)).collect();
            pool.run(w, &|| loop {
                let k = next.fetch_add(1, Ordering::Relaxed);
                let Some(h) = hits.get(k) else { break };
                h.fetch_add(1, Ordering::Relaxed);
            });
            assert!(hits.iter().all(|h| h.load(Ordering::Relaxed) == 1));
        }
    }
}
