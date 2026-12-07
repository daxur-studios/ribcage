//! The debug view's core writer, phase 26.1 (plan 026).
//!
//! - One test per category reads known primitives from a stated scene: the record layout,
//!   category, kind, sub, index, value and points of [`beam_core::debug`].
//! - The hash is the same with every mask as with no call, on 1, 2 and 8 threads, for the rover on
//!   rock (contacts, collide flags), the raft afloat on a 100 m planet (water, parking) and the
//!   three wheeled carts of `test/fixtures/wheel-carts.cmds` (wheels, joints).
//! - Mask 0 costs nothing next to a step.
//!
//! Run: `cargo test --release --test debug_view`.

#[path = "support/parts.rs"]
mod parts;

use beam_core::command::*;
use beam_core::debug::*;
use beam_core::planet::gravity_at;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::{BeamSpec, World};
use parts::{apply, cmd, collide_flags, place, place_by, records, rock, Counts, RAFT, ROVER, UPRIGHT};

/// The three wheeled carts of `test/fixtures/wheel-carts.cmds` (plan 014, J7).
const CARTS: &[u8] = include_bytes!("../../test/fixtures/wheel-carts.cmds");

fn carts_world(threads: u32) -> World {
    let mut w = World::new();
    w.threads = threads;
    apply(&mut w, &records(CARTS));
    w
}

/// One primitive as written.
#[derive(Clone, Copy, Debug)]
struct Prim {
    kind: u32,
    cat: u32,
    a: Vec3,
    b: Vec3,
    radius: Real,
    value: Real,
    index: u32,
    sub: u32,
}

fn prims_at(w: &World, mask: u32, origin: Vec3) -> Vec<Prim> {
    let mut buf = Vec::new();
    let n = write_debug(w, mask, origin, &mut buf) as usize;
    assert_eq!(buf.len(), n * RECORD_F32, "the count matches the buffer");
    buf.chunks(RECORD_F32)
        .map(|r| {
            let v = |k: usize| r[k] as Real;
            Prim {
                kind: r[0] as u32,
                cat: r[1] as u32,
                a: Vec3::new(v(2), v(3), v(4)),
                b: Vec3::new(v(5), v(6), v(7)),
                radius: v(8),
                value: v(9),
                index: r[10] as u32,
                sub: r[11] as u32,
            }
        })
        .collect()
}

fn prims(w: &World, mask: u32) -> Vec<Prim> {
    prims_at(w, mask, Vec3::ZERO)
}

fn near(a: Vec3, b: Vec3, tol: Real) -> bool {
    (a - b).length() <= tol
}

fn beam_spec(rest: Real) -> BeamSpec {
    BeamSpec { rest, compliance: 1.0e-7, damping: 0.0, yield_strain: 1.0, break_strain: 2.0 }
}

fn node(w: &mut World, p: Vec3, mass: Real, r: Real) -> u32 {
    w.add_node(p, if mass > 0.0 { 1.0 / mass } else { 0.0 }, r).index
}

#[test]
fn colliders_are_node_spheres_capsules_wheels_and_coarse_shapes() {
    let mut w = World::new();
    let n0 = node(&mut w, Vec3::new(0.0, 2.0, 0.0), 10.0, 0.1);
    let n1 = node(&mut w, Vec3::new(1.0, 2.0, 0.0), 10.0, 0.2);
    let h0 = node(&mut w, Vec3::new(0.0, 3.0, -0.2), 5.0, 0.05);
    let h1 = node(&mut w, Vec3::new(0.0, 3.0, 0.2), 5.0, 0.05);
    let beam = w.add_beam(n0, n1, beam_spec(1.0)).index;
    apply(&mut w, &collide_flags(false, n0, 1));
    apply(&mut w, &collide_flags(true, beam, 1));
    let shape = w.add_coarse_shape(n0, n1, 0.3, 0).expect("the coarse shape");
    let _ = (h0, h1);
    let ps = prims(&w, CAT_COLLIDERS);
    assert!(ps.iter().all(|p| p.cat == 0), "category 0 only");

    let spheres: Vec<_> = ps.iter().filter(|p| p.kind == KIND_SPHERE).collect();
    assert_eq!(spheres.len(), 4, "one sphere per live node");
    for s in &spheres {
        let i = s.index as usize;
        assert!(near(s.a, w.pos[i], 1e-6) && (s.radius - w.radius[i]).abs() < 1e-7 && s.sub == 0);
        assert_eq!(s.value, if s.index == n0 { 1.0 } else { 0.0 }, "value 1 only for the flagged node");
    }
    let caps: Vec<_> = ps.iter().filter(|p| p.kind == KIND_LINE && p.sub == 1).collect();
    assert_eq!(caps.len(), 1);
    assert_eq!(caps[0].index, beam);
    assert!(near(caps[0].a, w.pos[n0 as usize], 1e-6) && near(caps[0].b, w.pos[n1 as usize], 1e-6));
    assert!((caps[0].radius - beam_core::collide::capsule_radius(&w, beam)).abs() < 1e-6);

    assert!(!ps.iter().any(|p| p.kind == KIND_CIRCLE), "no wheels here");

    let coarse: Vec<_> = ps.iter().filter(|p| p.sub == 3).collect();
    assert_eq!(coarse.len(), 1);
    assert_eq!(coarse[0].index, shape);
    assert!((coarse[0].radius - 0.3).abs() < 1e-6);

    // The origin moves points, not the wheel's axis.
    let o = Vec3::new(1000.5, -20.0, 7.25);
    let moved = prims_at(&w, CAT_COLLIDERS, o);
    for (p, q) in ps.iter().zip(&moved) {
        assert!(near(q.a, p.a - o, 1e-4), "a point is relative to the origin");
        let b = if p.kind == KIND_CIRCLE { p.b } else if p.kind == KIND_SPHERE { Vec3::ZERO } else { p.b - o };
        assert!(near(q.b, b, 1e-4));
    }
}

#[test]
fn wheels_are_circles_at_their_hubs() {
    let w = carts_world(1);
    let wheels: Vec<_> = prims(&w, CAT_COLLIDERS).into_iter().filter(|p| p.kind == KIND_CIRCLE).collect();
    assert_eq!(wheels.len(), w.wheel_count() as usize);
    assert!(!wheels.is_empty(), "the rover has wheels");
    for c in &wheels {
        let k = c.index as usize;
        let [a, b] = w.wheel_nodes[k];
        let (pa, pb) = (w.pos[a as usize], w.pos[b as usize]);
        assert_eq!(c.sub, 2);
        assert!(near(c.a, (pa + pb) * 0.5, 1e-5), "centred between the hubs");
        assert!(near(c.b, (pb - pa) * (1.0 / (pb - pa).length()), 1e-6), "the axis is the unit axle");
        assert!((c.radius - w.wheel_spec[k].radius).abs() < 1e-6);
    }
}

#[test]
fn contacts_are_arrows_up_from_the_ground_and_none_in_the_air() {
    let mut w = World::new();
    apply(&mut w, &rock());
    // Two nodes resting 1 cm into the rock, a beam between them, and one up in the air.
    let a = node(&mut w, Vec3::new(0.0, 0.09, 0.0), 1.0, 0.1);
    let b = node(&mut w, Vec3::new(1.0, 0.09, 0.0), 1.0, 0.1);
    let high = node(&mut w, Vec3::new(3.0, 2.0, 0.0), 1.0, 0.1);
    let beam = w.add_beam(a, b, beam_spec(1.0)).index;
    let ps = prims(&w, CAT_CONTACTS);
    assert!(ps.iter().all(|p| p.cat == 1 && p.kind == KIND_ARROW));
    let nodes: Vec<_> = ps.iter().filter(|p| p.sub == 0).collect();
    assert_eq!(nodes.iter().map(|p| p.index).collect::<Vec<_>>(), vec![a, b], "the high node has none");
    assert!(!ps.iter().any(|p| p.index == high && p.sub == 0));
    for p in &nodes {
        let x = w.pos[p.index as usize].x;
        assert!(near(p.a, Vec3::new(x, 0.0, 0.0), 1e-6), "the arrow starts on the ground");
        assert!(near(p.b, Vec3::new(x, CONTACT_ARROW_M, 0.0), 1e-6), "along the normal");
        assert!((p.value - 0.01).abs() < 1e-6, "the depth is 1 cm");
    }
    let mids: Vec<_> = ps.iter().filter(|p| p.sub == 1).collect();
    assert_eq!(mids.len(), 1);
    assert_eq!(mids[0].index, beam);
    assert!(near(mids[0].a, Vec3::new(0.5, 0.0, 0.0), 1e-6));
}

#[test]
fn joints_show_axis_arms_and_limits() {
    let mut w = World::new();
    let p = |x, y, z| Vec3::new(x, y, z);
    let a = [node(&mut w, p(0.0, 1.0, 0.0), 1.0, 0.05), node(&mut w, p(0.0, 1.0, 1.0), 1.0, 0.05), node(&mut w, p(1.0, 1.0, 0.0), 1.0, 0.05)];
    let b = [node(&mut w, p(0.0, 1.0, 0.0), 1.0, 0.05), node(&mut w, p(0.0, 1.0, 1.0), 1.0, 0.05), node(&mut w, p(2.0, 1.0, 0.0), 1.0, 0.05)];
    let hinge = w.add_joint([a[0], a[1], a[2], b[0], b[1], b[2]], -0.5, 0.75).expect("the hinge");
    let s = [node(&mut w, p(5.0, 1.0, 0.0), 1.0, 0.05), node(&mut w, p(6.0, 1.0, 0.0), 1.0, 0.05), node(&mut w, p(5.0, 2.0, 0.0), 1.0, 0.05)];
    let t = [node(&mut w, p(5.5, 1.0, 0.0), 1.0, 0.05), node(&mut w, p(6.5, 1.0, 0.0), 1.0, 0.05), node(&mut w, p(5.5, 2.0, 0.0), 1.0, 0.05)];
    let slider = w.add_slider([s[0], s[1], s[2], t[0], t[1], t[2]], -0.2, 0.3).expect("the slider");
    let ps = prims(&w, CAT_JOINTS);
    assert!(ps.iter().all(|q| q.cat == 2));
    let of = |j: u32, sub: u32| ps.iter().filter(|q| q.index == j && q.sub == sub).copied().collect::<Vec<_>>();

    let axis = of(hinge, 0);
    assert_eq!(axis.len(), 1, "the hinge's axis, sub 0 for a hinge");
    assert!(axis[0].kind == KIND_LINE && near(axis[0].a, p(0.0, 1.0, 0.0), 1e-6) && near(axis[0].b, p(0.0, 1.0, 1.0), 1e-6));
    let arm_a = of(hinge, 10);
    let arm_b = of(hinge, 11);
    assert!(arm_a.len() == 1 && near(arm_a[0].b, p(1.0, 1.0, 0.0), 1e-6));
    assert!(arm_b.len() == 1 && near(arm_b[0].b, p(2.0, 1.0, 0.0), 1e-6));
    // Both arms along +x, so zero is 0: the limits are A's arm turned by them about +z.
    for (sub, lim) in [(12, -0.5 as Real), (13, 0.75)] {
        let l = of(hinge, sub);
        assert_eq!(l.len(), 1);
        assert!((l[0].value - lim).abs() < 1e-6);
        assert!(near(l[0].b, p(lim.cos(), 1.0 + lim.sin(), 0.0), 1e-5), "limit {lim} at {:?}", l[0].b);
    }

    assert_eq!(of(slider, 1).len(), 1, "the slider's axis, sub 1 for a slider");
    let travel = of(slider, 14);
    assert_eq!(travel.len(), 1);
    assert!(((travel[0].b - travel[0].a).length() - 0.5).abs() < 1e-5, "max − min long");
    assert!(near((travel[0].b - travel[0].a) * 2.0, p(1.0, 0.0, 0.0), 1e-5), "along the axis");
    assert!(of(slider, 12).is_empty(), "no hinge limits on a slider");
}

#[test]
fn islands_and_sleep_give_one_sphere_per_island() {
    let mut w = World::new();
    let a = node(&mut w, Vec3::new(0.0, 5.0, 0.0), 1.0, 0.1);
    let b = node(&mut w, Vec3::new(2.0, 5.0, 0.0), 1.0, 0.1);
    w.add_beam(a, b, beam_spec(2.0));
    let c = node(&mut w, Vec3::new(10.0, 5.0, 0.0), 1.0, 0.25);
    node(&mut w, Vec3::new(20.0, 5.0, 0.0), 0.0, 0.1); // pinned: no island
    let ps = prims(&w, CAT_ISLANDS);
    assert_eq!(ps.len(), 2, "the pair and the lone node; the pinned node is none");
    assert!(ps.iter().all(|p| p.cat == 4 && p.kind == KIND_SPHERE));
    assert_eq!((ps[0].value, ps[1].value), (0.0, 1.0), "ordinals in root order");
    assert!(near(ps[0].a, Vec3::new(1.0, 5.0, 0.0), 1e-6) && (ps[0].radius - 1.1).abs() < 1e-6);
    assert!(ps[1].index == c && near(ps[1].a, w.pos[c as usize], 1e-6) && (ps[1].radius - 0.25).abs() < 1e-6);

    let tiers = |w: &World| prims(w, CAT_SLEEP).iter().map(|p| p.value).collect::<Vec<_>>();
    assert_eq!(tiers(&w), vec![0.0, 0.0], "awake");
    w.node_flags[c as usize] |= beam_core::park::NODE_PARKED;
    assert_eq!(tiers(&w), vec![0.0, 2.0], "the lone node parked");
    assert!(prims(&w, CAT_SLEEP).iter().all(|p| p.cat == 3));
}

#[test]
fn forces_show_last_steps_push_and_each_islands_weight() {
    let mut w = World::new();
    let a = node(&mut w, Vec3::new(0.0, 50.0, 0.0), 100.0, 0.1);
    let ps0 = prims(&w, CAT_FORCES);
    assert_eq!(ps0.len(), 1, "before a kept step only the weight");
    w.debug_keep_forces = true;
    w.add_force(a, Vec3::new(2000.0, 0.0, 0.0));
    w.add_env_force(a, Vec3::new(0.0, 0.0, -500.0));
    step(&mut w);
    assert_eq!(w.force[a as usize], Vec3::ZERO, "the step still clears its forces");
    let ps = prims(&w, CAT_FORCES);
    assert!(ps.iter().all(|p| p.cat == 5 && p.kind == KIND_ARROW));
    let sub = |s: u32| ps.iter().filter(|p| p.sub == s).copied().collect::<Vec<_>>();
    let applied = sub(0);
    assert_eq!(applied.len(), 1);
    assert!((applied[0].value - 2.0).abs() < 1e-6, "2 kN applied (the force less the environment's)");
    assert!(near(applied[0].b - applied[0].a, Vec3::new(2.0 * FORCE_M_PER_KN, 0.0, 0.0), 1e-6));
    let env = sub(1);
    assert!(env.len() == 1 && (env[0].value - 0.5).abs() < 1e-6);
    let weight = sub(2);
    assert_eq!(weight.len(), 1);
    let g = gravity_at(&w.planet, w.pos[a as usize]);
    assert!((weight[0].value - 100.0 * g.length() / 1000.0).abs() < 1e-5, "m |g| in kN");
    assert!(near(weight[0].a, w.pos[a as usize], 1e-5));
}

#[test]
fn forces_arrows_are_capped() {
    let mut w = World::new();
    let a = node(&mut w, Vec3::new(0.0, 50.0, 0.0), 100.0, 0.1);
    w.debug_keep_forces = true;
    w.add_force(a, Vec3::new(0.0, 1.0e7, 0.0));
    step(&mut w);
    let big = prims(&w, CAT_FORCES).into_iter().find(|p| p.sub == 0).expect("the push");
    assert!(((big.b - big.a).length() - FORCE_ARROW_CAP_M).abs() < 1e-4);
    assert!((big.value - 1.0e4).abs() < 1e-2, "the value still says 10 MN");
}

#[test]
fn gravity_and_up_per_island() {
    let mut w = World::new();
    let a = node(&mut w, Vec3::new(3.0, 4.0, 5.0), 2.0, 0.1);
    let ps = prims(&w, CAT_GRAVITY);
    assert_eq!(ps.len(), 2);
    assert!(ps.iter().all(|p| p.cat == 6 && p.kind == KIND_ARROW && p.index == a));
    let g = gravity_at(&w.planet, w.pos[a as usize]);
    assert!(near(ps[0].b - ps[0].a, g * GRAVITY_M_PER_MS2, 1e-6) && (ps[0].value - g.length()).abs() < 1e-5);
    assert!(near(ps[1].b - ps[1].a, Vec3::new(0.0, UP_ARROW_M, 0.0), 1e-6) && ps[1].sub == 1);
}

#[test]
fn ground_patch_is_a_closed_outline_at_its_heights() {
    let mut w = World::new();
    apply(&mut w, &rock());
    assert!(prims(&w, CAT_GROUND_PATCH).is_empty(), "no grid, no outline");
    apply(&mut w, &[cmd(CMD_SET_DEFORM_GRID, 0, 0, &[-16.0, -16.0])]);
    let ps = prims(&w, CAT_GROUND_PATCH);
    assert!(!ps.is_empty() && ps.iter().all(|p| p.cat == 7 && p.kind == KIND_LINE && p.sub == 0));
    assert!(near(ps[0].a, Vec3::new(-16.0, 0.0, -16.0), 1e-6), "starts at the grid's corner");
    for k in 0..ps.len() {
        assert!(near(ps[k].b, ps[(k + 1) % ps.len()].a, 1e-6), "closed: each line ends where the next starts");
    }
    let span = 127.0 * 0.25;
    let far = ps.iter().map(|p| p.a.x.max(p.a.z)).fold(Real::MIN, Real::max);
    assert!((far - (-16.0 + span)).abs() < 1e-6, "reaches the far corner");
}

#[test]
fn mask_bits_select_only_their_categories() {
    let (w, _) = rover_world(1);
    let all = prims(&w, CAT_CORE);
    for k in 0..8u32 {
        let one = prims(&w, 1 << k);
        assert!(one.iter().all(|p| p.cat == k));
        assert_eq!(one.len(), all.iter().filter(|p| p.cat == k).count(), "category {k} alone writes what it writes in all");
    }
    assert!(prims(&w, CAT_EFFECTS).is_empty(), "effects are the host's");
    assert!(prims(&w, 0).is_empty());
}

// ---- The hash is the same with every mask ------------------------------------------------------

const THREADS: [u32; 3] = [1, 2, 8];
const STEPS: u64 = 400;

/// The rover on rock with its nodes and beams flagged for craft contact.
fn rover_world(threads: u32) -> (World, Vec<Command>) {
    let mut w = World::new();
    w.threads = threads;
    let mut cmds = rock();
    let mut n = Counts::default();
    let nodes = place(&mut cmds, ROVER, &mut n, UPRIGHT, Vec3::new(0.0, 0.3, 0.0));
    cmds.extend(collide_flags(false, 0, nodes.len() as u32));
    apply(&mut w, &cmds);
    let beams = w.beam_count();
    apply(&mut w, &collide_flags(true, 0, beams));
    (w, cmds)
}

/// The raft afloat on a 100 m planet, parking on (as `tests/planet_threads.rs`).
fn raft_world(threads: u32) -> World {
    let r: Real = 100.0;
    let (s, c) = (0.5 as Real).sin_cos();
    let d = Vec3::new(-s, c, 0.0);
    let centre = d * -r;
    let mut cmds = vec![
        cmd(CMD_SET_PLANET, 0, 0, &[centre.x, centre.y, centre.z, r, 9.81, r]),
        cmd(CMD_SET_WATER, 0, 0, &[0.0, 1025.0, 0.0, 0.0, 0.0, 0.0]),
    ];
    let mut n = Counts::default();
    place_by(&mut cmds, RAFT, &mut n, [[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]], Vec3::ZERO);
    cmds.push(cmd(CMD_SET_SLEEPING, 2, 0, &[]));
    let mut w = World::new();
    w.threads = threads;
    apply(&mut w, &cmds);
    w
}

/// Steps `w`, writing the debug view with `mask(k)` after each step as `rc_write_debug` does.
fn run(mut w: World, mask: Option<&dyn Fn(u64) -> u32>) -> u64 {
    let mut buf = Vec::new();
    for k in 0..STEPS {
        if let Some(m) = mask {
            let m = m(k);
            w.debug_keep_forces = m & CAT_FORCES != 0;
            write_debug(&w, m, Vec3::new(0.5, -1.0, 2.0), &mut buf);
        }
        step(&mut w);
    }
    state_hash(&w)
}

fn masks() -> Vec<u32> {
    let mut m: Vec<u32> = (0..9).map(|k| 1 << k).collect();
    m.push(CAT_CORE);
    m.push(u32::MAX);
    m
}

#[test]
fn every_mask_keeps_the_hash_on_1_2_and_8_threads() {
    for scene in ["rover", "raft", "carts"] {
        let world = |t: u32| match scene {
            "rover" => rover_world(t).0,
            "raft" => raft_world(t),
            _ => carts_world(t),
        };
        let base = run(world(1), None);
        for t in THREADS {
            assert_eq!(run(world(t), None), base, "{scene}: no call differs on {t} threads");
            let all = |_k: u64| CAT_CORE;
            assert_eq!(run(world(t), Some(&all)), base, "{scene}: every category differs on {t} threads");
            let cycle = |k: u64| 1u32 << (k % 9);
            assert_eq!(run(world(t), Some(&cycle)), base, "{scene}: one category a step differs on {t} threads");
        }
        for m in masks() {
            let each = move |_k: u64| m;
            assert_eq!(run(world(1), Some(&each)), base, "{scene}: mask {m:#x} changes the hash");
        }
        println!("{scene}: hash {base:016x} with every mask on 1, 2 and 8 threads");
    }
}

#[test]
fn mask_zero_costs_nothing_next_to_a_step() {
    let (mut w, _) = rover_world(1);
    let mut buf = Vec::new();
    let t0 = std::time::Instant::now();
    for _ in 0..50 {
        step(&mut w);
    }
    let per_step = t0.elapsed().as_secs_f64() / 50.0;
    let calls = 100_000;
    let t1 = std::time::Instant::now();
    let mut n = 0u32;
    for _ in 0..calls {
        n += write_debug(std::hint::black_box(&w), std::hint::black_box(0), Vec3::ZERO, &mut buf);
    }
    let per_call = t1.elapsed().as_secs_f64() / calls as f64;
    assert_eq!(n, 0);
    println!("mask 0: {:.1} ns a call, a step {:.1} µs", per_call * 1e9, per_step * 1e6);
    assert!(per_call < per_step * 1e-3, "mask 0 costs under 0.1% of a step");
}
