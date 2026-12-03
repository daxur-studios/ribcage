//! Phase 8.7: spawning and docking without explosions. Scenes from the generators' own lone tank and
//! lone pod (`test/fixtures/tank.cmds`, `pod.cmds`, written by `scripts/dock-fixture.mjs`): a tank
//! spawned half inside another, a pod spawned inside a tank, two tanks docked ring to ring at rest
//! and while drifting at 0.3 m/s, and a docked pair undocked. Run with `--nocapture` to see the
//! measured numbers (separation times, speeds, energies) that the engineering record logs.

use beam_core::collide::ghost_direction;
use beam_core::command::{
    apply_commands, Command, CMD_ADD_FORCE, CMD_BREAK_BEAM, CMD_DOCK, CMD_SET_CONTACT, COMMAND_BYTES, REJECTED,
};
use beam_core::event::{EVENT_BREAK, EVENT_FREEZE, EVENT_YIELD};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{gravity_at, state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::World;
use beam_core::STEP_SECONDS;

const TANK: &[u8] = include_bytes!("../../test/fixtures/tank.cmds");
const POD: &[u8] = include_bytes!("../../test/fixtures/pod.cmds");
const NONE: u32 = u32::MAX;
/// The tanks' and pod's bottom ring height on the rock: just over the ring spheres' 0.215 m.
const LIFT: Real = 0.22;
/// Where tank B is spawned in the half-inside scene: 0.6 m off, half a diameter.
const HALF: Real = 0.6;
/// `test/dock.test.ts` builds both hash scenes from the same bytes.
const SPAWN_HASH: u64 = 0xedee_f657_3a60_cb3c;
const DOCK_HASH: u64 = 0x28e0_fdf8_516d_bc73;
const SPAWN_HASH_STEPS: usize = 120;
const DOCK_HASH_STEPS: usize = 60;
const UPRIGHT: (Real, Real) = (1.0, 0.0);

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}

fn records(bytes: &[u8]) -> Vec<Command> {
    let w = std::mem::size_of::<Real>();
    (0..bytes.len() / COMMAND_BYTES)
        .map(|i| {
            let b = &bytes[i * COMMAND_BYTES..];
            let mut f = [0.0; 6];
            for (k, x) in f.iter_mut().enumerate() {
                *x = Real::from_le_bytes(b[16 + k * w..16 + (k + 1) * w].try_into().unwrap());
            }
            Command { kind: u32_at(b, 0), a: u32_at(b, 4), b: u32_at(b, 8), reserved: u32_at(b, 12), f }
        })
        .collect()
}

fn cmd(kind: u32, a: u32, b: u32, f: &[Real]) -> Command {
    let mut ff = [0.0; 6];
    ff[..f.len()].copy_from_slice(f);
    Command { kind, a, b, reserved: 0, f: ff }
}

/// What a scene holds so far, for numbering the next part's commands.
#[derive(Default, Clone, Copy)]
struct Counts {
    nodes: u32,
    beams: u32,
    segments: u32,
    compartments: u32,
    parts: u32,
    groups: u32,
}

/// A part's commands placed in a scene: turned about +y by the angle whose cosine and sine are
/// `turn` (no trigonometry runs here) and moved by `at`, its indices after `before`. Returns the
/// part's node indices.
fn place(out: &mut Vec<Command>, bytes: &[u8], before: &mut Counts, turn: (Real, Real), at: Vec3) -> Vec<u32> {
    let c0 = *before;
    let node = |i: u32| i + c0.nodes;
    let seg = |i: u32| if i == NONE { NONE } else { i + c0.segments };
    let mut nodes = Vec::new();
    for mut c in records(bytes) {
        match c.kind {
            1 => {
                let (x, z) = (c.f[0], c.f[2]);
                c.f[0] = turn.0 * x + turn.1 * z + at.x;
                c.f[1] += at.y;
                c.f[2] = -turn.1 * x + turn.0 * z + at.z;
                nodes.push(before.nodes);
                before.nodes += 1;
            }
            2 => {
                c.a = node(c.a);
                c.b = node(c.b);
                before.beams += 1;
            }
            11 => {
                c.a = seg(c.a);
                before.segments += 1;
            }
            12 => {
                c.a = node(c.a);
                c.b = seg(c.b);
            }
            13 => {
                c.a = seg(c.a);
                c.b = seg(c.b);
            }
            30 => {
                c.a = node(c.a);
                c.b = node(c.b);
                c.f[0] = node(c.f[0] as u32) as Real;
                if c.f[1] >= 0.0 {
                    c.f[1] += c0.compartments as Real;
                }
                for e in &mut c.f[2..5] {
                    if *e > 0.0 {
                        *e += c0.beams as Real;
                    }
                }
            }
            31 => before.compartments += 1,
            32 => c.b += if c.a == 0 { c0.nodes } else { c0.beams },
            33 => {
                c.a = node(c.a);
                c.b = node(c.b);
                c.f[1] += c0.parts as Real;
            }
            36 => c.a = node(c.a), // structural damping (13.4): the node range moves with the part
            37 => before.groups += 1, // break groups (13.5b): numbered after the scene's earlier groups
            38 => {
                c.a += c0.groups;
                for v in &mut c.f[0..c.b as usize] {
                    *v += c0.beams as Real;
                }
            }
            49 => c.a = node(c.a), // part tag (16.1): the node moves with the part
            50 => {} // self-collision mode (16.3): no index
            other => panic!("the part has a command kind {other} this scene does not copy"),
        }
        out.push(c);
    }
    before.parts += 1;
    nodes
}

/// Flat rock, 65 × 65 cells of 0.5 m from −16 m, friction 0.8.
fn rock() -> Vec<Command> {
    vec![cmd(7, 65, 65, &[-16.0, -16.0, 0.5, 0.8])]
}

/// Centre of mass, its velocity and the mass of `nodes`.
fn com(w: &World, nodes: &[u32]) -> (Vec3, Vec3, Real) {
    let (mut m, mut x, mut v) = (0.0, Vec3::ZERO, Vec3::ZERO);
    for &i in nodes {
        let mi = 1.0 / w.inv_mass[i as usize];
        m += mi;
        x = x + w.pos[i as usize] * mi;
        v = v + w.vel[i as usize] * mi;
    }
    (x * (1.0 / m), v * (1.0 / m), m)
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut res = Vec::new();
    apply_commands(w, cmds, &mut res);
    assert!(res.iter().all(|&r| r != REJECTED), "a command was rejected");
    res
}

fn world_of(cmds: &[Command]) -> World {
    let mut w = World::new();
    apply(&mut w, cmds);
    w
}

/// The tank's ring beam (bottom ring node 0 to node 1): the dock beams copy its compliance,
/// damping, yield and break, being of about its length (0.45 m against 0.46 m).
fn ring_beam() -> [Real; 4] {
    let r = records(TANK)
        .into_iter()
        .find(|c| c.kind == 2 && c.a.min(c.b) == 0 && c.a.max(c.b) == 1)
        .expect("ring beam");
    [r.f[1], r.f[2], r.f[3], r.f[4]]
}

/// Bad events of the last step: yields, freezes, breaks.
fn bad_events(w: &World) -> (usize, usize, usize) {
    let n = |k: u32| w.events.iter().filter(|e| e.kind == k).count();
    (n(EVENT_YIELD), n(EVENT_FREEZE), n(EVENT_BREAK))
}

/// Gravity's share of a relative speed: one step of free fall, g · Δt (0.1635 m/s).
fn gravity_share() -> Real {
    gravity_at(Vec3::ZERO).length() * STEP_SECONDS
}

/// What a spawn run measured.
struct Spawn {
    /// The step the ghost ended (no overlapping pair left).
    steps: usize,
    /// Fastest the two centres of mass came apart, from their move over one step, m/s.
    rate: Real,
    /// Fastest relative speed of the two centres of mass, m/s.
    speed: Real,
    /// Fastest node, m/s.
    node: Real,
    hash: u64,
}

/// Runs a spawn scene `steps` steps: no yield, clamp, freeze or break in any step, the ghost
/// begins on the first step and ends, and nothing is ghosted again after.
fn spawn_run(cmds: &[Command], a: &[u32], b: &[u32], steps: usize, threads: u32) -> Spawn {
    let mut w = world_of(cmds);
    w.threads = threads;
    let mut out = Spawn { steps: 0, rate: 0.0, speed: 0.0, node: 0.0, hash: 0 };
    let sep = |w: &World| com(w, &b).0 - com(w, &a).0;
    let mut before = sep(&w);
    for s in 1..=steps {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        assert_eq!(bad_events(&w), (0, 0, 0), "step {s}: no yield, freeze or break");
        assert_eq!(w.clamped_nodes, 0, "step {s}: no clamp");
        let ghosted = !w.collide.ghosts.is_empty();
        if s == 1 {
            assert!(ghosted, "the overlap is ghosted from the first step");
        }
        if ghosted {
            assert_eq!(out.steps, 0, "step {s}: ghosted again after it ended");
        } else if out.steps == 0 {
            out.steps = s;
        }
        let now = sep(&w);
        out.rate = out.rate.max((now - before).length() / STEP_SECONDS);
        before = now;
        out.speed = out.speed.max((com(&w, &b).1 - com(&w, &a).1).length());
        for &i in a.iter().chain(b) {
            out.node = out.node.max(w.vel[i as usize].length());
        }
    }
    assert!(out.steps > 0, "the ghost ended within {steps} steps");
    out.hash = state_hash(&w);
    out
}

/// The half-inside scene with recovery cap `cap` (none sent when `None`: the 2 m/s default).
fn half_scene(cap: Option<Real>) -> (Vec<Command>, Vec<u32>, Vec<u32>) {
    let mut c = rock();
    if let Some(cap) = cap {
        c.push(cmd(CMD_SET_CONTACT, 0, 0, &[0.5, cap]));
    }
    let mut n = Counts::default();
    let a = place(&mut c, TANK, &mut n, UPRIGHT, Vec3::new(0.0, LIFT, 0.0));
    let b = place(&mut c, TANK, &mut n, UPRIGHT, Vec3::new(HALF, LIFT, 0.0));
    (c, a, b)
}

/// A tank spawned half inside another, both upright on rock, with the cap at 1, 2 and 4 m/s: the
/// pair is ghosted and pushed apart sideways at the cap, positions only, until no feature pair
/// overlaps. Bound: the centres come apart no faster than the cap plus gravity's share (g · Δt,
/// 0.16 m/s, for the settling of the spawn's 5 mm drop), their relative speed stays within
/// gravity's share, and no step yields, clamps, freezes or breaks. The separation time is the
/// distance to clear over the cap, within two steps.
#[test]
fn half_inside_spawn_separates_at_the_cap() {
    let mut times = Vec::new();
    for cap in [1.0, 2.0, 4.0] {
        let (c, a, b) = half_scene(Some(cap));
        let r = spawn_run(&c, &a, &b, 300, 1);
        let t = r.steps as Real * STEP_SECONDS;
        println!(
            "half inside, cap {cap} m/s: separated at step {} ({t:.3} s), rate {:.3} m/s, relative speed {:.4} m/s, fastest node {:.3} m/s",
            r.steps, r.rate, r.speed, r.node
        );
        assert!(r.rate <= cap + gravity_share(), "cap {cap}: came apart at {} m/s", r.rate);
        assert!(r.speed <= gravity_share(), "cap {cap}: relative speed {}", r.speed);
        times.push((cap, t));
    }
    // Time × cap is the same distance at every cap, within two steps of travel.
    let gone = times[0].0 * times[0].1;
    for &(cap, t) in &times {
        assert!((cap * t - gone).abs() <= 2.0 * cap * STEP_SECONDS + 0.01, "cap {cap}: {t} s");
    }
}

/// After the ghost the pair stays apart and comes to rest: two seconds later neither tank's
/// centre moves faster than 1 cm/s and they keep their distance within 5 mm.
#[test]
fn separated_pair_settles_apart() {
    let (c, a, b) = half_scene(None);
    let mut w = world_of(&c);
    for _ in 0..180 {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
    }
    let d0 = (com(&w, &b).0 - com(&w, &a).0).length();
    for _ in 0..120 {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        assert!(w.collide.ghosts.is_empty());
        assert_eq!(bad_events(&w), (0, 0, 0));
    }
    let d1 = (com(&w, &b).0 - com(&w, &a).0).length();
    let (va, vb) = (com(&w, &a).1.length(), com(&w, &b).1.length());
    println!("settled: centres {d0:.4} m then {d1:.4} m apart, speeds {va:.2e} and {vb:.2e} m/s");
    assert!(va < 0.01 && vb < 0.01);
    assert!((d1 - d0).abs() < 0.005, "the pair stays apart");
}

/// The deepest overlap tried: a pod spawned fully inside a tank on the rock, upright and turned
/// 22.5° (its nodes then between the tank's). Their centres are one above the other, so the ghost
/// pushes the pod out along +x; it is out within 1.2 s and never flung: no yield, clamp, freeze or
/// break, the centres coming apart and their relative speed within the cap plus gravity's share,
/// and the fastest node under 0.3 m/s (the spawn's drop onto the rock alone gives 0.26).
#[test]
fn pod_inside_tank_separates_without_flinging() {
    let (c8, s8) = (0.923_879_532_511_286_7, 0.382_683_432_365_089_8);
    for (turn, tag) in [(UPRIGHT, "pod upright"), ((c8, s8), "pod turned 22.5°")] {
        let mut c = rock();
        let mut n = Counts::default();
        let a = place(&mut c, TANK, &mut n, UPRIGHT, Vec3::new(0.0, LIFT, 0.0));
        let b = place(&mut c, POD, &mut n, turn, Vec3::new(0.0, LIFT, 0.0));
        let r = spawn_run(&c, &a, &b, 300, 1);
        let t = r.steps as Real * STEP_SECONDS;
        println!(
            "{tag} inside a tank: separated at step {} ({t:.3} s), rate {:.3} m/s, relative speed {:.4} m/s, fastest node {:.3} m/s",
            r.steps, r.rate, r.speed, r.node
        );
        assert!(r.rate <= 2.0 + gravity_share());
        assert!(r.speed <= 2.0 + gravity_share());
        assert!(r.node < 0.3);
        assert!(t < 1.2, "{tag}: out in {t} s");
    }
}

/// The ghost's direction never has a part along gravity; centres one above the other go along x.
#[test]
fn ghost_direction_is_level() {
    let d = ghost_direction(Vec3::ZERO, Vec3::new(0.3, -0.4, 0.4));
    assert!((d - Vec3::new(0.6, 0.0, 0.8)).length() < 1e-12);
    assert_eq!(ghost_direction(Vec3::ZERO, Vec3::new(0.0, -0.5, 0.0)), Vec3::new(1.0, 0.0, 0.0));
}

/// A shallow spawned overlap (under one step's recovery, 3.3 cm at 2 m/s; 2 cm here) is not
/// ghosted: the contact drains it as in phase 8.5. Its 137 contacts each take up to the cap, so
/// the pair pops apart at the cap (2.1 m/s; the per-contact cap is a later pass, ER 008) and the
/// tanks rock on the rock, but within the same bound as a ghost (the cap plus gravity's share),
/// with no yield, clamp, freeze or break, and they are at rest within 4 s.
#[test]
fn shallow_spawn_overlap_is_not_ghosted() {
    let mut c = rock();
    let mut n = Counts::default();
    let a = place(&mut c, TANK, &mut n, UPRIGHT, Vec3::new(0.0, LIFT, 0.0));
    // The tank's flat walls face ±x, their nodes 0.554 m out (0.6 · cos 22.5°): B's −x wall
    // against A's +x wall, their spheres (0.215 m) 2 cm into each other.
    let gap = 2.0 * 0.6 * 0.923_879_532_511_286_7 + 2.0 * 0.215 - 0.02;
    let b = place(&mut c, TANK, &mut n, UPRIGHT, Vec3::new(gap, LIFT, 0.0));
    let mut w = world_of(&c);
    let (mut touched, mut fastest, mut rest_at) = (false, 0.0 as Real, 0usize);
    for s in 1..=300 {
        let st = step_with_rule(&mut w, SubstepRule::DEFAULT);
        assert!(w.collide.ghosts.is_empty(), "step {s}: not ghosted");
        assert_eq!(bad_events(&w), (0, 0, 0), "step {s}");
        assert_eq!(w.clamped_nodes, 0, "step {s}");
        touched |= st.craft_contacts > 0;
        let speed = (com(&w, &b).1 - com(&w, &a).1).length();
        fastest = fastest.max(speed);
        if speed >= 0.01 {
            rest_at = 0;
        } else if rest_at == 0 {
            rest_at = s;
        }
    }
    println!(
        "shallow overlap (2 cm): fastest relative speed {fastest:.3} m/s, under 1 cm/s from step {rest_at} ({:.2} s)",
        rest_at as Real * STEP_SECONDS
    );
    assert!(touched, "the overlap was a contact");
    assert!(fastest <= 2.0 + gravity_share());
    assert!(rest_at > 0 && rest_at as Real * STEP_SECONDS < 4.0, "at rest within 4 s");
}

/// Two tanks in free fall (no ground), axis on y, B's bottom ring 0.45 m over A's top ring (the
/// ring spheres' surfaces 2 cm apart). `drift` is B's speed towards A, given by one step of force
/// on each of B's nodes before the dock. Returns the world after that step, both node lists and
/// the dock commands (A's top ring to B's bottom ring, the tank's ring beam spec).
fn dock_scene(drift: Real) -> (World, Vec<u32>, Vec<u32>, Vec<Command>) {
    let mut c = Vec::new();
    let mut n = Counts::default();
    let a = place(&mut c, TANK, &mut n, UPRIGHT, Vec3::new(0.0, 10.0, 0.0));
    let b = place(&mut c, TANK, &mut n, UPRIGHT, Vec3::new(0.0, 10.0 + 1.8 + 0.45, 0.0));
    let mut w = world_of(&c);
    if drift != 0.0 {
        let push: Vec<Command> = b
            .iter()
            .map(|&i| cmd(CMD_ADD_FORCE, i, 0, &[0.0, -drift / (w.inv_mass[i as usize] * STEP_SECONDS), 0.0]))
            .collect();
        apply(&mut w, &push);
    }
    step_with_rule(&mut w, SubstepRule::DEFAULT);
    let spec = ring_beam();
    let dock = (0..8).map(|k| cmd(CMD_DOCK, a[8 + k], b[k], &spec)).collect();
    (w, a, b, dock)
}

fn momentum(w: &World, nodes: &[u32]) -> Vec3 {
    let (_, v, m) = com(w, nodes);
    v * m
}

/// Kinetic energy of `nodes` in their centre of mass's frame, J.
fn inner_energy(w: &World, nodes: &[u32]) -> Real {
    let (_, vc, _) = com(w, nodes);
    nodes.iter().map(|&i| 0.5 / w.inv_mass[i as usize] * (w.vel[i as usize] - vc).length_squared()).sum()
}

/// A dock at rest: the beams' rest length is the current length, so on its first step each dock
/// beam carries no force (bound 1e-6 N, against 0.7 kN of tank weight in free fall it is all
/// rounding); after the step's vessel check the two tanks are one vessel with no craft pair left.
#[test]
fn fresh_dock_carries_no_force() {
    let (mut w, a, b, dock) = dock_scene(0.0);
    assert_ne!(w.node_vessel(a[0]), w.node_vessel(b[0]), "two vessels before the dock");
    let beams = apply(&mut w, &dock);
    for (k, &j) in beams.iter().enumerate() {
        let len = (w.pos[b[k] as usize] - w.pos[a[8 + k] as usize]).length();
        assert_eq!(w.rest[j as usize], len, "rest is the current length");
    }
    step_with_rule(&mut w, SubstepRule::DEFAULT);
    let worst = beams.iter().map(|&j| w.last_lambda[j as usize].abs()).fold(0.0, Real::max);
    println!("fresh dock: largest dock beam force on its first step {worst:.2e} N");
    assert!(worst < 1e-6, "first-step force {worst} N");
    assert_eq!(w.node_vessel(a[0]), w.node_vessel(b[0]), "one vessel after the dock");
    assert!(w.collide.pairs.is_empty(), "no craft pair inside the docked vessel");
}

/// A dock while B drifts at 0.3 m/s towards A: the pair keeps its momentum (less gravity's, bound
/// 1e-9 of it), the beams take the drift without yield or break, and in two seconds the relative
/// motion has died out (under 1 mm/s).
#[test]
fn drifting_dock_keeps_momentum() {
    let (mut w, a, b, dock) = dock_scene(0.3);
    let both: Vec<u32> = a.iter().chain(&b).copied().collect();
    let rel = (com(&w, &b).1 - com(&w, &a).1).y;
    assert!((rel + 0.3).abs() < 1e-3, "drifting at {rel} m/s");
    apply(&mut w, &dock);
    let (_, _, mass) = com(&w, &both);
    let p0 = momentum(&w, &both);
    let g = gravity_at(Vec3::ZERO);
    let mut peak: Real = 0.0;
    for s in 1..=120 {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        assert_eq!(bad_events(&w), (0, 0, 0), "step {s}");
        let p = momentum(&w, &both) - g * (mass * s as Real * STEP_SECONDS);
        peak = peak.max((p - p0).length());
    }
    let left = (com(&w, &b).1 - com(&w, &a).1).length();
    println!(
        "drifting dock: momentum off by {peak:.2e} kg m/s of {:.1}, relative speed after 2 s {left:.2e} m/s",
        p0.length()
    );
    assert!(peak <= 1e-9 * p0.length().max(1.0));
    assert!(left < 1e-3);
}

/// Undocking: the settled drifting pair's dock beams broken (`CMD_BREAK_BEAM`). In the next two
/// seconds the pair's kinetic energy in its own frame never rises above what it had plus the
/// elastic energy the dock beams held (`λ² · compliance / 2` each), bound 1e-9 J.
#[test]
fn undocking_adds_no_energy() {
    let (mut w, a, b, dock) = dock_scene(0.3);
    let both: Vec<u32> = a.iter().chain(&b).copied().collect();
    let beams = apply(&mut w, &dock);
    for _ in 0..120 {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
    }
    let held: Real =
        beams.iter().map(|&j| 0.5 * w.last_lambda[j as usize].powi(2) * w.compliance[j as usize]).sum();
    let e0 = inner_energy(&w, &both);
    let undock: Vec<Command> = beams.iter().map(|&j| cmd(CMD_BREAK_BEAM, j, 0, &[])).collect();
    apply(&mut w, &undock);
    let mut most: Real = 0.0;
    for s in 1..=120 {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
        let (y, f, _) = bad_events(&w);
        assert_eq!((y, f), (0, 0), "step {s}: no yield or freeze");
        assert!(w.collide.ghosts.is_empty(), "the undocked rings do not overlap");
        most = most.max(inner_energy(&w, &both));
    }
    assert_ne!(w.node_vessel(a[0]), w.node_vessel(b[0]), "two vessels again");
    println!("undock: inner energy {e0:.3e} J before, at most {most:.3e} J after; the dock beams held {held:.3e} J");
    assert!(most <= e0 + held + 1e-9);
}

/// The spawn hash scene: the half-inside pair, default settings, 120 steps.
fn spawn_hash(threads: u32) -> u64 {
    let (c, a, b) = half_scene(None);
    spawn_run(&c, &a, &b, SPAWN_HASH_STEPS, threads).hash
}

/// The dock hash scene: the drifting dock, 60 steps after the dock.
fn dock_hash(threads: u32) -> u64 {
    let (mut w, _, _, dock) = dock_scene(0.3);
    w.threads = threads;
    apply(&mut w, &dock);
    for _ in 0..DOCK_HASH_STEPS {
        step_with_rule(&mut w, SubstepRule::DEFAULT);
    }
    state_hash(&w)
}

/// Both scenes' hashes, pinned, on 1 and 8 threads (`test/dock.test.ts` checks WebAssembly).
#[test]
fn spawn_and_dock_hashes_are_pinned() {
    let (s1, d1) = (spawn_hash(1), dock_hash(1));
    println!("spawn hash {s1:#018x}, dock hash {d1:#018x}");
    assert_eq!((spawn_hash(8), dock_hash(8)), (s1, d1), "8 threads give the 1-thread hashes");
    assert_eq!(s1, SPAWN_HASH);
    assert_eq!(d1, DOCK_HASH);
}
