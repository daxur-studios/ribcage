//! Phase 7.5: hull triangles and buoyancy.
//!
//! Hand values for the clip (one, two and three corners under), a closed cube fully under still
//! water at several orientations, a free sealed tank settling to its draft, the stiffness bound,
//! a sleeping tank on a pad with the water jumping up round it, a repeatable hash, and the
//! measured cost of the water's three Newton steps. Measured numbers print with `--nocapture`.

use beam_core::command::*;
use beam_core::event::{EVENT_SLEEP, EVENT_WAKE};
use beam_core::hull::{apply_buoyancy, apply_buoyancy_with, clip, node_stiffness, pieces, NO_COMPARTMENT};
use beam_core::maths::TAU;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{physics_hash, state_hash, step};
use beam_core::sleep::WAKE_FORCE;
use beam_core::terrain::Terrain;
use beam_core::water::{Water, ITERATIONS};
use beam_core::world::{BeamSpec, World};
use beam_core::STEP_SECONDS;

const RHO: Real = 1025.0;
const G: Real = 9.81;

fn rec(kind: u32, f: [Real; 6]) -> Command {
    Command { kind, a: 0, b: 0, reserved: 0, f }
}

fn sea(level: Real) -> World {
    let mut w = World::new();
    let mut r = Vec::new();
    apply_commands(&mut w, &[rec(CMD_SET_WATER, [level, RHO, 0.0, 0.0, 0.0, 0.0])], &mut r);
    assert_eq!(r, vec![1]);
    w
}

fn clear_forces(w: &mut World) {
    for i in 0..w.force.len() {
        w.force[i] = Vec3::ZERO;
        w.env_force[i] = Vec3::ZERO;
    }
}

/// Sum of the forces on every node, and their torque about `about`.
fn net(w: &World, about: Vec3) -> (Vec3, Vec3) {
    let (mut f, mut t) = (Vec3::ZERO, Vec3::ZERO);
    for i in 0..w.force.len() {
        f = f + w.force[i];
        t = t + (w.pos[i] - about).cross(w.force[i]);
    }
    (f, t)
}

fn rotate(v: Vec3, axis: Vec3, angle: Real) -> Vec3 {
    let k = axis / axis.length();
    let (s, c) = (angle.sin(), angle.cos());
    v * c + k.cross(v) * s + k * (k.dot(v) * (1.0 - c))
}

// ---- The clip, against hand values -------------------------------------------------------

const P: [Vec3; 3] = [Vec3 { x: 0.0, y: 0.0, z: 0.0 }, Vec3 { x: 1.0, y: 0.0, z: 0.0 }, Vec3 { x: 0.0, y: 1.0, z: 0.0 }];

/// Total force (z) and area of a unit right triangle (area 0.5, vector area +z) with corner depths `d`
/// in water of density 1000 under gravity 10.
fn piece_sum(d: [Real; 3]) -> (Real, Real, usize) {
    let (out, n) = pieces(P, d, 1000.0, 10.0);
    let mut f = 0.0;
    let mut a = 0.0;
    for p in &out[..n] {
        f += p.force.z;
        a += p.area;
        let w: Real = p.weight.iter().sum();
        assert!((w - 1.0).abs() < 1e-12, "weights sum to one, got {w}");
        assert!(p.force.x == 0.0 && p.force.y == 0.0, "a flat triangle's force is along its normal");
    }
    (f, a, n)
}

#[test]
fn one_corner_under_gives_a_quarter_triangle_at_a_third_of_the_depth() {
    // d = (1, -1, -1): the edges cross at their midpoints, a triangle of a quarter the area whose
    // depths are 0, 0, 1 (mean 1/3). Force = rho g (1/3) (0.125).
    let c = clip([1.0, -1.0, -1.0]);
    assert_eq!(c.count, 3);
    let (f, a, n) = piece_sum([1.0, -1.0, -1.0]);
    assert_eq!(n, 1);
    assert!((a - 0.125).abs() < 1e-12, "area {a}");
    let want = -1000.0 * 10.0 * (1.0 / 3.0) * 0.125;
    assert!((f - want).abs() < 1e-9, "force {f} against {want}");
}

#[test]
fn two_corners_under_give_a_quadrilateral_and_the_exact_integral() {
    // d = (1, 1, -1) is d = 1 - 2y over the triangle; the part with y < 1/2 integrates to 5/24.
    let c = clip([1.0, 1.0, -1.0]);
    assert_eq!(c.count, 4);
    let (f, a, n) = piece_sum([1.0, 1.0, -1.0]);
    assert_eq!(n, 2);
    assert!((a - 0.375).abs() < 1e-12, "area {a}");
    let want = -1000.0 * 10.0 * (5.0 / 24.0);
    assert!((f - want).abs() < 1e-9, "force {f} against {want}");
}

#[test]
fn three_corners_under_give_the_mean_depth_times_the_whole_area() {
    let c = clip([1.0, 2.0, 3.0]);
    assert_eq!(c.count, 3);
    let (f, a, n) = piece_sum([1.0, 2.0, 3.0]);
    assert_eq!(n, 1);
    assert!((a - 0.5).abs() < 1e-12);
    assert!((f + 10000.0).abs() < 1e-9, "force {f}");
    // None under, and one exactly on the surface, give nothing.
    assert_eq!(piece_sum([-1.0, -2.0, 0.0]).2, 0);
    assert_eq!(piece_sum([0.0, 0.0, 0.0]).2, 0);
}

#[test]
fn a_slanted_triangle_integrates_exactly_whatever_the_cut() {
    // Depth is linear over a triangle, so the force of any cut is the exact integral. Check one
    // against a fine sum over the triangle's own points.
    let d = [0.7, -0.4, 0.2];
    let (f, _, _) = piece_sum(d);
    let n = 400;
    let mut sum = 0.0;
    for i in 0..n {
        for j in 0..n - i {
            // Midpoint of each small right triangle (two kinds), each of area 0.5 / n^2 x 0.5... use cells.
            for (u, v) in [((i as Real + 1.0 / 3.0) / n as Real, (j as Real + 1.0 / 3.0) / n as Real), ((i as Real + 2.0 / 3.0) / n as Real, (j as Real + 2.0 / 3.0) / n as Real)] {
                if u + v >= 1.0 {
                    continue;
                }
                let depth = d[0] * (1.0 - u - v) + d[1] * u + d[2] * v;
                if depth > 0.0 {
                    sum += depth * 0.5 / (n * n) as Real;
                }
            }
        }
    }
    let want = -1000.0 * 10.0 * sum;
    assert!((f - want).abs() / f.abs() < 2e-3, "force {f} against grid sum {want}");
}

// ---- A closed cube fully under still water ------------------------------------------------

/// A cube of half-side `h` with 12 triangles, the faces on opposite sides point reflections of one
/// another (a centrally symmetric triangulation). Node `k` has bit 0 for +x, bit 1 for +y, bit 2 for +z.
fn add_cube(w: &mut World, c: Vec3, h: Real, axis: Vec3, angle: Real) -> (Vec<u32>, u32) {
    let sign = |k: u32, bit: u32| if k & (1 << bit) != 0 { h } else { -h };
    let nodes: Vec<u32> = (0..8u32)
        .map(|k| {
            let local = Vec3::new(sign(k, 0), sign(k, 1), sign(k, 2));
            w.add_node(c + rotate(local, axis, angle), 0.01, 0.05).index
        })
        .collect();
    let comp = w.add_compartment(8.0 * h * h * h).unwrap();
    for ax in 0..3u32 {
        let (a1, a2) = ((ax + 1) % 3, (ax + 2) % 3);
        let q: Vec<u32> = [(0u32, 0u32), (1, 0), (1, 1), (0, 1)].iter().map(|&(i, j)| (1 << ax) | (i << a1) | (j << a2)).collect();
        for (x, y, z) in [(q[0], q[1], q[2]), (q[0], q[2], q[3])] {
            let local = |k: u32| Vec3::new(sign(k, 0), sign(k, 1), sign(k, 2));
            let n = (local(y) - local(x)).cross(local(z) - local(x));
            let mut out = Vec3::ZERO;
            match ax {
                0 => out.x = 1.0,
                1 => out.y = 1.0,
                _ => out.z = 1.0,
            }
            let (y, z) = if n.dot(out) > 0.0 { (y, z) } else { (z, y) };
            w.add_hull_tri(nodes[x as usize], nodes[y as usize], nodes[z as usize], comp).unwrap();
            // The point reflection: every node index mirrored (7 - k), the winding swapped.
            w.add_hull_tri(nodes[7 - x as usize], nodes[7 - z as usize], nodes[7 - y as usize], comp).unwrap();
        }
    }
    (nodes, comp)
}

#[test]
fn a_closed_cube_under_still_water_feels_rho_g_v_up_and_no_twist() {
    let h = 0.5;
    let volume = 8.0 * h * h * h;
    let weight = RHO * G * volume;
    let turns: [(Vec3, Real); 6] = [
        (Vec3::new(0.0, 1.0, 0.0), 0.0),
        (Vec3::new(1.0, 0.0, 0.0), 0.3),
        (Vec3::new(1.0, 1.0, 0.0), 0.7),
        (Vec3::new(1.0, 2.0, 3.0), 1.9),
        (Vec3::new(0.0, 0.0, 1.0), 2.5),
        (Vec3::new(-2.0, 1.0, 0.5), 5.1),
    ];
    let mut worst_up: Real = 0.0;
    let mut worst_side: Real = 0.0;
    let mut worst_torque: Real = 0.0;
    for (axis, angle) in turns {
        let mut w = sea(0.0);
        let c = Vec3::new(0.3, -3.0, -0.7);
        let (nodes, comp) = add_cube(&mut w, c, h, axis, angle);
        assert!((w.compartment_volume(comp) - volume).abs() < 1e-12, "the triangles enclose the stated volume");
        assert_eq!(nodes.len(), 8);
        apply_buoyancy(&mut w);
        let (f, t) = net(&w, c);
        worst_up = worst_up.max((f.y / weight - 1.0).abs());
        worst_side = worst_side.max(f.x.abs().max(f.z.abs()) / weight);
        worst_torque = worst_torque.max(t.length() / (weight * h));
    }
    println!("cube under still water: up error {worst_up:.3e}, sideways {worst_side:.3e} of weight, torque {worst_torque:.3e} of weight x half-side");
    assert!(worst_up < 0.005, "net lift within 0.5% of rho g V");
    assert!(worst_side < 1e-9, "no net sideways force");
    assert!(worst_torque < 1e-9, "no net torque");
}

#[test]
fn a_cube_half_under_gets_the_lift_of_the_part_below_the_water() {
    // Half the cube under (water at the centre): lift = rho g V / 2, centred under the middle
    // of the submerged half so the torque about the centre is zero when level.
    let h = 0.5;
    let mut w = sea(0.0);
    let c = Vec3::new(0.0, 0.0, 0.0);
    add_cube(&mut w, c, h, Vec3::new(0.0, 1.0, 0.0), 0.0);
    apply_buoyancy(&mut w);
    let (f, _) = net(&w, c);
    let want = RHO * G * 4.0 * h * h * h;
    assert!((f.y / want - 1.0).abs() < 1e-9, "half-under lift {} against {want}", f.y);
}

// ---- Open shells and dead nodes give nothing ---------------------------------------------

#[test]
fn an_open_shell_and_a_triangle_on_a_dead_node_give_no_buoyancy() {
    let mut w = sea(0.0);
    let n: Vec<u32> = [[0.0, -1.0, 0.0], [1.0, -1.0, 0.0], [0.0, -1.0, 1.0]].iter().map(|p| w.add_node(Vec3::new(p[0], p[1], p[2]), 0.01, 0.05).index).collect();
    w.add_hull_tri(n[0], n[1], n[2], NO_COMPARTMENT).unwrap();
    apply_buoyancy(&mut w);
    assert!(w.force.iter().all(|f| f.length() == 0.0), "an open shell fills with water");
    let c = w.add_compartment(1.0).unwrap();
    w.add_hull_tri(n[0], n[1], n[2], c).unwrap();
    apply_buoyancy(&mut w);
    assert!(w.force.iter().any(|f| f.length() > 0.0));
    clear_forces(&mut w);
    w.delete_node(n[1]);
    apply_buoyancy(&mut w);
    assert!(w.force.iter().all(|f| f.length() == 0.0), "a triangle whose node is gone is inert");
}

// ---- A free sealed tank ------------------------------------------------------------------

struct Tank {
    bottom: Vec<u32>,
    top: Vec<u32>,
    all: Vec<u32>,
    comp: u32,
}

/// A regular `n`-gon prism of circumradius `r` and height `h`, two rings, bottom ring at height
/// `y0`, a closed hull (wall quads, fan caps) and a lattice of beams between every pair of nodes.
fn add_tank(w: &mut World, n: usize, r: Real, h: Real, y0: Real, at: (Real, Real), total_mass: Real, radius: Real) -> Tank {
    let m = total_mass / (2 * n) as Real;
    let pos = |ring: usize, j: usize| {
        let a = TAU * j as Real / n as Real;
        Vec3::new(at.0 + r * a.cos(), y0 + h * ring as Real, at.1 + r * a.sin())
    };
    let mut bottom = Vec::new();
    let mut top = Vec::new();
    for j in 0..n {
        let p = pos(0, j);
        bottom.push(w.add_node(p, 1.0 / m, radius).index);
    }
    for j in 0..n {
        let p = pos(1, j);
        top.push(w.add_node(p, 1.0 / m, radius).index);
    }
    let area = 0.5 * n as Real * r * r * (TAU / n as Real).sin();
    let comp = w.add_compartment(area * h).unwrap();
    for j in 0..n {
        let j2 = (j + 1) % n;
        let (p0, p1, u0, u1) = (bottom[j], bottom[j2], top[j], top[j2]);
        w.add_hull_tri(p0, u0, u1, comp).unwrap();
        w.add_hull_tri(p0, u1, p1, comp).unwrap();
    }
    for j in 1..n - 1 {
        w.add_hull_tri(bottom[0], bottom[j], bottom[j + 1], comp).unwrap();
        w.add_hull_tri(top[0], top[j + 1], top[j], comp).unwrap();
    }
    let all: Vec<u32> = bottom.iter().chain(top.iter()).copied().collect();
    for i in 0..all.len() {
        for j in i + 1..all.len() {
            let rest = (w.pos[all[j] as usize] - w.pos[all[i] as usize]).length();
            w.add_beam(all[i], all[j], BeamSpec { rest, compliance: rest / 2e8, damping: 5000.0, yield_strain: 1.0, break_strain: 2.0 });
        }
    }
    Tank { bottom, top, all, comp }
}

fn mean(w: &World, nodes: &[u32]) -> Vec3 {
    let mut p = Vec3::ZERO;
    for &i in nodes {
        p = p + w.pos[i as usize];
    }
    p / nodes.len() as Real
}

#[test]
fn a_tank_has_a_closed_hull_of_the_stated_volume() {
    let mut w = sea(0.0);
    let t = add_tank(&mut w, 12, 2.0, 2.0, 0.0, (0.0, 0.0), 6000.0, 0.1);
    let want = 0.5 * 12.0 * 4.0 * (TAU / 12.0).sin() * 2.0;
    assert!((w.compartment_volume(t.comp) - want).abs() < 1e-9);
}

#[test]
fn spinning_pressure_tanks_keep_momentum_across_threads_and_worker_copies() {
    use beam_core::{planet::Planet, sim, solver::SubstepRule, task::Substeps, wire};
    let run = |threads: u32, copied: bool| {
        let mut w = World::new();
        w.threads = threads;
        w.set_planet(Planet::new(Vec3::new(0.0, -10000.0, 0.0), 1000.0, 0.0, 0.0));
        for k in 0..4 {
            let tank = add_tank(&mut w, 8, 0.5, 1.0, 0.0, (k as Real * 3.0, 0.0), 500.0, 0.03);
            let c = mean(&w, &tank.all);
            for i in tank.all {
                w.vel[i as usize] = Vec3::new(0.0, 1.0, 0.0).cross(w.pos[i as usize] - c);
            }
        }
        let (p, l) = w.vessel_momentum(0);
        assert!(l.y > 1.0);
        for _ in 0..20 {
            for k in 0..4 {
                if k < 2 {
                    assert!(w.pressure_load(k, 100000.0, 200000.0));
                } else {
                    assert!(!w.pressure_load_liquid(k, 100000.0, 200000.0, 1.0));
                    assert!(w.pressure_load_liquid(k, 100000.0, 200000.0, 0.4));
                }
                assert!(!w.pressure_load(k, 100000.0, 200000.0));
            }
            if copied {
                let mut b = sim::begin_step(&mut w, Substeps::Rule(SubstepRule::DEFAULT));
                let mut outs = Vec::new();
                for island in &mut b.islands {
                    assert_eq!(island.pressure.len(), 1);
                    let (mut task, mut reply) = (wire::Out::default(), wire::Out::default());
                    wire::pack_task(island, w.max_speed, b.substeps, &mut task);
                    wire::run_task(&task.bytes, &mut reply).unwrap();
                    outs.push(wire::unpack_reply(&reply.bytes, island).unwrap());
                }
                sim::finish_step(&mut w, b, outs);
            } else {
                step(&mut w);
            }
            let (now, spin) = w.vessel_momentum(0);
            assert!((now - p).length() < 1e-5 && (spin - l).length() < 1e-5);
        }
        state_hash(&w)
    };
    let expected = run(1, false);
    assert_eq!(expected, run(2, false));
    assert_eq!(expected, run(8, false));
    assert_eq!(expected, run(1, true));
}

#[test]
fn a_free_sealed_tank_floats_at_its_draft_and_upright() {
    let (n, r, h) = (12usize, 2.0, 2.0);
    let a_wp = 0.5 * n as Real * r * r * (TAU / n as Real).sin();
    let mass = RHO * a_wp * 0.5;
    let want = mass / (RHO * a_wp);
    let mut w = sea(0.0);
    // Dropped from 0.1 m above its draft and 3 degrees off upright, with a little drag on every node
    // so it settles (the buoyancy itself has no damping).
    let t = add_tank(&mut w, n, r, h, -want + 0.1, (0.0, 0.0), mass, 0.1);
    let c = mean(&w, &t.all);
    for &i in &t.all {
        let p = w.pos[i as usize] - c;
        w.pos[i as usize] = c + rotate(p, Vec3::new(1.0, 0.0, 0.0), 3.0_f64.to_radians());
    }
    let per_node = mass / (2 * n) as Real;
    let drag = 0.5 * 2.0 * (RHO * G * a_wp * mass).sqrt() / (2 * n) as Real;
    let mut tilt = 0.0;
    let mut draft = 0.0;
    for s in 0..3000 {
        for &i in &t.all {
            let v = w.vel[i as usize];
            w.add_force(i, v * (-drag));
        }
        step(&mut w);
        if s % 500 == 499 || s == 2999 {
            let axis = mean(&w, &t.top) - mean(&w, &t.bottom);
            tilt = (axis.y / axis.length()).acos().to_degrees();
            draft = 0.0 - mean(&w, &t.bottom).y;
            println!("tank at step {}: draft {draft:.5} m (want {want:.5}), tilt {tilt:.4} deg, per-node mass {per_node:.1} kg", s + 1);
        }
    }
    assert!((draft / want - 1.0).abs() < 0.01, "draft {draft} against {want}");
    assert!(tilt < 0.5, "upright within half a degree, got {tilt}");
}

#[test]
fn every_node_of_a_tank_passes_the_stiffness_bound() {
    let mut w = sea(0.0);
    let (n, r, h) = (12usize, 2.0, 2.0);
    let a_wp = 0.5 * n as Real * r * r * (TAU / n as Real).sin();
    add_tank(&mut w, n, r, h, 0.0, (0.0, 0.0), RHO * a_wp * 0.5, 0.1);
    let k = node_stiffness(&w, RHO, G);
    let mut worst: Real = 0.0;
    for (i, &kb) in k.iter().enumerate() {
        if kb > 0.0 {
            let rate = (kb * w.inv_mass[i]).sqrt() * STEP_SECONDS;
            worst = worst.max(rate);
        }
    }
    println!("tank stiffness bound: worst sqrt(k_b/m) dt = {worst:.4}");
    assert!(worst > 0.0 && worst <= 0.5, "bound {worst}");
}

// ---- A sleeping tank on a pad, the water jumping up round it -----------------------------

#[test]
fn a_sleeping_tank_is_not_woken_by_the_jump_trigger_when_the_water_arrives() {
    let (n, r, h) = (12usize, 2.0, 2.0);
    let a_wp = 0.5 * n as Real * r * r * (TAU / n as Real).sin();
    let mass = RHO * a_wp * 1.0; // would float at a metre: the water below never lifts it
    let mut w = World::new();
    w.terrain = Some(Terrain::flat(2, 2, -100.0, -100.0, 200.0, 0.5));
    let t = add_tank(&mut w, n, r, h, 0.1, (0.0, 0.0), mass, 0.1);
    w.add_segment(u32::MAX, 0, 0.0, 0.0).expect("a segment");
    for &i in &t.all {
        assert!(w.assign_node_segment(i, 0));
    }
    w.set_sleeping(true);
    w.water = Water { ever: true, level: -5.0, density: RHO, ..Default::default() };
    let mut slept = None;
    for s in 0..900 {
        w.events.clear();
        step(&mut w);
        if w.events.iter().any(|e| e.kind == EVENT_SLEEP) {
            slept = Some(s);
            break;
        }
    }
    let slept = slept.expect("the tank goes to sleep on the pad");
    println!("tank asleep at step {slept}");
    // The water jumps to half a metre over the pad in one step: a buoyancy on the bottom ring far
    // above a node's weight (the old rule would call that a shove).
    w.water.level = 0.5;
    let mut other_wakes = 0;
    for _ in 0..300 {
        w.events.clear();
        step(&mut w);
        for e in &w.events {
            if e.kind == EVENT_WAKE {
                assert!(e.value != WAKE_FORCE as Real, "the jump trigger woke the tank: the water must not count as a host force");
                other_wakes += 1;
            }
        }
    }
    // The water was really pushing: one more pass of the buoyancy gives a force on one node well
    // above that node's weight, the size of change the jump trigger counts for a host force.
    clear_forces(&mut w);
    apply_buoyancy(&mut w);
    let worst = (0..w.force.len()).map(|i| w.force[i].y / (G / w.inv_mass[i])).fold(0.0, Real::max);
    println!("wakes other than the jump trigger during the rise: {other_wakes}; largest node lift {worst:.1} node weights");
    assert!(worst > 1.0, "the test shoves harder than a node's weight, got {worst}");
    assert_eq!(other_wakes, 0, "the tank stays asleep");
}

// ---- Determinism and the hash ------------------------------------------------------------

fn floating_world() -> World {
    let (n, r, h) = (8usize, 1.0, 1.5);
    let mut w = sea(0.0);
    let mut r_ = Vec::new();
    apply_commands(&mut w, &[rec(CMD_ADD_WAVE, [1.0, 0.0, 30.0, 0.2, 1.0, 0.0])], &mut r_);
    add_tank(&mut w, n, r, h, -0.8, (0.0, 0.0), 1500.0, 0.05);
    w
}

#[test]
fn the_hull_is_in_the_hash_only_once_it_exists_and_the_run_repeats() {
    let mut a = floating_world();
    let mut b = floating_world();
    for _ in 0..240 {
        step(&mut a);
        step(&mut b);
    }
    assert_eq!(state_hash(&a), state_hash(&b));
    assert_eq!(physics_hash(&a), physics_hash(&b));
    // No hull, no section: a world that never had one hashes as before; adding a compartment changes it.
    let mut c = sea(0.0);
    let before = state_hash(&c);
    c.add_compartment(1.0).unwrap();
    assert_ne!(state_hash(&c), before, "a compartment is part of the state");
    let mut d = sea(0.0);
    assert_eq!(state_hash(&d), before);
    d.add_compartment(2.0).unwrap();
    assert_ne!(state_hash(&d), state_hash(&c), "the volume is part of the state");
}

#[test]
fn hull_commands_refuse_nonsense() {
    let mut w = sea(0.0);
    let mut r = Vec::new();
    let nodes: Vec<Command> = (0..3).map(|i| rec(CMD_ADD_NODE, [i as Real, 0.0, 0.0, 0.1, 0.1, 0.0])).collect();
    apply_commands(&mut w, &nodes, &mut r);
    let tri = |a: u32, b: u32, c: Real, comp: Real| Command { kind: CMD_ADD_HULL_TRI, a, b, reserved: 0, f: [c, comp, 0.0, 0.0, 0.0, 0.0] };
    let mut r = Vec::new();
    apply_commands(
        &mut w,
        &[
            rec(CMD_ADD_COMPARTMENT, [0.0; 6]),    // no volume
            rec(CMD_ADD_COMPARTMENT, [-1.0; 6]),   // negative volume
            rec(CMD_ADD_COMPARTMENT, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
            tri(0, 1, 2.0, 3.0),                   // no such compartment
            tri(0, 0, 2.0, 0.0),                   // a repeated node
            tri(0, 1, 9.0, 0.0),                   // no such node
            tri(0, 1, 2.5, 0.0),                   // a fractional node
            tri(0, 1, 2.0, 0.0),                   // fine
            tri(0, 1, 2.0, -1.0),                  // fine: open shell
        ],
        &mut r,
    );
    let ok: Vec<bool> = r.iter().map(|&x| x != REJECTED).collect();
    assert_eq!(ok, vec![false, false, true, false, false, false, false, true, true]);
    assert_eq!(w.compartment_count(), 1);
    assert_eq!(w.hull_tri_count(), 2);
}

// ---- What the water's three Newton steps do to buoyancy ----------------------------------

fn waves_world(sum: Real, aligned: bool) -> World {
    let lengths = [20.0, 35.0, 60.0, 100.0];
    let dirs = [0.0, 0.7, 1.9, 3.0];
    let mut w = sea(0.0);
    let mut cmds = Vec::new();
    for i in 0..4 {
        let k = TAU / lengths[i];
        let d: Real = if aligned { 0.0 } else { dirs[i] };
        cmds.push(rec(CMD_ADD_WAVE, [d.cos(), d.sin(), lengths[i], sum / 4.0 / k, 1.0, 0.0]));
    }
    let mut r = Vec::new();
    apply_commands(&mut w, &cmds, &mut r);
    assert!(r.iter().all(|&x| x != REJECTED), "waves refused: {r:?}");
    w
}

/// The worst difference in net force and torque between `ITERATIONS` Newton steps and 40, as a
/// fraction of the weight of the water the tank displaces, over places and steps.
fn newton_error(sum: Real, aligned: bool) -> (Real, Real) {
    let (n, r, h) = (12usize, 2.0, 2.0);
    let a_wp = 0.5 * n as Real * r * r * (TAU / n as Real).sin();
    let weight = RHO * G * a_wp * 0.5;
    let mut worst_f: Real = 0.0;
    let mut worst_t: Real = 0.0;
    for &(x, z) in &[(0.0, 0.0), (7.0, 3.0), (-13.0, 21.0), (31.0, -17.0), (55.5, 8.0)] {
        for &s in &[0u64, 17, 101, 333, 1201] {
            let mut w = waves_world(sum, aligned);
            let t = add_tank(&mut w, n, r, h, -0.5, (x, z), weight / G, 0.1);
            let c = mean(&w, &t.all);
            w.step_count = s;
            apply_buoyancy_with(&mut w, ITERATIONS);
            let (f3, t3) = net(&w, c);
            clear_forces(&mut w);
            apply_buoyancy_with(&mut w, 40);
            let (f40, t40) = net(&w, c);
            worst_f = worst_f.max((f3 - f40).length() / weight);
            worst_t = worst_t.max((t3 - t40).length() / (weight * r));
        }
    }
    (worst_f, worst_t)
}

#[test]
fn the_three_newton_steps_cost_buoyancy_little() {
    let (f6, t6) = newton_error(0.6, false);
    println!("reference waves at S = 0.6: force {f6:.3e} of the displaced weight, torque {t6:.3e} of weight x radius");
    let (f, t) = newton_error(0.9, false);
    println!("reference waves at the S = 0.9 limit: force {f:.3e} of the displaced weight, torque {t:.3e} of weight x radius");
    let (fa, ta) = newton_error(0.9, true);
    println!("every wave aligned at the fold limit: force {fa:.3e}, torque {ta:.3e}");
    assert!(f < 0.01 && fa < 0.02, "the Newton error stays small against the weight");
    assert!(t < 0.01 && ta < 0.02);
}
