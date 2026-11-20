//! Phase 7.1: ground materials and compliant contact.
//!
//! Scenes: a lone 100 kg node (radius 0.1 m) on flat ground, and the braced lattice cube of
//! `ground.rs` (eight 100 kg nodes, all 28 pairs joined) resting on flat ground. The ground's one
//! cell is set to a material through the commands, as a host would.
//!
//! Expected values. A soft contact is a spring `k = k_p · A` and a damper `c = c_p · A` on the
//! footprint `A = π · max(r, 0.05)²`, and it never recovers, so a node at rest sits `m g / k`
//! below the surface. Friction is the material's `μ` times the push, so a node sliding on it
//! slows at `μ g`. Rock (row 0) keeps the hard contact and the terrain's friction, unchanged.

use beam_core::command::*;
use beam_core::maths::PI;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step, total_energy};
use beam_core::world::{BeamSpec, World};
use beam_core::STEP_SECONDS;

const G: Real = 9.81;
const MASS: Real = 100.0;
const RADIUS: Real = 0.1;
const ROCK_FRICTION: Real = 0.8;

/// One row of the plan's table: k_p (Pa/m), c_p (Pa·s/m), friction, bearing (Pa), max depth (m).
#[derive(Clone, Copy)]
struct Soil {
    name: &'static str,
    kp: Real,
    cp: Real,
    mu: Real,
    bearing: Real,
    depth: Real,
}

const SAND: Soil = Soil { name: "sand", kp: 5.0e6, cp: 2.0e4, mu: 0.55, bearing: 150e3, depth: 0.5 };
const MUD: Soil = Soil { name: "mud", kp: 1.0e6, cp: 1.0e5, mu: 0.30, bearing: 40e3, depth: 1.0 };
const SNOW: Soil = Soil { name: "snow", kp: 5.0e5, cp: 1.0e4, mu: 0.15, bearing: 20e3, depth: 1.5 };
const SOILS: [Soil; 3] = [SAND, MUD, SNOW];

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

/// Flat ground at y = 0, one 200 m cell, rock friction 0.8.
fn flat_world() -> World {
    let mut w = World::new();
    apply(&mut w, &[rec(CMD_SET_TERRAIN, 2, 2, [-100.0, -100.0, 200.0, ROCK_FRICTION, 0.0, 0.0])]);
    w
}

/// Flat ground whose one cell is `soil` (table row 1), set through the two commands.
fn soil_world(soil: Soil) -> World {
    let mut w = flat_world();
    let r = apply(
        &mut w,
        &[
            rec(CMD_SET_SURFACE, 1, 0, [soil.kp, soil.cp, soil.mu, soil.bearing, soil.depth, 0.0]),
            rec(CMD_SURFACE_CELLS, 0, 1, [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
        ],
    );
    assert_eq!(r, vec![1, 1]);
    w
}

fn spring(soil: Soil, radius: Real) -> Real {
    let r = if radius > 0.05 { radius } else { 0.05 };
    soil.kp * PI * r * r
}

/// Overlap of a node's sphere with the ground at y = 0.
fn sink(w: &World, i: usize) -> Real {
    w.radius[i] - w.pos[i].y
}

fn lone_node(w: &mut World, y: Real) -> usize {
    w.add_node(Vec3::new(0.0, y, 0.0), 1.0 / MASS, RADIUS).index as usize
}

#[test]
fn a_node_settles_at_its_weight_over_the_spring() {
    for soil in SOILS {
        let mut w = soil_world(soil);
        let i = lone_node(&mut w, RADIUS);
        for _ in 0..600 {
            step(&mut w);
        }
        let expect = MASS * G / spring(soil, RADIUS);
        let got = sink(&w, i);
        println!("{}: rest depth {:.6} m, expected m g / k = {:.6} m", soil.name, got, expect);
        assert!((got - expect).abs() < 0.02 * expect, "{}: {got} vs {expect}", soil.name);
        assert!(w.vel[i].length() < 1e-6, "{} still moving: {:?}", soil.name, w.vel[i]);
    }
}

/// Drops the lone node from `height` (its lowest point that far above the ground) and returns the
/// highest its lowest point rises after the first touch, in metres above the surface.
fn rebound(mut w: World, height: Real) -> Real {
    let i = lone_node(&mut w, RADIUS + height);
    let mut touched = false;
    let mut apex: Real = 0.0;
    for _ in 0..600 {
        step(&mut w);
        let above = -sink(&w, i);
        if above < 1e-6 {
            touched = true;
        } else if touched && above > apex {
            apex = above;
        }
    }
    assert!(touched);
    apex
}

#[test]
fn mud_takes_more_of_a_drop_than_sand() {
    let drop = 2.0;
    let mut e = Vec::new();
    for (name, w) in [("rock", flat_world()), ("sand", soil_world(SAND)), ("mud", soil_world(MUD)), ("snow", soil_world(SNOW))] {
        let apex = rebound(w, drop);
        let restitution = (apex / drop).sqrt();
        println!("{name}: rebound {apex:.4} m from {drop} m, restitution {restitution:.3}");
        e.push(restitution);
    }
    let (sand, mud, snow) = (e[1], e[2], e[3]);
    assert!(mud < sand, "mud {mud} should rebound less than sand {sand}");
    assert!(mud < snow, "mud {mud} should rebound less than snow {snow}");
    assert!(mud < 0.1, "mud should nearly stop a drop: {mud}");
    assert!(sand < 0.9 && snow < 0.9, "soft ground keeps some of a drop: sand {sand}, snow {snow}");
}

#[test]
fn a_node_slides_at_the_materials_friction() {
    for soil in SOILS {
        let mut w = soil_world(soil);
        let i = lone_node(&mut w, RADIUS);
        for _ in 0..600 {
            step(&mut w);
        }
        w.vel[i] = Vec3::new(5.0, 0.0, 0.0);
        let steps = 30; // 0.5 s: slows by μ g · 0.5 ≤ 2.7 m/s, so it is still sliding
        for _ in 0..steps {
            step(&mut w);
        }
        let t = steps as Real * STEP_SECONDS;
        let decel = (5.0 - w.vel[i].x) / t;
        let expect = soil.mu * G;
        println!("{}: slides at {decel:.5} m/s², μ g = {expect:.5}", soil.name);
        assert!((decel - expect).abs() < 0.02 * expect, "{}: {decel} vs {expect}", soil.name);
    }
}

const CUBE_RADIUS: Real = 0.15;

/// The 2 m braced cube of `ground.rs`, bottom face at `lift` above touching.
fn add_cube(w: &mut World, lift: Real) -> Vec<u32> {
    let side = 2.0;
    let mut nodes = Vec::new();
    for k in 0..8u32 {
        let (a, b, c) = ((k & 1) as Real, ((k >> 1) & 1) as Real, ((k >> 2) & 1) as Real);
        let p = Vec3::new((a - 0.5) * side, CUBE_RADIUS + lift + b * side, (c - 0.5) * side);
        nodes.push(w.add_node(p, 1.0 / MASS, CUBE_RADIUS).index);
    }
    for i in 0..8 {
        for j in i + 1..8 {
            let rest = (w.pos[nodes[j] as usize] - w.pos[nodes[i] as usize]).length();
            let spec = BeamSpec { rest, compliance: rest / 2e8, damping: 5000.0, yield_strain: 1.0, break_strain: 2.0 };
            w.add_beam(nodes[i], nodes[j], spec);
        }
    }
    nodes
}

/// Energy the model holds: the world's own plus each soft contact's spring, `½ k d²`.
fn held_energy(w: &World, soil: Option<Soil>) -> Real {
    let mut e = total_energy(w);
    if let Some(soil) = soil {
        for i in 0..w.pos.len() {
            let d = sink(w, i);
            if d > 0.0 {
                e += 0.5 * spring(soil, w.radius[i]) * d * d;
            }
        }
    }
    e
}

#[test]
fn a_cube_at_rest_gains_no_energy_in_60_s() {
    let cases: [(&str, Option<Soil>); 4] = [("rock", None), ("sand", Some(SAND)), ("mud", Some(MUD)), ("snow", Some(SNOW))];
    for (name, soil) in cases {
        let mut w = match soil {
            Some(s) => soil_world(s),
            None => flat_world(),
        };
        add_cube(&mut w, 0.0);
        let start = held_energy(&w, soil);
        let mut most = start;
        for _ in 0..3600 {
            step(&mut w);
            most = most.max(held_energy(&w, soil));
        }
        let fastest = (0..w.pos.len()).map(|i| w.vel[i].length()).fold(0.0, Real::max);
        println!("{name}: energy start {start:.3} J, highest {most:.3} J, end {:.3} J, fastest node {fastest:.2e} m/s", held_energy(&w, soil));
        // Rock's hard contact (unchanged since 3.2) ends 0.011 J above its start, 1.2e-6 of it.
        assert!(most <= start + 1e-5 * start.abs(), "{name} gained energy: {start} -> {most}");
        assert!(fastest < 1e-3, "{name} is not at rest: {fastest}");
    }
}

#[test]
fn soft_ground_adds_no_substeps() {
    // Substeps follow the beams alone; the soft spring is far below the substep rule's limit.
    let counts: Vec<Vec<u32>> = [None, Some(SAND), Some(MUD), Some(SNOW)]
        .into_iter()
        .map(|soil| {
            let mut w = soil.map_or_else(flat_world, soil_world);
            add_cube(&mut w, 1.0);
            (0..240).map(|_| step(&mut w)).collect()
        })
        .collect();
    for c in &counts[1..] {
        assert_eq!(c, &counts[0]);
    }
}

#[test]
fn same_drop_twice_gives_the_same_hash() {
    for soil in SOILS {
        let run = || {
            let mut w = soil_world(soil);
            add_cube(&mut w, 1.5);
            for _ in 0..300 {
                step(&mut w);
            }
            state_hash(&w)
        };
        assert_eq!(run(), run(), "{}", soil.name);
    }
}

#[test]
fn rock_set_through_the_commands_moves_exactly_as_before() {
    // A world whose cells are all written rock (row 0) moves bit for bit as one with no surface
    // command; only the hash's surface section tells them apart.
    let run = |surface: bool| {
        let mut w = flat_world();
        if surface {
            let r = apply(
                &mut w,
                &[
                    rec(CMD_SET_SURFACE, 1, 0, [SAND.kp, SAND.cp, SAND.mu, SAND.bearing, SAND.depth, 0.0]),
                    rec(CMD_SURFACE_CELLS, 0, 1, [0.0; 6]),
                ],
            );
            assert_eq!(r, vec![1, 1]);
        }
        let nodes = add_cube(&mut w, 1.5);
        for &n in &nodes {
            w.vel[n as usize] = Vec3::new(3.0, 0.0, 0.0);
        }
        for _ in 0..300 {
            step(&mut w);
        }
        let bits: Vec<u64> = w.pos.iter().flat_map(|p| [p.x.to_bits(), p.y.to_bits(), p.z.to_bits()]).collect();
        (bits, state_hash(&w))
    };
    let (plain, plain_hash) = run(false);
    let (rock, rock_hash) = run(true);
    assert_eq!(plain, rock);
    assert_ne!(plain_hash, rock_hash, "the surface section is in the hash once a command ran");
}

#[test]
fn surface_commands_check_their_numbers() {
    let mut bare = World::new();
    let r = apply(
        &mut bare,
        &[rec(CMD_SET_SURFACE, 1, 0, [1e6, 0.0, 0.5, 0.0, 0.0, 0.0]), rec(CMD_SURFACE_CELLS, 0, 1, [0.0; 6])],
    );
    assert_eq!(r, vec![REJECTED, REJECTED], "no terrain");

    // A 4 × 3 vertex grid has 3 × 2 = 6 cells.
    let mut w = World::new();
    let ok = [1e6, 1e4, 0.3, 4e4, 1.0, 0.0];
    let r = apply(
        &mut w,
        &[
            rec(CMD_SET_TERRAIN, 4, 3, [0.0, 0.0, 1.0, 0.8, 0.0, 0.0]),
            rec(CMD_SET_SURFACE, 0, 0, ok),                                         // row 0 is rock
            rec(CMD_SET_SURFACE, 8, 0, ok),                                         // past the table
            rec(CMD_SET_SURFACE, 1, 0, [0.0, 1e4, 0.3, 4e4, 1.0, 0.0]),             // no stiffness
            rec(CMD_SET_SURFACE, 1, 0, [1e6, -1.0, 0.3, 4e4, 1.0, 0.0]),            // negative damping
            rec(CMD_SET_SURFACE, 1, 0, [1e6, 1e4, -0.3, 4e4, 1.0, 0.0]),            // negative friction
            rec(CMD_SET_SURFACE, 1, 0, [1e6, 1e4, 0.3, Real::NAN, 1.0, 0.0]),       // not a number
            rec(CMD_SET_SURFACE, 7, 0, ok),                                         // 7 accepted
            rec(CMD_SURFACE_CELLS, 0, 0, [0.0; 6]),                                 // no cells
            rec(CMD_SURFACE_CELLS, 0, 97, [0.0; 6]),                                // more than 96
            rec(CMD_SURFACE_CELLS, 5, 2, [0.0; 6]),                                 // past the last cell
            rec(CMD_SURFACE_CELLS, 0, 6, [0.5, 0.0, 0.0, 0.0, 0.0, 0.0]),           // not whole
            rec(CMD_SURFACE_CELLS, 0, 6, [-1.0, 0.0, 0.0, 0.0, 0.0, 0.0]),          // negative
            rec(CMD_SURFACE_CELLS, 0, 6, [281_474_976_710_656.0, 0.0, 0.0, 0.0, 0.0, 0.0]), // 8^16
        ],
    );
    assert_eq!(r, vec![1, REJECTED, REJECTED, REJECTED, REJECTED, REJECTED, REJECTED, 1, REJECTED, REJECTED, REJECTED, REJECTED, REJECTED, REJECTED]);
    let t = w.terrain.as_ref().unwrap();
    assert_eq!(t.cell_material, vec![0; 6], "rejected records change nothing");

    // Ids 1, 7, 0, 3, 2, 5 from cell 0: base-8 digits, least significant first.
    let ids: [Real; 6] = [1.0, 7.0, 0.0, 3.0, 2.0, 5.0];
    let packed: Real = ids.iter().rev().fold(0.0, |acc, &d| acc * 8.0 + d);
    let r = apply(&mut w, &[rec(CMD_SURFACE_CELLS, 0, 6, [packed, 0.0, 0.0, 0.0, 0.0, 0.0])]);
    assert_eq!(r, vec![1]);
    assert_eq!(w.terrain.as_ref().unwrap().cell_material, vec![1, 7, 0, 3, 2, 5]);
    // A run starting part way, and the cell a point falls in.
    apply(&mut w, &[rec(CMD_SURFACE_CELLS, 4, 2, [4.0 + 8.0 * 6.0, 0.0, 0.0, 0.0, 0.0, 0.0])]);
    let t = w.terrain.as_ref().unwrap();
    assert_eq!(t.cell_material, vec![1, 7, 0, 3, 4, 6]);
    assert_eq!(t.material_at(1.5, 0.5), 7); // cell (1, 0)
    assert_eq!(t.material_at(2.5, 1.5), 6); // cell (2, 1) = 2 + 1 · 3 = 5
    assert_eq!(t.material_at(-5.0, -5.0), 1, "outside the grid takes the nearest cell");

    // A new terrain resets the table and the cells to rock.
    apply(&mut w, &[rec(CMD_SET_TERRAIN, 4, 3, [0.0, 0.0, 1.0, 0.8, 0.0, 0.0])]);
    let t = w.terrain.as_ref().unwrap();
    assert_eq!(t.cell_material, vec![0; 6]);
    assert_eq!(t.surf_stiffness, [0.0; 8]);
}

#[test]
fn many_cells_in_one_record() {
    // 96 cells packed 16 to a number, ids cycling 0..7.
    let mut w = World::new();
    apply(&mut w, &[rec(CMD_SET_TERRAIN, 13, 9, [0.0, 0.0, 1.0, 0.8, 0.0, 0.0])]); // 12 × 8 = 96 cells
    let mut f = [0.0; 6];
    for k in 0..96 {
        let id = (k % 8) as Real;
        let mut place = 1.0;
        for _ in 0..k % 16 {
            place *= 8.0;
        }
        f[k / 16] += id * place;
    }
    assert_eq!(apply(&mut w, &[rec(CMD_SURFACE_CELLS, 0, 96, f)]), vec![1]);
    let want: Vec<u8> = (0..96).map(|k| (k % 8) as u8).collect();
    assert_eq!(w.terrain.as_ref().unwrap().cell_material, want);
}
