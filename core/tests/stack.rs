//! Phase 8.8: stacks at rest, and craft on soft ground. Scenes from the generators' own parts
//! (`test/fixtures/*.cmds`): a tank resting on a tank on rock for 10 simulated minutes, a
//! three-high stack, the same two-high stack on mud, the stack asleep and knocked, and the rover
//! parked on the raft's deck in still water. Run with `--nocapture` to see the measured numbers
//! the engineering record logs. The long runs are ignored in debug builds.

#[path = "support/parts.rs"]
mod parts;

use beam_core::command::{Command, CMD_ADD_FORCE, CMD_SET_JOINT_TARGET, CMD_SET_SLEEPING, CMD_SET_WATER};
use beam_core::event::{EVENT_BREAK, EVENT_FREEZE, EVENT_YIELD};
use beam_core::hull::pieces;
use beam_core::maths::PI;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{gravity_at, state_hash, step_with_rule, total_energy, StepStats};
use beam_core::solver::SubstepRule;
use beam_core::world::World;
use parts::*;

/// The bottom ring's height on the ground: just over the ring spheres' 0.215 m (as 8.7).
const LIFT: Real = 0.22;
/// A tank's height between its ring planes.
const TANK_H: Real = 1.8;
/// Ring sphere radius, and the gap between the ring planes of a stacked pair: the spheres 5 mm
/// apart, so a stack spawns with no overlap at all (the ghost threshold is 3.33 cm).
const R: Real = 0.215;
const RING_GAP: Real = 2.0 * R + 0.005;
/// Steps to settle after the spawn's 5 mm drops, then the 10 simulated minutes measured.
const SETTLE: usize = 3_000;
const TEN_MINUTES: usize = 36_000;
/// `test/stack.test.ts` builds both hash scenes from the same bytes.
const STACK_HASH: u64 = 0xda09_0d81_add5_f151;
const RAFT_HASH: u64 = 0xd86e_2c8f_3dbd_435f;
/// The raft scene's placing as f64 bits: the raft's lift to its summed draft, then the rover's
/// place (x, y, z). `test/stack.test.ts` builds the scene from these, since the draft search runs
/// natively here.
const RAFT_PLACING: [u64; 4] = [0xbfa0_bf77_5724_885c, 0x3ffa_8c71_3262_21af, 0x3fea_eb11_8d6a_de05, 0x3fef_a01b_8e8a_3da1];
const HASH_STEPS: usize = 300;

fn g() -> Real {
    gravity_at(Vec3::ZERO).length()
}

fn step(w: &mut World) -> StepStats {
    step_with_rule(w, SubstepRule::DEFAULT)
}

/// `levels` upright tanks stacked on `ground`, ring on ring, centred on the origin.
fn tower(ground: Vec<Command>, levels: usize) -> (Vec<Command>, Vec<Vec<u32>>) {
    let mut c = ground;
    let mut n = Counts::default();
    let tanks = (0..levels)
        .map(|k| place(&mut c, TANK, &mut n, UPRIGHT, Vec3::new(0.0, LIFT + k as Real * (TANK_H + RING_GAP), 0.0)))
        .collect();
    (c, tanks)
}

/// Bad events of the last step: yields, freezes, breaks.
fn bad_events(w: &World) -> (usize, usize, usize) {
    let n = |k: u32| w.events.iter().filter(|e| e.kind == k).count();
    (n(EVENT_YIELD), n(EVENT_FREEZE), n(EVENT_BREAK))
}

/// Sum of the absolute values of the terms of `total_energy`: the scale rounding acts on (1.6).
fn energy_scale(w: &World) -> Real {
    let mut s = 0.0;
    for i in 0..w.node_count() as usize {
        if w.inv_mass[i] == 0.0 {
            continue;
        }
        let m = 1.0 / w.inv_mass[i];
        s += (0.5 * m * w.vel[i].length_squared()).abs() + (m * gravity_at(w.pos[i]).y * w.pos[i].y).abs();
    }
    for b in 0..w.beam_count() as usize {
        let c = (w.pos[w.beam_b[b] as usize] - w.pos[w.beam_a[b] as usize]).length() - w.rest[b];
        s += 0.5 * c * c / w.compliance[b];
    }
    s
}

/// Per-node forces of `per_kg` newtons per kilogram on `nodes`, for the coming step.
fn push(w: &World, nodes: &[u32], per_kg: Vec3) -> Vec<Command> {
    nodes
        .iter()
        .map(|&i| {
            let f = per_kg * (1.0 / w.inv_mass[i as usize]);
            cmd(CMD_ADD_FORCE, i, 0, &[f.x, f.y, f.z])
        })
        .collect()
}

/// What a rest run measured after its settle.
struct Rest {
    settled: Real,
    tolerance: Real,
    max_rise: Real,
    /// Largest move of each tank's centre of mass from where it was at the settle, m.
    creep: Vec<Real>,
    craft_contacts: u32,
}

/// A stack of `levels` on rock: no ghost, clamp or bad event on any step; after `settle` steps
/// the energy and the tanks' centres of mass are taken, and then watched for `steps` more.
fn rest_run(levels: usize, settle: usize, steps: usize) -> Rest {
    let (c, t) = tower(rock(), levels);
    let mut w = world_of(&c);
    let mut out = Rest { settled: 0.0, tolerance: 0.0, max_rise: Real::MIN, creep: vec![0.0; levels], craft_contacts: 0 };
    let mut at = Vec::new();
    for s in 1..=settle + steps {
        let st = step(&mut w);
        assert!(w.collide.ghosts.is_empty(), "step {s}: nothing spawned overlapping");
        assert_eq!(bad_events(&w), (0, 0, 0), "step {s}: no yield, freeze or break");
        assert_eq!(w.clamped_nodes, 0, "step {s}: no clamp");
        let e = total_energy(&w);
        if s == settle {
            out.settled = e;
            out.tolerance = 1024.0 * Real::EPSILON * energy_scale(&w);
            at = t.iter().map(|n| com(&w, n).0).collect();
        } else if s > settle {
            out.max_rise = out.max_rise.max(e - out.settled);
            for (k, n) in t.iter().enumerate() {
                out.creep[k] = out.creep[k].max((com(&w, n).0 - at[k]).length());
            }
            out.craft_contacts = st.craft_contacts;
        }
    }
    out
}

fn check_rest(r: &Rest, what: &str) {
    check_rest_within(r, what, r.tolerance);
}

/// [`check_rest`] with the energy held to `allowed` J.
fn check_rest_within(r: &Rest, what: &str, allowed: Real) {
    println!(
        "{what}: settled {:.6e} J, largest rise {:.3e} J (tolerance {:.3e} J), creep {:?} m, {} craft contacts",
        r.settled,
        r.max_rise,
        r.tolerance,
        r.creep.iter().map(|c| format!("{c:.2e}")).collect::<Vec<_>>(),
        r.craft_contacts
    );
    assert!(r.max_rise <= allowed, "{what}: no energy gained ({:.3e} J)", r.max_rise);
    for (k, c) in r.creep.iter().enumerate() {
        assert!(*c < 1e-3, "{what}: tank {k} crept {c} m");
    }
    assert!(r.craft_contacts > 0, "{what}: the tanks rest on each other");
}

/// The resting stack: a tank on a tank on rock, 10 simulated minutes after a 50 s settle. One
/// craft contact pass per substep holds it (no cure needed).
#[test]
#[ignore = "slow in debug; run with cargo test --release -- --ignored"]
fn two_high_rests_ten_minutes() {
    check_rest(&rest_run(2, SETTLE, TEN_MINUTES), "two-high, 10 min");
}

/// The three-high stack stands 60 s after its settle, with the same rest checks.
#[test]
#[ignore = "slow in debug; run with cargo test --release -- --ignored"]
fn three_high_stands_a_minute() {
    check_rest(&rest_run(3, 2 * SETTLE, 3_600), "three-high, 60 s");
}

/// The resting checks on a short run, so the debug suite holds the stack too. At 15 s the stack is
/// still settling its last micro-joules, so the energy is held to a part in 10⁹ of the energy
/// scale (rounding level is the 10-minute test's).
#[test]
fn two_high_rests_briefly() {
    let r = rest_run(2, 900, 300);
    check_rest_within(&r, "two-high, 5 s after 15 s", r.tolerance / (1024.0 * Real::EPSILON) * 1e-9);
}

// ---- Mud ----

/// The lower tank's ground contacts: its 8 ring nodes and the 20 beams between them (midpoint
/// contacts), each a 0.215 m footprint.
const FOOTPRINTS: Real = 28.0;

/// Total weight of the two-high stack over the lower tank's footprint, Pa (3.38 kPa).
fn stack_pressure() -> Real {
    2.0 * 700.0 * g() / (FOOTPRINTS * PI * R * R)
}

/// A mud ground: one soft row over a 200 m base, the deform grid from −16 m. The stiffness,
/// friction and depth are the game's mud; the damping is a hundredth of its (the record says why:
/// the damper carries part of a light node's weight at rest, which the stamp rule does not
/// count), and the bearing is the scene's own.
fn mud(bearing: Real) -> Vec<Command> {
    vec![
        cmd(7, 2, 2, &[-100.0, -100.0, 200.0, 0.8]),
        cmd(24, 1, 0, &[1e6, 1e3, 0.30, bearing, 1.0]),
        cmd(25, 0, 1, &[1.0]),
        cmd(26, 0, 0, &[-16.0, -16.0]),
    ]
}

struct Mud {
    /// Dented vertices (more than 0.1 mm under the base), the farthest from the axis, the deepest.
    dented: usize,
    farthest: Real,
    deepest: Real,
    /// Mean depth of the lower tank's ring spheres' bottoms under the base ground.
    sink: Real,
    /// Upper tank's centre of mass off the axis.
    lean: Real,
}

/// The two-high stack on mud of `bearing`: its weight eased on over 30 s (an upward relief force
/// on every node falling from its weight to zero, as 7.2's slow loading), then held 50 s. Asserts
/// on every step: no ghost or bad event, no more ground contacts than the lower tank's footprints
/// (the upper tank never touches the ground) and no more stamps than ground contacts.
fn mud_run(bearing: Real) -> Mud {
    let (c, t) = tower(mud(bearing), 2);
    let mut w = world_of(&c);
    let all: Vec<u32> = t.iter().flatten().cloned().collect();
    let ring: Vec<u32> = t[0].iter().cloned().filter(|&i| w.pos[i as usize].y < LIFT + 0.01).collect();
    assert_eq!(ring.len(), 8);
    for s in 0..4_800usize {
        if s < 1_800 {
            let relief = 1.0 - s as Real / 1_800.0;
            { let f = push(&w, &all, Vec3::new(0.0, relief * g(), 0.0)); apply(&mut w, &f); }
        }
        let st = step(&mut w);
        assert!(w.collide.ghosts.is_empty());
        assert_eq!(bad_events(&w), (0, 0, 0), "step {s}: no yield, freeze or break");
        assert!(st.contacts + st.beam_contacts <= FOOTPRINTS as u32, "step {s}: only the lower tank on the ground");
        assert!(st.stamp_requests <= st.contacts + st.beam_contacts, "step {s}: stamps only from ground contacts");
        assert!(t[1].iter().all(|&i| w.pos[i as usize].y > 1.5), "the upper tank stays on the lower");
    }
    let gr = w.terrain.as_ref().unwrap().grid.as_ref().unwrap();
    let mut out = Mud { dented: 0, farthest: 0.0, deepest: 0.0, sink: 0.0, lean: 0.0 };
    for j in 0..128 {
        for i in 0..128 {
            let h = gr.heights[i + j * 128];
            if h < -1e-4 {
                let (x, z) = (gr.x0 + i as Real * 0.25, gr.z0 + j as Real * 0.25);
                out.dented += 1;
                out.farthest = out.farthest.max((x * x + z * z).sqrt());
                out.deepest = out.deepest.min(h);
            }
        }
    }
    out.sink = ring.iter().map(|&i| R - w.pos[i as usize].y).sum::<Real>() / 8.0;
    let up = com(&w, &t[1]).0;
    out.lean = (up.x * up.x + up.z * up.z).sqrt();
    out
}

/// On mud the load reaches the ground through the lower tank alone: the ground yields when the
/// bearing is 5% under the stack's total weight over the lower tank's footprint, and stays
/// untouched when it is 5% over. The dent lies only under the lower tank's ring (its radius
/// 0.6 m, plus a footprint and half a cell's diagonal), no deeper than the footing depth, and the
/// stack stands.
#[test]
#[ignore = "slow in debug; run with cargo test --release -- --ignored"]
fn stack_on_mud_yields_at_its_total_weight() {
    let p = stack_pressure();
    let soft = mud_run(p / 1.05);
    let firm = mud_run(p * 1.05);
    for (what, m) in [("bearing 5% under", &soft), ("bearing 5% over", &firm)] {
        println!(
            "mud, {what} the stack's {p:.0} Pa: {} vertices dented, farthest {:.3} m, deepest {:.4} m, ring sink {:.4} m, lean {:.4} m",
            m.dented, m.farthest, m.deepest, m.sink, m.lean
        );
    }
    let footing = 2.0 * R * 0.05;
    println!("footing depth with the bearing 5% under: {footing:.4} m");
    assert!(soft.dented > 0 && soft.deepest < -5e-3, "the stack's total weight dents the mud");
    assert!(soft.farthest <= 0.6 + R + 0.177, "the dent lies under the lower tank: {}", soft.farthest);
    assert!(soft.sink > 0.0 && soft.sink <= footing, "it sinks, no deeper than the footing depth");
    assert!(soft.lean < 0.01, "the stack stands: lean {}", soft.lean);
    assert_eq!(firm.dented, 0, "with the bearing 5% over, the grid is untouched");
    assert!(firm.lean < 0.01);
}

// ---- Sleep ----

/// Segments of `nodes`, sorted and unique.
fn segments(w: &World, nodes: &[u32]) -> Vec<u32> {
    let mut s: Vec<u32> = nodes.iter().map(|&i| w.node_segment[i as usize]).collect();
    s.sort_unstable();
    s.dedup();
    s
}

fn asleep(w: &World, segs: &[u32]) -> bool {
    segs.iter().all(|&s| w.sleep.asleep[s as usize] != 0)
}

fn awake(w: &World, segs: &[u32]) -> bool {
    segs.iter().all(|&s| w.sleep.asleep[s as usize] == 0)
}

/// The resting stack with sleeping on falls asleep, both tanks, as one body (the craft contact
/// between them joins their segments, phase 8.8). The knock: the upper tank is lifted by twice its
/// weight for 0.1 s, a force jump that wakes the body, so both tanks wake on the same step. The
/// pair then rests stacked again with no bad event.
#[test]
#[ignore = "slow in debug; run with cargo test --release -- --ignored"]
fn resting_stack_sleeps_and_a_knock_wakes_both() {
    let (mut c, t) = tower(rock(), 2);
    c.push(cmd(CMD_SET_SLEEPING, 1, 0, &[]));
    let mut w = world_of(&c);
    let (lo, hi) = (segments(&w, &t[0]), segments(&w, &t[1]));
    let mut slept = None;
    for s in 1..=3_600usize {
        step(&mut w);
        assert_eq!(bad_events(&w), (0, 0, 0));
        if asleep(&w, &lo) && asleep(&w, &hi) {
            slept = Some(s);
            break;
        }
    }
    let slept = slept.expect("the resting stack falls asleep within 60 s");
    let lower_at = com(&w, &t[0]).0;
    for _ in 0..60 {
        step(&mut w);
    }
    assert!(asleep(&w, &lo) && asleep(&w, &hi), "and stays asleep");
    // Asleep the stack is one rigid body (phase 8.8). Its corners on rock take one shared push
    // before the per-corner pass (ER 008, the 8.8 walk cured), so it comes to rest instead of
    // rocking and walking a few mm/s; a second asleep is held to 1 mm.
    let moved = com(&w, &t[0]).0 - lower_at;
    println!("asleep 1 s: the lower tank moved {:.2e} m", moved.length());
    assert!(moved.length() < 1e-3, "asleep, the stack stays within 1 mm: {moved:?}");
    let (mut upper_woke, mut both) = (None, None);
    for s in 1..=600usize {
        if s <= 6 {
            { let f = push(&w, &t[1], Vec3::new(0.0, 2.0 * g(), 0.0)); apply(&mut w, &f); }
        }
        step(&mut w);
        assert_eq!(bad_events(&w), (0, 0, 0), "knock step {s}: no yield, freeze or break");
        if upper_woke.is_none() && awake(&w, &hi) {
            upper_woke = Some(s);
        }
        if both.is_none() && awake(&w, &hi) && awake(&w, &lo) {
            both = Some(s);
        }
    }
    println!("sleep: asleep at step {slept}; knock: upper awake at step {upper_woke:?}, both at {both:?}");
    assert_eq!(upper_woke, Some(1), "the force jump wakes the upper tank");
    assert_eq!(both, Some(1), "and the lower tank with it: one body");
    let (a, b) = (com(&w, &t[0]).0, com(&w, &t[1]).0);
    println!("after the knock: the upper tank off the lower by {:.4} m, {:.4} m", b.x - a.x, b.z - a.z);
    assert!((b.x - a.x).abs() < 0.01 && (b.z - a.z).abs() < 0.01, "the pair rests stacked again");
}

// ---- The rover on the raft ----

const WATER_DENSITY: Real = 1025.0;

/// Summed buoyant force (N, up) on the live hull triangles with every node moved by `dy`, still
/// water at level 0.
fn buoyancy(w: &World, dy: Real) -> Real {
    let mut f = 0.0;
    for t in 0..w.hull.a.len() {
        if !w.hull_tri_live(t) {
            continue;
        }
        let p = [w.hull.a[t], w.hull.b[t], w.hull.c[t]].map(|i| w.pos[i as usize] + Vec3::new(0.0, dy, 0.0));
        let (ps, n) = pieces(p, p.map(|q| -q.y), WATER_DENSITY, g());
        f += ps[..n].iter().map(|x| x.force.y).sum::<Real>();
    }
    f
}

/// The rise that floats the world's hull for `weight`: the `dy` whose buoyancy equals it.
fn float_shift(w: &World, weight: Real) -> Real {
    let (mut lo, mut hi) = (-3.0, 3.0);
    for _ in 0..100 {
        let mid = 0.5 * (lo + hi);
        if buoyancy(w, mid) > weight {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    0.5 * (lo + hi)
}

struct RaftScene {
    cmds: Vec<Command>,
    raft: Vec<u32>,
    rover: Vec<u32>,
}

/// The raft at its draft for the raft and rover together, in still water with no ground, and the
/// rover parked (drive speed zero) on its deck over the raft's centre of mass, 1 cm above it.
fn raft_scene() -> RaftScene {
    let water = cmd(CMD_SET_WATER, 0, 0, &[0.0, WATER_DENSITY]);
    let nodes = |b: &[u8]| records(b).into_iter().filter(|c| c.kind == 1).collect::<Vec<_>>();
    let mut probe = vec![water];
    let raft = place(&mut probe, RAFT, &mut Counts::default(), UPRIGHT, Vec3::ZERO);
    let w = world_of(&probe);
    let (mid, _, raft_mass) = com(&w, &raft);
    let rover_mass: Real = nodes(ROVER).iter().map(|c| 1.0 / c.f[3]).sum();
    let dy = float_shift(&w, (raft_mass + rover_mass) * g());
    let deck = nodes(RAFT).iter().map(|c| c.f[1] + c.f[4]).fold(Real::NEG_INFINITY, Real::max) + dy;
    let bottom = nodes(ROVER).iter().map(|c| c.f[1] - c.f[4]).fold(Real::INFINITY, Real::min);

    let at = Vec3::new(mid.x, deck - bottom + 0.01, mid.z);
    let bits = [dy.to_bits(), at.x.to_bits(), at.y.to_bits(), at.z.to_bits()];
    assert_eq!(bits, RAFT_PLACING, "the raft's lift and the rover's place `test/stack.test.ts` copies");
    let mut cmds = vec![water];
    let mut n = Counts::default();
    let raft = place(&mut cmds, RAFT, &mut n, UPRIGHT, Vec3::new(0.0, dy, 0.0));
    let before = n;
    let rover = place(&mut cmds, ROVER, &mut n, UPRIGHT, at);
    for c in cmds.iter_mut().filter(|c| c.kind == CMD_SET_JOINT_TARGET) {
        c.f[0] = 0.0;
    }
    cmds.extend(collide_flags(false, before.nodes, n.nodes - before.nodes));
    cmds.extend(collide_flags(true, before.beams, n.beams - before.beams));
    RaftScene { cmds, raft, rover }
}

/// The rover parked on the raft's deck rides it: settled 30 s, the raft floats at the draft of
/// their summed mass (the rise that would float it for that weight is under 1% of its draft);
/// then the raft is pushed for 2 s and coasts 5 s, and the rover goes with it.
#[test]
#[ignore = "slow in debug; run with cargo test --release -- --ignored"]
fn rover_rides_the_raft_at_their_summed_draft() {
    let sc = raft_scene();
    let mut w = world_of(&sc.cmds);
    let (mr, mv) = (com(&w, &sc.raft).2, com(&w, &sc.rover).2);
    let mut craft = 0;
    for s in 1..=1_800usize {
        let st = step(&mut w);
        assert!(w.collide.ghosts.is_empty());
        assert_eq!(bad_events(&w), (0, 0, 0), "step {s}: no yield, freeze or break");
        craft = st.craft_contacts;
    }
    let off = float_shift(&w, (mr + mv) * g());
    let draft = -sc.raft.iter().map(|&i| w.pos[i as usize].y).fold(Real::INFINITY, Real::min);
    let rel = |w: &World| com(w, &sc.rover).0 - com(w, &sc.raft).0;
    let r0 = rel(&w);
    println!(
        "raft {mr:.0} kg, rover {mv:.0} kg: draft {draft:.4} m, off their summed draft by {off:.2e} m ({:.3}%), {craft} craft contacts",
        100.0 * off.abs() / draft
    );
    assert!(craft > 0, "the rover rests on the deck");
    assert!(off.abs() < 0.01 * draft, "the raft floats at the draft of their summed mass");
    let a = Vec3::new(0.25 * (mr + mv) / mr, 0.0, 0.0);
    let mut slip: Real = 0.0;
    for s in 1..=420usize {
        if s <= 120 {
            { let f = push(&w, &sc.raft, a); apply(&mut w, &f); }
        }
        step(&mut w);
        assert_eq!(bad_events(&w), (0, 0, 0), "push step {s}: no yield, freeze or break");
        slip = slip.max((rel(&w) - r0).length());
    }
    let v = com(&w, &sc.raft).1;
    println!("pushed: raft at {:.3} m/s, the rover moved at most {slip:.4} m on the deck", v.x);
    assert!(v.x > 0.1, "the raft moves");
    assert!(slip < 0.05, "the rover rides the raft");
}

// ---- Hashes ----

fn run_hash(cmds: &[Command], threads: u32) -> u64 {
    let mut w = world_of(cmds);
    w.threads = threads;
    for _ in 0..HASH_STEPS {
        step(&mut w);
    }
    state_hash(&w)
}

/// Both scenes' hashes after 300 steps, pinned, on 1 and 8 threads (`test/stack.test.ts` checks
/// WebAssembly).
#[test]
fn stack_and_raft_hashes_are_pinned() {
    let (stack, raft) = (tower(rock(), 2).0, raft_scene().cmds);
    let (s1, r1) = (run_hash(&stack, 1), run_hash(&raft, 1));
    println!("stack hash {s1:#018x}, raft hash {r1:#018x}");
    assert_eq!((run_hash(&stack, 8), run_hash(&raft, 8)), (s1, r1), "8 threads give the 1-thread hashes");
    assert_eq!(s1, STACK_HASH);
    assert_eq!(r1, RAFT_HASH);
}
