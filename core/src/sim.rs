//! The fixed 60 Hz step and the state hash. The solve itself is in [`crate::solver`].
//! Islands and nodes visited in ascending index order (determinism list).

use crate::body::NO_BODY;
use crate::event::Event;
use crate::island::{build_islands_on, copy_back};
use crate::real::{Real, Vec3};
use crate::solver::SubstepRule;
use crate::task::{run_tasks_timed, Shared, Substeps};
use crate::thrust::apply_thrust;
use crate::world::{World, NODE_FROZEN};

/// The flat world's gravity, `(0, −9.81, 0)`, for callers on a path that has already checked
/// there is no planet (the flat body prediction, the flat energy) and for tests. Code that runs on a planet calls [`crate::planet::gravity_at`] with the world's
/// or the island's planet.
pub fn gravity_at(_pos: Vec3) -> Vec3 {
    crate::planet::FLAT_GRAVITY
}

/// Advances the world by one fixed step in deterministic mode: each island gets its
/// rule-based substep count ([`substep_count`]). Returns the largest count any island used.
pub fn step(world: &mut World) -> u32 {
    step_inner(world, Choice::Rule(SubstepRule::DEFAULT)).max_substeps
}

/// What one step did, for the benchmark and debug overlays. Read-only bookkeeping.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StepStats {
    /// Islands solved (frozen islands are skipped and not counted).
    pub islands: u32,
    /// Largest substep count any island used.
    pub max_substeps: u32,
    /// Sum over islands of substeps times beams: the number of beam solves done.
    pub beam_solves: u64,
    /// Ground contacts found this step, over all solved islands (each is solved every substep).
    pub contacts: u32,
    /// Beam-midpoint ground contacts found this step (phase 3.3), counted the same way.
    pub beam_contacts: u32,
    /// Requests to lower the deform grid made this step, over all solved islands (phase 8.2).
    pub stamp_requests: u32,
    /// Craft-against-craft pairs the contact search listed this step (phase 8.4); 0 in a world
    /// with no collide data.
    pub craft_pairs: u32,
    /// Craft contacts solved this step (phase 8.5): listed pairs with both sides in one solved
    /// island.
    pub craft_contacts: u32,
    /// Wall time of the vessel id guarantee and the search, nanoseconds (0 in WebAssembly, where
    /// there is no clock, and in a world with no collide data). Not state.
    pub search_nanos: u64,
    /// Wall time of each part of the step, for the benchmark's profile (B3 follow-up). Not state.
    pub profile: Profile,
}

/// Wall time of the parts of one step, nanoseconds; 0 in WebAssembly. Read-only bookkeeping: no
/// number here reaches the state or any decision of the step.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Profile {
    /// Sleep wakes, the estimate's start, thrust, aero, buoyancy, water drag, joints.
    pub forces: u64,
    /// The feeds' draw and the tank nodes' new masses (plan 021, phase 21.6); not in `forces`.
    pub fuel: u64,
    /// Vessel ids and the contact search (the same span as `search_nanos`).
    pub search: u64,
    /// Touched sleepers woken and touching craft joined (phase 8.6).
    pub touch: u64,
    /// Islands built and frozen ones marked.
    pub build: u64,
    /// The island tasks, wall time from the first start to the last finish.
    pub tasks: u64,
    /// The sum of every task's own time, and the longest single task.
    pub task_sum: u64,
    pub task_max: u64,
    /// The merge loop: copy back, events, impulses, stamp requests queued.
    pub merge: u64,
    /// The structural damping pass (Plan 013's E7): its pieces found in `build` and the pass in
    /// the tasks, summed over islands (so part of `build` and `task_sum`, not added to them).
    pub damp: u64,
    /// Stamps, breaches, flooding, vessels, the estimate and sleeping, forces cleared.
    pub after: u64,
}

/// Same as [`step`] with an explicit substep rule, and a report. `SubstepRule::DEFAULT` is
/// bit-identical to [`step`]; other rules are for pricing and comparing (ER 001, phase 1.7).
pub fn step_with_rule(world: &mut World, rule: SubstepRule) -> StepStats {
    step_inner(world, Choice::Rule(rule))
}

enum Choice {
    Rule(SubstepRule),
    Fixed(u32),
}

impl Choice {
    fn substeps(self) -> Substeps {
        match self {
            Choice::Rule(rule) => Substeps::Rule(rule),
            Choice::Fixed(n) => Substeps::Fixed(n),
        }
    }
}

/// Same as [`step`], but every island uses exactly `substeps`. For demos and tests that
/// compare substep counts; not the deterministic default.
pub fn step_with_substeps(world: &mut World, substeps: u32) -> u32 {
    step_inner(world, Choice::Fixed(substeps.max(1))).max_substeps
}

fn step_inner(world: &mut World, choice: Choice) -> StepStats {
    step_with_environment(world, choice.substeps(), None)
}

pub(crate) fn step_in_frame(world: &mut World, frame: &crate::frame::Frame) -> u32 {
    step_with_environment(world, Substeps::Rule(SubstepRule::DEFAULT), Some(frame)).max_substeps
}

fn uniform(wind: Vec3) -> impl Fn(Vec3) -> Vec3 {
    move |_| wind
}

fn step_with_environment(world: &mut World, substeps: Substeps, frame: Option<&crate::frame::Frame>) -> StepStats {
    world.cylinder_air = None;
    if world.weather.enabled() || !world.blast_winds.is_empty() {
        let field = world.wind_field();
        return step_in_air(world, substeps, frame, &|p| field.velocity(p));
    }
    let wind = uniform(world.air.wind);
    step_in_air(world, substeps, frame, &wind)
}

/// One fixed step with an externally supplied wind velocity in world axes (m/s).
/// Supply a pure function of position for this tick, including any base wind.
/// Like frame motion this input belongs to the caller, outside saves and tapes.
/// For active craft only. A field update does not wake parked groups.
pub fn step_with_wind(world: &mut World, wind: impl Fn(Vec3) -> Vec3) -> u32 {
    world.cylinder_air = None;
    step_in_air(world, Substeps::Rule(SubstepRule::DEFAULT), None, &wind).max_substeps
}

pub(crate) fn step_in_air(world: &mut World, substeps: Substeps, frame: Option<&crate::frame::Frame>, wind: &impl crate::aero::AirField) -> StepStats {
    crate::clock::DAMP_NANOS.store(0, std::sync::atomic::Ordering::Relaxed);
    let mut begun = begin_in_air(world, substeps, frame, None, wind);
    let outs = {
        let shared = Shared {
            ground: crate::terrain::ground_of(&world.terrain, &world.planet, &world.planet_ground),
            max_speed: world.max_speed,
            estimate: world.est.on,
            substeps: begun.substeps,
            ground_waves: &world.ground_waves,
            step: world.step_count,
        };
        let mut sw = crate::clock::Stopwatch::start();
        let (outs, nanos) = run_tasks_timed(&mut begun.islands, &shared, &mut world.pool, world.threads, world.task_order);
        begun.profile.tasks = sw.lap();
        begun.profile.task_sum = nanos.iter().sum();
        begun.profile.task_max = nanos.iter().copied().max().unwrap_or(0);
        begun.profile.damp = crate::clock::DAMP_NANOS.load(std::sync::atomic::Ordering::Relaxed);
        outs
    };
    finish_step(world, begun, outs)
}

/// A step between its two halves (plan 008, phase 8.11): the islands built and marked, the
/// tasks not yet run. [`step`] runs the tasks on native threads; the browser host
/// ([`crate::ffi`]) sends them to workers as copies ([`crate::wire`]) and merges what comes back.
pub struct Begun {
    pub islands: Vec<crate::island::Island>,
    loose_bodies: bool,
    /// How each island's substep count is chosen this step.
    pub substeps: Substeps,
    done: u64,
    craft_pairs: u32,
    search_nanos: u64,
    profile: Profile,
}

/// Everything of a step before the solve phase: forces, the contact search, the islands built and
/// frozen ones marked. Nothing here reads a task's output.
pub fn begin_step(world: &mut World, substeps: Substeps) -> Begun {
    begin_with_environment(world, substeps, None, None)
}

pub(crate) fn begin_with_environment(
    world: &mut World, substeps: Substeps, frame: Option<&crate::frame::Frame>,
    scratch: Option<&mut Vec<crate::island::Island>>,
) -> Begun {
    world.cylinder_air = None;
    if world.weather.enabled() || !world.blast_winds.is_empty() {
        let field = world.wind_field();
        return begin_in_air(world, substeps, frame, scratch, &|p| field.velocity(p));
    }
    let wind = uniform(world.air.wind);
    begin_in_air(world, substeps, frame, scratch, &wind)
}

/// Retires expired ground waves and wakes parked islands / sleeping segments near the ground
/// whose bounding sphere sees peak ground velocity above `WAKE_SPEED`.
fn ground_wave_begin_step(world: &mut World) {
    if world.ground_waves.is_empty() {
        return;
    }
    let step = world.step_count;
    world.ground_waves.retain(|w| !w.expired(step));
    if world.ground_waves.is_empty() {
        return;
    }
    let Some(ground) = crate::terrain::ground_of(&world.terrain, &world.planet, &world.planet_ground) else {
        return;
    };
    let mut segs: Vec<u32> = Vec::new();
    for i in 0..world.pos.len() {
        let flags = world.node_flags[i];
        if flags & crate::world::NODE_ALIVE == 0 || flags & (NODE_FROZEN | crate::pack::NODE_PACKED) != 0 {
            continue;
        }
        let parked = flags & crate::park::NODE_PARKED != 0;
        let seg = world.node_segment.get(i).copied().unwrap_or(crate::segment::NO_SEGMENT);
        let asleep = seg != crate::segment::NO_SEGMENT
            && (seg as usize) < world.sleep.asleep.len()
            && world.sleep.asleep[seg as usize] != 0;
        if !parked && !asleep {
            continue;
        }
        let p = world.pos[i];
        let peak = crate::ground_wave::peak_speed_in_sphere(&world.ground_waves, p, world.radius[i], step);
        if !(peak >= crate::ground_wave::WAKE_SPEED) {
            continue;
        }
        // Only wake nodes actually near the ground so airborne craft are never touched.
        let gap = ground.plane_at(p).distance(p) - world.radius[i];
        if !(gap < 0.5) {
            continue;
        }
        if parked && world.park.ever {
            world.park.pending.push((i as u32, crate::ground_wave::WAKE_GROUND_WAVE));
        }
        if asleep {
            segs.push(seg);
        }
    }
    // Also check live wheels by their rolling radius so parked/sleeping wheeled rovers whose hubs
    // sit above the node ground threshold still wake when a wave reaches their tyres.
    for w in 0..world.wheel_nodes.len() {
        if !world.wheel_live(w) {
            continue;
        }
        let [a, b] = world.wheel_nodes[w];
        let fa = world.node_flags[a as usize];
        let fb = world.node_flags[b as usize];
        if (fa | fb) & (NODE_FROZEN | crate::pack::NODE_PACKED) != 0 {
            continue;
        }
        let parked = (fa | fb) & crate::park::NODE_PARKED != 0;
        let seg = world.node_segment.get(a as usize).copied().unwrap_or(crate::segment::NO_SEGMENT);
        let asleep = seg != crate::segment::NO_SEGMENT
            && (seg as usize) < world.sleep.asleep.len()
            && world.sleep.asleep[seg as usize] != 0;
        if !parked && !asleep {
            continue;
        }
        let c = (world.pos[a as usize] + world.pos[b as usize]) * 0.5;
        let r = world.wheel_spec[w].radius;
        let peak = crate::ground_wave::peak_speed_in_sphere(&world.ground_waves, c, r, step);
        if !(peak >= crate::ground_wave::WAKE_SPEED) {
            continue;
        }
        let gap = ground.plane_at(c).distance(c) - r;
        if !(gap < 0.5) {
            continue;
        }
        if parked && world.park.ever {
            world.park.pending.push((a, crate::ground_wave::WAKE_GROUND_WAVE));
        }
        if asleep {
            segs.push(seg);
        }
    }
    if !segs.is_empty() {
        segs.sort_unstable();
        segs.dedup();
        world.ground_wave_wake = segs;
    }
}

/// The wakes, then thrust and the air's forces, all reading one field.
fn air_pass(world: &mut World, frame: Option<&crate::frame::Frame>, flamed: &[u32], done: u64, wind: &impl crate::aero::AirField) {
    world.park_before_solve(done);
    world.sleep_before_solve(done, wind);
    crate::estimate::begin_step(world);
    // Thrust goes in as ordinary external force, from the positions the step starts with.
    apply_thrust(world);
    if let Some(frame) = frame {
        frame.apply(world);
    }
    // A thruster that ran dry this step pushed with the share it got; from the next step it is off.
    for &t in flamed {
        world.thr_throttle[t as usize] = 0.0;
    }
    crate::aero::apply_aero_in(world, wind);
}

fn begin_in_air(
    world: &mut World, substeps: Substeps, frame: Option<&crate::frame::Frame>,
    scratch: Option<&mut Vec<crate::island::Island>>, wind: &impl crate::aero::AirField,
) -> Begun {
    let mut sw = crate::clock::Stopwatch::start();
    let mut profile = Profile::default();
    if !world.regions.is_empty() && !wind.regional() {
        world.leave_regions();
    }
    world.events.clear();
    // Events a teleport's forced vessel check raised at command time (phase 15.7).
    world.events.append(&mut world.teleport.events);
    // The loose pieces, before a blast or a rest asks (phase 38.6). No-op without their settings.
    world.park_find_loose();
    // Tanks that ruptured last step burst or blast (plan 022, phase 22.3), before the step's blasts
    // move so a new front starts now. No-op with no explosive tank.
    world.explode_begin_step();
    // Decouplers fired by command since the last step (phase 21.3).
    world.blast_begin_step();
    ground_wave_begin_step(world);
    world.blast_wind_begin_step();
    world.events.append(&mut world.fuel.staged);
    // Seats asked for and thrown out (plan 028, phase 28.6).
    world.seat_pass(world.step_count + 1);
    world.clamped_nodes = 0;
    world.self_impulse = 0.0;
    world.hooks.overflow = 0;
    world.aero_mach_clamped = 0;
    world.water_drag_capped = 0;
    let done = world.step_count + 1;
    // Sleep and wake (phase 5.8): the wakes that cannot wait for the estimate, before anything
    // reads the step's start. No-op unless sleeping was ever switched on.
    // The parked tier (phase 20.3): forces, thrust and commands wake parked islands before the
    // sleep pass reads the step. No-op unless parking was ever on.
    // Fuel (plan 021, phase 21.1): the feeds draw this step's fuel and the tank nodes take their
    // new masses before anything reads the step, so the thrust below acts on them. No-op without
    // feeds.
    let before_fuel = sw.lap();
    let flamed = crate::fuel::drain(world, crate::STEP_SECONDS, done);
    profile.fuel = sw.lap();
    // Chutes (plan 023, phase 23.4): the plates open by one step and the canopies take their size
    // before the air reads them. No-op with no chute.
    crate::chute::ramp(world);
    // Heat (plan 035): temperatures move and beams weaken or melt before the wakes below and the
    // packing read their strength. No-op until heat is turned on.
    // Tank fires first: they put their heat into the same tick. No-op with no tank tagged.
    crate::fire::tick(world, done);
    crate::heat::tick(world, done);
    if !world.pressure.is_empty() { world.pressure_forces(); }
    // Streams (plan 034, phase 34.8): engines blow on whatever air this step has, with the thrust
    // their fuel gives. No-op with no stream.
    let jets = if world.streams.is_empty() { Default::default() } else { world.jets(wind) };
    if jets.is_empty() {
        air_pass(world, frame, &flamed, done, wind);
    } else {
        world.stream_wakes(&jets, wind);
        air_pass(world, frame, &flamed, done, &crate::stream::Blown { air: wind, jets: &jets });
    }
    // Water (plan 007): buoyancy (7.5), then drag on the wetted part of each element (7.6), both
    // through the environment door, before the estimate takes the step's forces.
    crate::hull::apply_buoyancy(world);
    crate::aero::apply_water_drag(world);
    crate::estimate::take_forces(world);
    if world.joint_count() > 0 {
        world.joints_begin_step();
    }
    profile.forces = before_fuel + sw.lap();
    // The contact search (phase 8.4): vessel ids made current, then the pairs listed from the
    // step's start. Only in a world with collide data; solved as craft contacts (8.5).
    let (craft_pairs, search_nanos) = if world.collide.ever {
        #[cfg(not(target_arch = "wasm32"))]
        let t0 = std::time::Instant::now();
        world.ensure_vessel_ids(done);
        world.activation_pass();
        world.search_craft_pairs();
        #[cfg(not(target_arch = "wasm32"))]
        let nanos = t0.elapsed().as_nanos() as u64;
        #[cfg(target_arch = "wasm32")]
        let nanos = 0u64;
        (world.collide.pairs.len() as u32, nanos)
    } else {
        (0, 0)
    };
    profile.search = sw.lap();
    // Touched sleeping segments wake, then craft that touch join one island (phase 8.6).
    if world.collide.ever {
        world.craft_touch_pass(done);
    }
    // What the solids touch (plan 031), waking what they reach. No-op without one.
    world.solid_pass(done);
    profile.touch = sw.lap();
    // Packing is shared over the step's pool (B3 follow-up); taken out so the world stays readable.
    let mut pool = std::mem::take(&mut world.pool);
    let workers = pool.ready(world.threads, usize::MAX);
    let loose = scratch.and_then(|s| crate::island::pack_loose_bodies(world, s));
    let loose_bodies = loose.is_some();
    // Groups still parked whole are left out of the build (phase 38.2).
    if loose.is_none() {
        world.park_mark_groups();
    }
    let mut islands = loose.unwrap_or_else(|| build_islands_on(world, &pool, workers));
    if !world.pressure.is_empty() {
        crate::island::pack_pressure(world, &mut islands);
        world.pressure.clear();
    }
    world.pool = pool;
    // An island holding a frozen node is not solved and reports nothing; its nodes keep their
    // position and zero velocity. Its buffer is dropped without a copy back. Marked before any
    // task runs: a freeze this step flags only the frozen island's own nodes, so no later island
    // of the same step could have read it.
    for isl in islands.iter_mut() {
        isl.skipped = isl
            .node_world
            .iter()
            .any(|&i| world.node_flags[i as usize] & (NODE_FROZEN | crate::pack::NODE_PACKED) != 0);
    }
    // Parked islands are skipped too; islands at rest on the ground park (phase 20.3).
    world.park_islands(&mut islands, done);
    world.park_remember(&islands);
    // An island parked whole is packed as its node list alone (phase 38.2); it must be skipped.
    debug_assert!(islands.iter().all(|isl| isl.skipped || isl.pos.len() == isl.node_world.len()));
    profile.build = sw.lap();
    Begun { islands, loose_bodies, substeps, done, craft_pairs, search_nanos, profile }
}

/// Everything of a step after the solve phase: the merge in island order, stamps, breaches,
/// flooding, vessels, the estimate and sleeping. `outs` are the tasks' outputs by island index.
pub fn finish_step(world: &mut World, begun: Begun, outs: Vec<crate::task::IslandOut>) -> StepStats {
    finish_with_buffers(world, begun, outs).0
}

pub(crate) fn finish_with_buffers(
    world: &mut World, begun: Begun, outs: Vec<crate::task::IslandOut>,
) -> (StepStats, Vec<crate::island::Island>) {
    let Begun { islands, loose_bodies, done, craft_pairs, search_nanos, mut profile, .. } = begun;
    let mut sw = crate::clock::Stopwatch::start();
    // The merge (phase 8.2): one thread, island order, whatever order the tasks finished in. Per
    // island: copy back, events, contact impulses into the estimate, its stamp requests queued.
    let mut stats = StepStats { craft_pairs, search_nanos, ..StepStats::default() };
    let mut stamps = Vec::new();
    // Impact rows (plan 024, phase 24.1), per island in island order: closing speeds read before
    // the copy-back, sums after it. Read off only.
    let mut impacts = Vec::new();
    if world.energy_monitor.on {
        let solved: Vec<bool> = outs.iter().map(|o| o.solved).collect();
        crate::energy_monitor::before_merge(world, &islands, &solved);
    }
    for (isl, out) in islands.iter().zip(outs) {
        if !out.solved {
            continue;
        }
        let closing = crate::hooks::closing_speeds(world, isl);
        copy_back(world, isl);
        crate::hooks::island_impacts(world, isl, &closing, &mut impacts);
        // Explosive tanks hit hard enough rupture (plan 022, phase 22.3). No-op with none.
        crate::explode::island_contacts(world, isl, &closing);
        world.clamped_nodes += out.clamped;
        world.self_impulse = world.self_impulse + out.self_impulse;
        if out.frozen {
            for (p, &i) in isl.node_world.iter().enumerate() {
                if isl.inv_mass[p] != 0.0 || isl.rides(p) {
                    world.node_flags[i as usize] |= NODE_FROZEN;
                }
            }
        }
        world
            .events
            .extend(out.events.into_iter().map(|e| Event { step: done, ..e }));
        for (p, &j) in isl.contact_impulse.iter().enumerate() {
            let i = isl.node_world[p] as usize;
            world.est.contact[i] = world.est.contact[i] + j;
        }
        for (p, &dv) in isl.damp_dv.iter().enumerate() {
            let i = isl.node_world[p] as usize;
            world.est.damp_dv[i] = world.est.damp_dv[i] + dv;
        }
        for (p, &l) in isl.mean_lambda.iter().enumerate() {
            world.est.mean_lambda[isl.beam_world[p] as usize] = l;
        }
        stats.islands += 1;
        stats.max_substeps = stats.max_substeps.max(out.substeps);
        stats.beam_solves += out.substeps as u64 * isl.beam_a.len() as u64;
        stats.contacts += out.contacts;
        stats.beam_contacts += out.beam_contacts;
        stats.craft_contacts += isl.craft_radius.len() as u32;
        stats.stamp_requests += out.stamps.len() as u32;
        stamps.extend(out.stamps);
    }
    // The game hooks' events (plan 024, phase 24.1): impacts, then splashes, capped, after every
    // island's own events. Nothing in the step reads them.
    crate::hooks::send_impacts(world, impacts, done);
    crate::hooks::splash_pass(world, done);
    profile.merge = sw.lap();
    #[cfg(debug_assertions)]
    check_stamps_match_world(world, &islands, &stamps);
    // The deform stamp (phase 7.2): every island's requests at once, in island order; the grid
    // takes one commutative min per vertex, so the order cannot matter. No-op without a grid.
    // The surface loads (plan 030, phase 30.1) join the same min, on the ground as the step began.
    crate::surface_load::ground_pass(world, &stamps, done);
    // Break groups (phase 13.5b): a group that has lost its share breaks the rest, before the
    // breaches, flooding and vessels read this step's breaks. No-op without groups.
    crate::break_group::group_break_pass(world, done);
    // Explosive tanks torn past their share rupture (plan 022, phase 22.3), from this step's
    // breaks. No-op with none.
    crate::explode::after_breaks(world);
    // Breaches (plan 007, phase 7.8): after the break pass has copied its flags back, one event per
    // compartment that opened, in ascending order. No-op without edge beams.
    world.breach_pass(done);
    // Flooding (phase 7.8): after every island, positions as the step ended.
    world.flood_pass(done);
    // Splitting into vessels (phase 5.10): before the estimate and sleeping read the step, so both
    // see the vessels it ended with. No-op without segments or without a cut.
    world.vessel_after_solve(done);
    world.act_after_step();
    crate::estimate::finish_step(world);
    world.sleep_after_step(done);
    world.park_after_step();
    world.solids.force.clear();
    // The debug view's force arrows (plan 026): a copy before the clear, only when asked. In no
    // hash and read by nothing in the step.
    // The debug energy monitor reads the step's end (not state; off in release by default).
    crate::energy_monitor::after_step(world, &islands, done);
    if world.debug_keep_forces {
        world.debug_force.clone_from(&world.force);
        world.debug_env_force.clone_from(&world.env_force);
    }
    for f in world.force.iter_mut() {
        *f = Vec3::ZERO;
    }
    for f in world.env_force.iter_mut() {
        *f = Vec3::ZERO;
    }
    // A staged move applies to this step only (phase 15.7).
    world.teleport.staged = None;
    world.teleport.moved.clear();
    world.step_count += 1;
    profile.after = sw.lap();
    stats.profile = profile;
    if let Some(tape) = world.tape.as_mut() {
        tape.push(Vec::new());
    }
    (stats, if loose_bodies { islands } else { Vec::new() })
}

/// Debug builds only: the requests the tasks made (phase 8.2) are bit for bit the ones phase 7.2
/// made after copy-back from `world.pos`, so moving them into the task changed nothing.
#[cfg(debug_assertions)]
fn check_stamps_match_world(world: &World, islands: &[crate::island::Island], stamps: &[crate::terrain::Stamp]) {
    let Some(ground) = world.ground().filter(|g| g.deforms()) else { return };
    let mut old = Vec::new();
    for isl in islands.iter().filter(|isl| !isl.skipped) {
        for c in 0..isl.contact_node.len() {
            let p = world.pos[isl.node_world[isl.contact_node[c] as usize] as usize];
            let r = isl.radius[isl.contact_node[c] as usize];
            if let Some(s) = ground.contact_stamp(isl.contact_material[c], p, r, isl.contact_jn[c]) {
                old.push(s);
            }
        }
        for c in 0..isl.beam_contact.len() {
            let k = isl.beam_contact[c] as usize;
            let (a, b) = isl.beam_ends(k);
            let (a, b) = (a as usize, b as usize);
            let p = isl.ground_point(c, world.pos[isl.node_world[a] as usize], world.pos[isl.node_world[b] as usize]);
            let r = if isl.radius[a] < isl.radius[b] { isl.radius[a] } else { isl.radius[b] };
            if let Some(s) = ground.contact_stamp(isl.beam_contact_material[c], p, r, isl.beam_contact_jn[c]) {
                old.push(s);
            }
        }
        old.extend(crate::wheel::wheel_stamps(isl, &ground, &|k| world.pos[isl.node_world[k] as usize]));
    }
    let bits = |s: &crate::terrain::Stamp| [s.x, s.z, s.radius, s.target, s.max_depth].map(Real::to_bits);
    assert_eq!(old.len(), stamps.len(), "the task made a different number of stamp requests");
    for (o, n) in old.iter().zip(stamps) {
        assert_eq!(bits(o), bits(n), "a stamp request made in the task differs from the one after copy-back");
    }
}

/// Kinetic plus gravitational plus elastic energy of the live world, in joules: for each
/// movable node `0.5 m v^2 + m g y` (zero of potential at `y = 0`), or on a planet
/// `0.5 m v^2 + m U(p)` with the planet's potential `U` (`−μ / r` outside `R_min`, brief D8);
/// for each live beam with nonzero compliance `0.5 (length - rest)^2 / compliance`. Pinned nodes
/// carry none; a solid's shapes carry theirs, with their spin. Read-only (debug traces and the stability tests); not part of the solve.
pub fn total_energy(w: &World) -> Real {
    let mut e = 0.0;
    for i in 0..w.node_count() {
        let u = i as usize;
        if !w.node_alive(i) || w.inv_mass[u] == 0.0 {
            continue;
        }
        let m = 1.0 / w.inv_mass[u];
        let pot = match &w.planet {
            None => -m * gravity_at(w.pos[u]).y * w.pos[u].y,
            Some(p) => m * p.potential(w.pos[u]),
        };
        e += 0.5 * m * w.vel[u].length_squared() + pot;
    }
    for b in 0..w.beam_count() {
        let u = b as usize;
        if !w.beam_alive(b) || w.compliance[u] == 0.0 {
            continue;
        }
        let c = (w.pos[w.beam_b[u] as usize] - w.pos[w.beam_a[u] as usize]).length() - w.rest[u];
        e += 0.5 * c * c / w.compliance[u];
    }
    for (k, s) in w.shapes.iter().enumerate() {
        let ((p, q), (v, spin)) = (w.shape_pose(k), w.shape_motion(k));
        let pot = match &w.planet {
            None => -s.mass * gravity_at(p).y * p.y,
            Some(planet) => s.mass * planet.potential(p),
        };
        e += 0.5 * s.mass * v.length_squared() + 0.5 * spin.dot(s.inertia_in(q).mul_vec(spin)) + pot;
    }
    e
}

pub(crate) const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

pub(crate) fn mix(h: &mut u64, v: u64) {
    for k in 0..8 {
        *h ^= (v >> (8 * k)) & 0xff;
        *h = h.wrapping_mul(FNV_PRIME);
    }
}

fn mix_real(h: &mut u64, r: Real) {
    mix(h, r.to_bits());
}

pub(crate) fn mix_vec(h: &mut u64, v: Vec3) {
    mix_real(h, v.x);
    mix_real(h, v.y);
    mix_real(h, v.z);
}

/// FNV-1a over the raw bits of positions, velocities, rest lengths and flags, in index
/// order, plus the step count. Dead slots are included so slot reuse is part of the state.
/// The terrain (size, origin, cell, friction and every height, and its surface table and cell
/// materials once a surface command has run) follows, if there is one, then
/// the thrusters (ends, maximum and throttle), if there are any, and last the segments and seams
/// (plan 005), if any segment exists, and the body membership while a rigid body is alive. A
/// world that never ran a segment command hashes exactly as it did before segments existed;
/// [`physics_hash`] is the hash without the segment section. The bodies' own state (centre,
/// rotation, velocities, mass, inverse inertia) is in both, only while a body is alive.
pub fn state_hash(world: &World) -> u64 {
    let mut h = physics_hash_state(world);
    // Segments, only once one exists. They change no physics in phase 5.1, so this section is the
    // only difference from `physics_hash`. Masses and section numbers go in as bits; the tree and
    // every node's segment, in index order.
    if !world.seg_parent.is_empty() {
        mix(&mut h, world.seg_parent.len() as u64);
        for s in 0..world.seg_parent.len() {
            mix(&mut h, world.seg_flags[s] as u64);
            mix(&mut h, world.seg_parent[s] as u64);
            mix(&mut h, world.seg_seam[s] as u64);
            mix_real(&mut h, world.seg_mass[s]);
        }
        mix(&mut h, world.seam_a.len() as u64);
        for k in 0..world.seam_a.len() {
            mix(&mut h, world.seam_a[k] as u64);
            mix(&mut h, world.seam_b[k] as u64);
            mix_real(&mut h, world.seam_area[k]);
            mix_real(&mut h, world.seam_bending[k]);
        }
        for i in 0..world.node_segment.len() {
            mix(&mut h, world.node_segment[i] as u64);
        }
    }
    // Rigid bodies, only while one is alive: which segment and node belong to which body and each
    // rider's offset (the body state itself is in `physics_hash_state`).
    if world.body_count() > 0 {
        for s in 0..world.seg_body.len() {
            mix(&mut h, world.seg_body[s] as u64);
        }
        for i in 0..world.node_body.len() {
            mix(&mut h, world.node_body[i] as u64);
            if world.node_body[i] != NO_BODY {
                mix_vec(&mut h, world.node_offset[i]);
            }
        }
    }
    // Sleep state (phase 5.8), only once `CMD_SET_SLEEPING` has run: a world that never sent it
    // hashes as before. The switch checks are outputs and stay out.
    if world.sleep.ever {
        let sl = &world.sleep;
        mix(&mut h, sl.on as u64);
        mix(&mut h, sl.primed as u64);
        mix(&mut h, sl.asleep.len() as u64);
        for s in 0..sl.asleep.len() {
            mix(&mut h, sl.asleep[s] as u64);
            mix(&mut h, sl.live_steps[s] as u64);
            mix(&mut h, sl.quiet_steps[s] as u64);
            mix(&mut h, sl.damp_left[s] as u64);
            mix_real(&mut h, sl.ratio[s]);
            mix_real(&mut h, sl.ref_measured[s]);
            mix_real(&mut h, sl.ref_estimate[s]);
            mix(&mut h, sl.settle_left[s] as u64);
        }
        mix(&mut h, sl.throttle.len() as u64);
        for &t in &sl.throttle {
            mix_real(&mut h, t);
        }
        mix(&mut h, sl.near.len() as u64);
        for &n in &sl.near {
            mix(&mut h, n as u64);
        }
        mix(&mut h, sl.pushed.len() as u64);
        for f in &sl.pushed {
            mix_real(&mut h, f.x);
            mix_real(&mut h, f.y);
            mix_real(&mut h, f.z);
        }
        // The flight latch (plan 006, phase 6.7), only once a vessel has flown: a world that
        // never flew hashes as before.
        if sl.flight_ever {
            mix(&mut h, sl.flying.len() as u64);
            for &f in &sl.flying {
                mix(&mut h, f as u64);
            }
        }
        // Rest in flight (plan 040), only while on: modes 0 to 2 hash as before.
        if sl.flight_rest {
            mix(&mut h, 1);
            mix(&mut h, sl.wet.len() as u64);
            for &x in &sl.wet {
                mix(&mut h, x as u64);
            }
        }
        // Rest in air (plan 040, phase 40.2), only while on: modes 0 to 3 hash as before.
        if sl.air_rest {
            mix(&mut h, 1);
        }
    }
    // Pieces kept whole (phase 38.10), only while the setting is on or keeps something.
    if world.whole.on || world.whole.any() {
        let k = &world.whole;
        mix(&mut h, k.on as u64);
        for s in 0..k.kept.len() {
            mix(&mut h, k.kept[s] as u64);
            if k.kept[s] != 0 {
                mix_real(&mut h, k.speed[s]);
                mix_real(&mut h, k.force[s]);
                mix_real(&mut h, k.load[s]);
            }
        }
    }
    // Vessels (phase 5.10), only once a split has happened: before it every node is in vessel 0 and
    // the world hashes as before. Every node slot's vessel, in index order, and the next id.
    if world.vessel.ever {
        mix(&mut h, world.vessel.next as u64);
        mix(&mut h, world.pos.len() as u64);
        for i in 0..world.pos.len() as u32 {
            mix(&mut h, world.node_vessel(i) as u64);
        }
    }
    // The teleport (phase 15.7), only once a teleport command has run: the staged transform and
    // the vessels moved under it (both empty between steps).
    if world.teleport.ever {
        let tp = &world.teleport;
        mix(&mut h, tp.staged.is_some() as u64);
        if let Some(st) = &tp.staged {
            mix_vec(&mut h, st.shift);
            mix_vec(&mut h, st.rot);
            mix_real(&mut h, st.q.w);
            mix_real(&mut h, st.q.x);
            mix_real(&mut h, st.q.y);
            mix_real(&mut h, st.q.z);
        }
        mix(&mut h, tp.moved.len() as u64);
        for &v in &tp.moved {
            mix(&mut h, v as u64);
        }
    }
    // Packing for rails (phase 25.4), only once a vessel was packed: each record. The packed flag
    // is a node flag, hashed with the others.
    if world.pack.ever {
        mix(&mut h, world.pack.list.len() as u64);
        for row in &world.pack.list {
            for &x in row {
                mix_real(&mut h, x);
            }
        }
    }
    // Which segments a moving joint triggered in the last step, only once a joint exists.
    if world.joint_count() > 0 {
        mix(&mut h, world.seg_triggered.len() as u64);
        for &t in &world.seg_triggered {
            mix(&mut h, t as u64);
        }
    }
    h
}

/// The state hash without the segment section: the hash of everything that moves, collides or
/// pushes. Equal to [`state_hash`] for a world with no segments. The test that segment commands
/// change no physics compares this against the same run without them.
pub fn physics_hash(world: &World) -> u64 {
    physics_hash_state(world)
}

fn physics_hash_state(world: &World) -> u64 {
    let mut h = FNV_OFFSET;
    mix(&mut h, world.step_count);
    mix(&mut h, world.node_count() as u64);
    for i in 0..world.pos.len() {
        mix_vec(&mut h, world.pos[i]);
        mix_vec(&mut h, world.vel[i]);
        mix(&mut h, world.node_flags[i] as u64);
    }
    mix(&mut h, world.beam_count() as u64);
    for i in 0..world.rest.len() {
        mix_real(&mut h, world.rest[i]);
        mix(&mut h, world.beam_flags[i] as u64);
    }
    for (tag, mesh) in [
        (0x3148534d, world.terrain.as_ref().and_then(|t| t.volume.as_deref())),
        (0x3248534d, world.planet_ground.as_ref().and_then(|g| g.volume.as_deref())),
    ] {
        if let Some(v) = mesh {
            mix(&mut h, tag);
            mix_vec(&mut h, v.anchor);
            mix(&mut h, v.fingerprint);
        }
    }
    // The ground, only when there is one: a world with no terrain hashes as it did before
    // terrain existed (the golden recording and the benchmark hashes depend on that). Every
    // height goes in each time; the hash is taken at checkpoints, not per step, so there is no
    // cached checksum to get out of step.
    if let Some(t) = &world.terrain {
        mix(&mut h, t.nx as u64);
        mix(&mut h, t.nz as u64);
        mix_real(&mut h, t.x0);
        mix_real(&mut h, t.z0);
        mix_real(&mut h, t.cell);
        mix_real(&mut h, t.friction);
        for &height in &t.heights {
            mix_real(&mut h, height);
        }
        // Surface types (plan 007, phase 7.1), only once a surface command has run on this
        // terrain: an all-rock terrain hashes as before.
        if t.surface_ever {
            for m in 0..crate::terrain::MAX_MATERIALS {
                mix_real(&mut h, t.surf_stiffness[m]);
                mix_real(&mut h, t.surf_damping[m]);
                mix_real(&mut h, t.surf_friction[m]);
                mix_real(&mut h, t.surf_bearing[m]);
                mix_real(&mut h, t.surf_max_depth[m]);
            }
            for &id in &t.cell_material {
                mix(&mut h, id as u64);
            }
        }
        // The deformable grid (phase 7.2), only once placed: its corner and every height.
        if let Some(g) = &t.grid {
            mix_real(&mut h, g.x0);
            mix_real(&mut h, g.z0);
            for &height in &g.heights {
                mix_real(&mut h, height);
            }
        }
    }
    // Thrusters, only when there are any (a world without them hashes as before phase 4.6). The
    // node generations are not mixed in: they follow from the commands, as node generations
    // already do for the nodes.
    if !world.thr_tail.is_empty() {
        mix(&mut h, world.thr_tail.len() as u64);
        for t in 0..world.thr_tail.len() {
            mix(&mut h, world.thr_tail[t] as u64);
            mix(&mut h, world.thr_head[t] as u64);
            mix_real(&mut h, world.thr_max[t]);
            mix_real(&mut h, world.thr_throttle[t]);
        }
        // Gimbals (phase 23.1), only once one was set up: a world without them hashes as before.
        if world.gimbals_used {
            for t in 0..world.thr_tail.len() {
                mix(&mut h, world.thr_gim_ref[t] as u64);
                mix_real(&mut h, world.thr_gim_limit[t]);
                mix_real(&mut h, world.thr_gim_rate[t]);
                for k in 0..2 {
                    mix_real(&mut h, world.thr_gim_target[t][k]);
                    mix_real(&mut h, world.thr_gim_angle[t][k]);
                }
            }
        }
    }
    // Chutes (plan 023, phase 23.4), only once one exists: a world without them hashes as before.
    // The canopy lengths and the plate's fraction are hashed with the beams and elements.
    if world.chutes.any() {
        let c = &world.chutes;
        mix(&mut h, c.plate.len() as u64);
        for i in 0..c.plate.len() {
            mix(&mut h, c.plate[i] as u64);
            mix(&mut h, c.first[i] as u64);
            mix(&mut h, c.canopy[i] as u64);
            mix(&mut h, c.lines[i] as u64);
            mix_real(&mut h, c.packed[i]);
            mix(&mut h, c.tie[i] as u64);
            for &r in &c.open[i] {
                mix_real(&mut h, r);
            }
            mix_real(&mut h, c.target[i]);
            mix_real(&mut h, c.per_step[i]);
            mix(&mut h, c.deploys[i] as u64);
        }
    }
    // Surface loads (plan 030, phase 30.1), only once one was sent (or erosion or a restore): a
    // world without them hashes as before. The list is empty between steps and the ground they press is hashed with the
    // grid or the patch.
    if world.loads.ever {
        mix(&mut h, 0x3001);
        // Erosion (phase 30.2): the columns, then the patch's depths (its heights follow from them
        // and are hashed with it).
        let e = &world.loads.erosion;
        for m in 0..crate::terrain::MAX_MATERIALS {
            mix_real(&mut h, e.loose[m]);
            mix_real(&mut h, e.density[m]);
            mix_real(&mut h, e.scour[m]);
            mix_real(&mut h, e.rate[m]);
            mix_real(&mut h, e.kappa[m]);
        }
        let depths = match (&world.terrain, &world.planet_ground) {
            (Some(t), _) => t.grid_depths(),
            (None, Some(g)) => g.patch_depths(),
            (None, None) => None,
        };
        if let Some((removed, compaction)) = depths {
            for v in 0..removed.len() {
                mix_real(&mut h, removed[v]);
                mix_real(&mut h, compaction[v]);
            }
        }
    }
    // Craters (plan 022, phase 22.3b), only once a row craters: a world without them hashes as
    // before. The craters cut are in the patch's depths above.
    if world.loads.craters.any() {
        mix(&mut h, 0x2203);
        let k = &world.loads.craters;
        for m in 0..crate::terrain::MAX_MATERIALS {
            mix_real(&mut h, k.radius[m]);
            mix_real(&mut h, k.depth[m]);
            mix_real(&mut h, k.dig[m]);
            mix_real(&mut h, k.density[m]);
        }
    }
    // Tanks and feeds (plan 021, phase 21.1), only once one exists: a world without them hashes
    // as before. The node generations are left out, as the thrusters' are.
    if world.fuel.any() {
        let f = &world.fuel;
        mix(&mut h, f.capacity.len() as u64);
        for t in 0..f.capacity.len() {
            mix_real(&mut h, f.capacity[t]);
            mix_real(&mut h, f.fuel[t]);
            mix(&mut h, f.nodes[t].len() as u64);
            for k in 0..f.nodes[t].len() {
                mix(&mut h, f.nodes[t][k] as u64);
                mix_real(&mut h, f.share[t][k]);
                mix_real(&mut h, f.base[t][k]);
            }
        }
        mix(&mut h, f.feed_thruster.len() as u64);
        for k in 0..f.feed_thruster.len() {
            mix(&mut h, f.feed_thruster[k] as u64);
            mix_real(&mut h, f.feed_flow[k]);
            mix(&mut h, f.feed_tanks[k].len() as u64);
            for &tk in &f.feed_tanks[k] {
                mix(&mut h, tk as u64);
            }
        }
    }
    // Rigid bodies (plan 005), only while one is alive, in slot order: a world that never made
    // one, or released every one, hashes as before. Bodies move, so they are physics.
    let bodies = world.body_count();
    if bodies > 0 {
        mix(&mut h, bodies as u64);
        for b in 0..world.body_slot_count() {
            if !world.body_alive(b) {
                continue;
            }
            let u = b as usize;
            mix(&mut h, b as u64);
            mix_vec(&mut h, world.body_centre[u]);
            let q = world.body_rot[u];
            for r in [q.w, q.x, q.y, q.z] {
                mix_real(&mut h, r);
            }
            mix_vec(&mut h, world.body_vel[u]);
            mix_vec(&mut h, world.body_omega[u]);
            mix_real(&mut h, world.body_mass[u]);
            let k = world.body_inv_inertia[u];
            for r in [k.xx, k.yy, k.zz, k.xy, k.xz, k.yz] {
                mix_real(&mut h, r);
            }
        }
    }
    // Joints (plan 005, phase 5.5), only once one exists: a world that never made one hashes as
    // before. Inputs only, in index order; the angle and torques are outputs of these and the pose.
    if world.joint_count() > 0 {
        mix(&mut h, world.joint_count() as u64);
        for j in 0..world.joint_count() as usize {
            for k in 0..6 {
                mix(&mut h, world.joint_nodes[j][k] as u64);
                mix(&mut h, world.joint_gen[j][k] as u64);
            }
            mix(&mut h, world.joint_mode[j] as u64);
            mix_real(&mut h, world.joint_min[j]);
            mix_real(&mut h, world.joint_max[j]);
            mix_real(&mut h, world.joint_target[j]);
            mix_real(&mut h, world.joint_rate[j]);
            mix_real(&mut h, world.joint_cap[j]);
            mix_real(&mut h, world.joint_zero[j]);
        }
        // Locks (ABI 27, phase 14.1), only once a lock command has run.
        if world.joint_locks_used {
            for j in 0..world.joint_count() as usize {
                mix(&mut h, world.joint_locked[j] as u64);
                mix_real(&mut h, world.joint_lock_angle[j]);
                mix_real(&mut h, world.joint_lock_break[j]);
                mix(&mut h, world.joint_broken[j] as u64);
            }
        }
        // Sliders (ABI 28, phase 14.2), only once a slider has been added.
        if world.joint_sliders_used {
            for j in 0..world.joint_count() as usize {
                mix(&mut h, world.joint_kind[j] as u64);
                mix_real(&mut h, world.joint_slide_zero[j]);
                mix_real(&mut h, world.joint_stiffness[j]);
                mix_real(&mut h, world.joint_damping[j]);
                mix_real(&mut h, world.joint_spring_rest[j]);
            }
        }
        // Wheel units (ABI 30, phase 14.9), only once one has been added.
        if world.joint_units_used {
            for j in 0..world.joint_count() as usize {
                mix(&mut h, world.joint_kind[j] as u64);
                mix_real(&mut h, world.joint_slide_zero[j]);
                mix_real(&mut h, world.joint_stiffness[j]);
                mix_real(&mut h, world.joint_damping[j]);
                mix_real(&mut h, world.joint_spring_rest[j]);
                mix_real(&mut h, world.joint_slide_min[j]);
                mix_real(&mut h, world.joint_slide_max[j]);
                mix_real(&mut h, world.joint_spin_target[j]);
                mix_real(&mut h, world.joint_spin_cap[j]);
                mix_real(&mut h, world.joint_unit_break[j]);
                mix(&mut h, world.joint_dead[j] as u64);
            }
        }
        // Pin thresholds (ABI 50, plan 028 phase 28.4), only once one has been set.
        if world.joint_pins_used {
            for j in 0..world.joint_count() as usize {
                mix_real(&mut h, world.joint_pin_break[j]);
                mix(&mut h, world.joint_dead[j] as u64);
            }
        }
        // Hurt hinges (ABI 50, phase 28.5), only once one has been set.
        if world.joint_hurts_used {
            for j in 0..world.joint_count() as usize {
                mix(&mut h, world.joint_hurtable[j] as u64 | (world.joint_hurt[j] as u64) << 1);
                mix_real(&mut h, world.joint_hurt_force[j]);
                mix_real(&mut h, world.joint_hurt_widen[j]);
                mix_real(&mut h, world.joint_hurt_weak[j]);
            }
        }
    }
    // Wheels (plan 014, phase 14.3), only once one exists: a world that never made one hashes as
    // before. Inputs only, in index order.
    if world.wheel_count() > 0 {
        mix(&mut h, world.wheel_count() as u64);
        for w in 0..world.wheel_count() as usize {
            for k in 0..2 {
                mix(&mut h, world.wheel_nodes[w][k] as u64);
                mix(&mut h, world.wheel_gen[w][k] as u64);
            }
            let s = &world.wheel_spec[w];
            mix_real(&mut h, s.radius);
            mix_real(&mut h, s.patch);
            mix_real(&mut h, s.crr);
            mix_real(&mut h, s.grip_long);
            mix_real(&mut h, s.grip_lat);
        }
    }
    // Characters (plan 028, phase 28.0), only once one exists: a world that never made one hashes
    // as before. Settings, state and the assists' work, in index order.
    if world.characters_used {
        mix(&mut h, world.chars.len() as u64);
        for s in &world.chars {
            for v in [s.node, s.gen, s.foot_first, s.foot_count, s.state, s.cap_steps, s.timer] {
                mix(&mut h, v as u64);
            }
            for v in [s.hip, s.cap_twist, s.cap_hover, s.cap_push, s.tilt_limit, s.speed, s.dial] {
                mix_real(&mut h, v);
            }
            mix_vec(&mut h, s.heading);
            mix_vec(&mut h, s.up_local);
            mix_vec(&mut h, s.fwd_local);
            // The gait (phase 28.2): legs, settings, clock and the no-progress watch.
            for v in [s.leg_count, s.stuck_t, s.stuck_on] {
                mix(&mut h, v as u64);
            }
            for k in 0..s.leg_count as usize {
                mix(&mut h, s.leg_hip[k] as u64);
                mix(&mut h, s.leg_knee[k] as u64);
                // Only a leg with an ankle adds to the hash.
                if s.leg_ankle[k] != crate::character::NO_LEG {
                    mix(&mut h, s.leg_ankle[k] as u64);
                }
                mix_real(&mut h, s.leg_offset[k]);
            }
            for v in [s.gait_hip, s.gait_knee, s.gait_stride, s.gait_cap, s.gait_rate, s.phase] {
                mix_real(&mut h, v);
            }
            // Balance (phase 28.3): only a character that has it adds to the hash.
            if s.level_ground != 0 || s.air_cap != 0.0 {
                mix(&mut h, s.level_ground as u64);
                mix_real(&mut h, s.air_cap);
            }
            // Damage (phase 28.5): likewise.
            if s.landing_speed != 0.0 {
                mix_real(&mut h, s.landing_speed);
                mix_real(&mut h, s.hurt_speed);
                mix_real(&mut h, s.fall_peak);
                mix(&mut h, s.landing_hold as u64);
            }
            // Seat (phase 28.6): likewise.
            if s.seat_state != 0 {
                mix(&mut h, s.seat_state as u64);
                mix(&mut h, s.seat_node as u64);
                mix(&mut h, ((s.seat_ref[0] as u64) << 32) | s.seat_ref[1] as u64);
                for b in s.seat_beam {
                    mix(&mut h, b as u64);
                }
                mix_real(&mut h, s.seat_limit);
                mix_vec(&mut h, s.seat_vel);
            }
            mix_vec(&mut h, s.stuck_x);
        }
        mix_real(&mut h, world.assist_work);
    }
    // Air (plan 006, phase 6.1), only once `CMD_SET_AIR` has run: a world that never sent it
    // hashes as before. Air pushes, so it is physics.
    if world.air.ever {
        let a = &world.air;
        mix_real(&mut h, a.rho0);
        mix_real(&mut h, a.scale_height);
        mix_vec(&mut h, a.wind);
        mix_real(&mut h, a.sound_speed);
    }
    if !world.ground_waves.is_empty() {
        mix(&mut h, crate::command::CMD_ADD_GROUND_WAVE as u64);
        mix(&mut h, world.ground_waves.len() as u64);
        for w in &world.ground_waves {
            mix(&mut h, w.kind as u64);
            mix(&mut h, w.seed as u64);
            mix_vec(&mut h, w.origin);
            mix_real(&mut h, w.peak_speed);
            mix_real(&mut h, w.radius);
            mix_real(&mut h, w.duration);
            mix(&mut h, w.start_step);
        }
    }
    if !world.blast_winds.is_empty() {
        mix(&mut h, crate::command::CMD_ADD_BLAST_WIND as u64);
        mix(&mut h, world.blast_winds.len() as u64);
        for bw in &world.blast_winds {
            mix_vec(&mut h, bw.origin);
            mix(&mut h, bw.start_step);
            mix_real(&mut h, bw.radius);
            mix_real(&mut h, bw.outward_speed);
            mix_real(&mut h, bw.outward_duration);
            mix_real(&mut h, bw.inward_speed);
            mix_real(&mut h, bw.rise_speed);
            mix_real(&mut h, bw.column_radius);
            mix_real(&mut h, bw.recovery_duration);
        }
    }
    if let Some(b) = world.weather.breeze {
        mix(&mut h, crate::command::CMD_SET_WEATHER as u64);
        mix(&mut h, b.seed as u64);
        for v in [b.east, b.north, b.shear, b.gust] {
            mix_real(&mut h, v);
        }
        mix_vec(&mut h, b.origin);
    }
    if let Some(t) = world.weather.thermal {
        mix(&mut h, crate::command::CMD_SET_THERMAL as u64);
        mix_vec(&mut h, t.base);
        mix_real(&mut h, t.extent);
        mix_real(&mut h, t.rise);
    }
    if let Some(v) = world.weather.vortex {
        mix(&mut h, crate::command::CMD_SET_VORTEX as u64);
        mix_vec(&mut h, v.base);
        for x in [v.radius, v.speed, v.east, v.north] {
            mix_real(&mut h, x);
        }
        mix(&mut h, v.start);
    }
    for s in &world.streams {
        mix(&mut h, crate::command::CMD_SET_STREAM as u64);
        for x in [s.thruster, s.own_first, s.own_count] {
            mix(&mut h, x as u64);
        }
        mix_real(&mut h, s.radius);
        mix_real(&mut h, s.reach);
    }
    // Solids' shapes (plan 031, phase 31.1), only while there is one.
    if !world.shapes.is_empty() {
        crate::solid::hash(world, &mut h);
        crate::solid_contact::hash(world, &mut h);
    }
    // Heat (plan 035, phase 35.1), only once a heat command has run.
    if world.heat.ever {
        let t = &world.heat;
        mix(&mut h, crate::command::CMD_SET_HEAT as u64);
        mix(&mut h, t.on as u64);
        for v in [t.air, t.sky, t.exchange, t.emissivity, t.water] {
            mix_real(&mut h, v);
        }
        for m in &t.materials {
            mix(&mut h, m.flags as u64);
            mix(&mut h, m.strength.len() as u64);
            mix_real(&mut h, m.conductivity);
            for p in &m.strength {
                mix_real(&mut h, p.0);
                mix_real(&mut h, p.1);
            }
        }
        for list in [&t.temp, &t.capacity, &t.area, &t.power, &t.conductance, &t.share, &t.give] {
            for &v in list.iter() {
                mix_real(&mut h, v);
            }
        }
        for list in [&t.material, &t.hot] {
            for &v in list.iter() {
                mix(&mut h, v as u64);
            }
        }
    }
    // Planet (plan 020, phase 20.1), only once `CMD_SET_PLANET` has run: a world that never sent
    // it hashes as before. A flag then the fields, so a removed planet hashes apart from one set.
    if world.planet_ever {
        match &world.planet {
            None => mix(&mut h, 0),
            Some(p) => {
                mix(&mut h, 1);
                mix_vec(&mut h, p.centre);
                mix_real(&mut h, p.mu);
                mix_real(&mut h, p.radius);
                mix_real(&mut h, p.sea_radius);
                mix_real(&mut h, p.r_min);
            }
        }
    }
    // The planet's ground (phase 20.3), only once `CMD_SET_PLANET_GROUND` has run.
    if world.planet_ground_ever {
        match &world.planet_ground {
            None => mix(&mut h, 0),
            Some(g) => {
                mix(&mut h, 1);
                mix_real(&mut h, g.friction);
                // Phase 20.4: the face grids, the surface table and cells, and the patch, only
                // once there is any of them (a bare sphere hashes as in phase 20.3).
                if !g.is_bare() {
                    if !g.meshes.is_empty() {
                        mix(&mut h, 0x4d455348);
                        mix(&mut h, g.meshes.len() as u64);
                        for m in &g.meshes {
                            mix(&mut h, m.fingerprint);
                        }
                    }
                    mix(&mut h, g.n as u64);
                    for &x in &g.heights {
                        mix_real(&mut h, x);
                    }
                    mix(&mut h, g.surface_ever as u64);
                    if g.surface_ever {
                        for m in 0..crate::terrain::MAX_MATERIALS {
                            mix_real(&mut h, g.surf_stiffness[m]);
                            mix_real(&mut h, g.surf_damping[m]);
                            mix_real(&mut h, g.surf_friction[m]);
                            mix_real(&mut h, g.surf_bearing[m]);
                            mix_real(&mut h, g.surf_max_depth[m]);
                        }
                        for &c in &g.cell_material {
                            mix(&mut h, c as u64);
                        }
                    }
                    match &g.patch {
                        None => mix(&mut h, 0),
                        Some(p) => {
                            mix(&mut h, 1 + p.face as u64);
                            mix_real(&mut h, p.u0);
                            mix_real(&mut h, p.v0);
                            mix_real(&mut h, p.du);
                            for &x in &p.heights {
                                mix_real(&mut h, x);
                            }
                        }
                    }
                }
            }
        }
    }
    // The parked tier (phase 20.3), only once sleeping mode 2 was sent: the switch and each node's
    // still count and anchor. The parked flag is a node flag, hashed with the others.
    if world.park.ever {
        mix(&mut h, world.park.on as u64);
        mix(&mut h, world.park.still.len() as u64);
        for &s in &world.park.still {
            mix(&mut h, s as u64);
        }
        for &p in &world.park.last {
            mix_vec(&mut h, p);
        }
        if world.park.loose_settle != 0 || world.park.loose_nudge != 0.0 {
            mix(&mut h, world.park.loose_settle as u64);
            mix_real(&mut h, world.park.loose_nudge);
        }
    }
    // Water (plan 007, phase 7.4), only once `CMD_SET_WATER` has run: level, density and waves.
    if world.water.ever {
        let wt = &world.water;
        mix_real(&mut h, wt.level);
        mix_real(&mut h, wt.density);
        mix(&mut h, wt.count as u64);
        for w in &wt.waves[..wt.count as usize] {
            mix_real(&mut h, w.dx);
            mix_real(&mut h, w.dz);
            mix_real(&mut h, w.k);
            mix_real(&mut h, w.omega);
            mix_real(&mut h, w.amp);
            mix_real(&mut h, w.q);
            mix(&mut h, w.period as u64);
        }
    }
    // Hull triangles and compartments (plan 007, phase 7.5), only once one exists.
    if !world.hull.is_empty() {
        let hl = &world.hull;
        mix(&mut h, hl.volume.len() as u64);
        for v in &hl.volume {
            mix_real(&mut h, *v);
        }
        mix(&mut h, hl.a.len() as u64);
        for t in 0..hl.a.len() {
            mix(&mut h, hl.a[t] as u64);
            mix(&mut h, hl.b[t] as u64);
            mix(&mut h, hl.c[t] as u64);
            for k in 0..3 {
                mix(&mut h, hl.gen[t][k] as u64);
            }
            mix(&mut h, hl.compartment[t] as u64);
        }
        // Edge beams, the breach flags and the flooded fractions (phase 7.8), only once a triangle
        // declared an edge beam: a hull sent without them hashes as before.
        if hl.has_edges() {
            for t in 0..hl.a.len() {
                for k in 0..3 {
                    mix(&mut h, hl.edge[t][k] as u64);
                    mix(&mut h, hl.edge_gen[t][k] as u64);
                }
            }
            for c in 0..hl.volume.len() {
                mix(&mut h, hl.opened[c] as u64);
                mix_real(&mut h, hl.flooded[c]);
            }
        }
        // Water that pools (plan 041), only once it is on.
        if hl.pools() {
            mix_real(&mut h, hl.crack);
            mix(&mut h, hl.passages.len() as u64);
            for w in &hl.passages {
                for v in [w.from, w.to, w.a, w.b, w.gen_a, w.gen_b] {
                    mix(&mut h, v as u64);
                }
                mix_real(&mut h, w.along);
                mix_real(&mut h, w.area);
            }
            if !hl.has_edges() {
                for &f in &hl.flooded {
                    mix_real(&mut h, f);
                }
            }
        }
    }
    // Collision flags and coarse shapes (plan 008, phase 8.3), only once a command has set any.
    if world.collide.ever {
        let c = &world.collide;
        for words in [crate::collide::Collide::words(&c.node), crate::collide::Collide::words(&c.beam)] {
            mix(&mut h, words.len() as u64);
            for &w in words {
                mix(&mut h, w);
            }
        }
        mix(&mut h, c.shape_a.len() as u64);
        for s in 0..c.shape_a.len() {
            mix(&mut h, c.shape_a[s] as u64);
            mix(&mut h, c.shape_b[s] as u64);
            mix_real(&mut h, c.shape_radius[s]);
            mix(&mut h, c.shape_vessel[s] as u64);
        }
    }
    // Self-collision (plan 016, 16.1), only once `CMD_SET_SELF_COLLIDE` has run: the mode and
    // every part tag, trailing untagged slots dropped (so a host that always tags hashes as before
    // until it turns the mode on).
    if let Some(mode) = world.collide.self_mode {
        mix(&mut h, mode as u64);
        let part = &world.collide.part;
        let mut n = part.len();
        while n > 0 && part[n - 1] == crate::collide::NO_PART {
            n -= 1;
        }
        mix(&mut h, n as u64);
        for &t in &part[..n] {
            mix(&mut h, t as u64);
        }
        // The rest-overlap table and the new marks (16.2).
        let c = &world.collide;
        mix(&mut h, c.rest_kind.len() as u64);
        for i in 0..c.rest_kind.len() {
            mix(&mut h, c.rest_kind[i] as u64);
            mix(&mut h, c.rest_a[i] as u64);
            mix(&mut h, c.rest_b[i] as u64);
            mix_real(&mut h, c.rest_m0[i]);
            mix(&mut h, c.rest_joint[i] as u64);
        }
        // The wrong-side record (16.4), only while a self pair is listed.
        if !c.side.is_empty() {
            mix(&mut h, c.side.len() as u64);
            for e in &c.side {
                mix(&mut h, e.0 as u64);
                mix(&mut h, e.1 as u64);
                mix(&mut h, e.2 as u64);
                mix_vec(&mut h, e.3);
            }
        }
        let new = crate::collide::Collide::words(&c.rest_new);
        mix(&mut h, new.len() as u64);
        for &w in new {
            mix(&mut h, w);
        }
        // Activation (16.3), only in the on mode (the forced mode hashes as before).
        if mode == crate::collide::SELF_ON {
            let act = crate::collide::Collide::words(&c.active);
            mix(&mut h, act.len() as u64);
            for &w in act {
                mix(&mut h, w);
            }
            mix(&mut h, c.act_pending.len() as u64);
            for &i in &c.act_pending {
                mix(&mut h, i as u64);
            }
            mix(&mut h, c.fold_nodes.len() as u64);
            for e in 0..c.fold_nodes.len() {
                for &i in &c.fold_nodes[e] {
                    mix(&mut h, i as u64);
                }
                for &r in &c.fold_rest[e] {
                    mix_real(&mut h, r);
                }
                mix(&mut h, c.fold_joint[e] as u64);
            }
        }
    }
    // Craft contact settings (phase 8.5), only once `CMD_SET_CONTACT` has run.
    if let Some((mu, recovery)) = world.collide.contact {
        mix_real(&mut h, mu);
        mix_real(&mut h, recovery);
    }
    // Ghosted vessel pairs (phase 8.7), only while there are any.
    if !world.collide.ghosts.is_empty() {
        mix(&mut h, world.collide.ghosts.len() as u64);
        for &(a, b) in &world.collide.ghosts {
            mix(&mut h, a as u64);
            mix(&mut h, b as u64);
        }
    }
    // Break groups (phase 13.5b), only once one exists: each group's share and live members.
    if !world.group_share.is_empty() {
        mix(&mut h, world.group_share.len() as u64);
        for g in 0..world.group_share.len() {
            mix_real(&mut h, world.group_share[g]);
            for &k in &world.group_beams[g] {
                if world.beam_group[k as usize] == g as u32 {
                    mix(&mut h, k as u64);
                }
            }
        }
    }
    // Structural damping rates (phase 13.4), only once a rate has been non-zero.
    if world.struct_damp_on {
        for &r in &world.struct_damp {
            mix_real(&mut h, r);
        }
    }
    // Beam blast widths (plan 022, phase 22.2c), only once one has been above 0.
    if world.beam_blast_on {
        for &w in &world.beam_blast_width {
            mix_real(&mut h, w);
        }
    }
    // Aero elements (phase 6.2), only once one exists.
    let el = &world.aero_el;
    if !el.kind.is_empty() {
        mix(&mut h, el.kind.len() as u64);
        for e in 0..el.kind.len() {
            mix(&mut h, el.kind[e] as u64);
            mix(&mut h, el.node_start[e] as u64);
            mix(&mut h, el.node_count[e] as u64);
            for k in 0..4 {
                mix(&mut h, el.frame[e][k] as u64);
                mix(&mut h, el.frame_gen[e][k] as u64);
            }
            for k in 0..6 {
                mix_real(&mut h, el.coef[k][e]);
            }
            mix_real(&mut h, el.deflection[e]);
        }
        for k in 0..el.node.len() {
            mix(&mut h, el.node[k] as u64);
            mix(&mut h, el.node_gen[k] as u64);
            mix_real(&mut h, el.weight[k]);
        }
    }
    // Live blast fronts (plan 022, phase 22.2b), only while one is live: what each has reached,
    // frozen, and what it has given. A world with none hashes as before, and one whose fronts
    // have passed as the same motion with no blast would. The beams a front has reached
    // (phase 22.2c) come in only once a beam has had a blast width.
    if !world.blast.fronts.is_empty() {
        mix(&mut h, world.blast.fronts.len() as u64);
        for f in &world.blast.fronts {
            mix_vec(&mut h, f.centre);
            mix_real(&mut h, f.yield_kg);
            mix_real(&mut h, f.radius);
            mix_real(&mut h, f.reach);
            mix(&mut h, f.vessel as u64);
            mix(&mut h, f.start);
            let lists: &[&[crate::blast::Hit]] =
                if world.beam_blast_on { &[&f.nodes, &f.surfaces, &f.beams] } else { &[&f.nodes, &f.surfaces] };
            for hits in lists {
                mix(&mut h, hits.len() as u64);
                for x in hits.iter() {
                    mix(&mut h, x.id as u64);
                    mix_real(&mut h, x.arrive);
                    mix_real(&mut h, x.duration);
                    mix_real(&mut h, x.taken);
                    mix(&mut h, x.first as u64);
                    mix(&mut h, x.count as u64);
                }
            }
            mix(&mut h, f.gives.len() as u64);
            for &(i, j) in &f.gives {
                mix(&mut h, i as u64);
                mix_vec(&mut h, j);
            }
            mix(&mut h, f.reached.len() as u64);
            for &i in &f.reached {
                mix(&mut h, i as u64);
            }
            mix(&mut h, f.clipped as u64);
            mix_vec(&mut h, f.total);
            mix_real(&mut h, f.size);
            // Solids (phase 38.8), only for a front that has reached one.
            for x in &f.shapes {
                mix(&mut h, x.id as u64);
                mix_real(&mut h, x.arrive);
                mix_real(&mut h, x.duration);
                mix_real(&mut h, x.taken);
                let (push, turn) = f.shape_gives[x.first as usize];
                mix_vec(&mut h, push);
                mix_vec(&mut h, turn);
            }
        }
    }
    // Explosive tanks (plan 022, phase 22.3), only once one has been tagged: the tags, the tanks
    // gone and the ruptures waiting. A world with no tag hashes as before.
    if world.explode.ever {
        let e = &world.explode;
        mix(&mut h, e.tagged.len() as u64);
        for t in 0..e.tagged.len() {
            mix(&mut h, e.tagged[t] as u64 | (e.gone[t] as u64) << 1);
            for x in [e.tnt[t], e.rupture_speed[t], e.mix_lo[t], e.mix_hi[t], e.skin[t], e.rupture_share[t]] {
                mix_real(&mut h, x);
            }
        }
        mix(&mut h, e.pending_tank.len() as u64);
        for k in 0..e.pending_tank.len() {
            mix(&mut h, e.pending_tank[k] as u64);
            mix_real(&mut h, e.pending_speed[k]);
            mix_real(&mut h, e.pending_mix[k]);
        }
    }
    // Tank fires (plan 035, phase 35.2b), only once a tank has been tagged for one.
    if world.fire.ever {
        let f = &world.fire;
        mix(&mut h, crate::command::CMD_SET_TANK_FIRE as u64);
        mix(&mut h, f.spec.len() as u64);
        for t in 0..f.spec.len() {
            if let Some(s) = &f.spec[t] {
                mix(&mut h, 1 | (s.own_oxidiser as u64) << 1 | (f.lit[t] as u64) << 2 | (f.sparked[t] as u64) << 3);
                mix(&mut h, f.leak[t] as u64);
                for x in [
                    s.leak_speed, s.spark_speed, s.leak_rate, s.heat, s.ignition, s.cook_off, s.reach, s.rise,
                    s.specific_heat, s.cook_mix, f.lost[t], f.burned[t], f.full[t],
                ] {
                    mix_real(&mut h, x);
                }
            } else {
                mix(&mut h, 0);
            }
        }
    }
    h
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::BeamSpec;

    fn scene() -> World {
        let mut w = World::new();
        let a = w.add_node(Vec3::new(0.0, 10.0, 0.0), 0.0, 0.1);
        let b = w.add_node(Vec3::new(1.0, 10.0, 0.3), 1.0, 0.1);
        let c = w.add_node(Vec3::new(2.0, 11.0, -0.2), 0.5, 0.1);
        let s = BeamSpec {
            rest: 1.0,
            compliance: 1e-6,
            damping: 0.1,
            yield_strain: 0.01,
            break_strain: 0.05,
        };
        w.add_beam(a.index, b.index, s);
        w.add_beam(b.index, c.index, s);
        w
    }

    fn run(steps: u32, push: bool) -> (World, u64) {
        let mut w = scene();
        for s in 0..steps {
            if push && s == 5 {
                w.add_force(2, Vec3::new(1.0, 0.0, 0.0));
            }
            step(&mut w);
        }
        let h = state_hash(&w);
        (w, h)
    }

    #[test]
    fn same_inputs_same_hash() {
        let (_, a) = run(600, true);
        let (_, b) = run(600, true);
        assert_eq!(a, b);
    }

    #[test]
    fn different_inputs_different_hash() {
        let (_, a) = run(600, true);
        let (_, b) = run(600, false);
        assert_ne!(a, b);
    }

    #[test]
    fn gravity_pulls_free_nodes_and_pinned_stay() {
        let mut w = scene();
        let free = w.add_node(Vec3::new(5.0, 10.0, 0.0), 1.0, 0.1).index as usize;
        for s in 0..60 {
            if s == 5 {
                w.add_force(2, Vec3::new(1.0, 0.0, 0.0));
            }
            step(&mut w);
        }
        assert_eq!(w.pos[0], Vec3::new(0.0, 10.0, 0.0));
        // One second of free fall for a node on no beam: about 0.5 g t^2 = 4.9 m.
        let drop = 10.0 - w.pos[free].y;
        assert!((drop - 4.905).abs() < 0.1, "drop was {drop}");
        assert_eq!(w.step_count, 60);
        assert_eq!(w.force[2], Vec3::ZERO);
    }
}
