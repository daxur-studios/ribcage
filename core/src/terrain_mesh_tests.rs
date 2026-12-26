use super::Site;
use crate::contact::find_contacts;
use crate::island::build_islands;
use crate::planet::Planet;
use crate::planet_ground::PlanetGround;
use crate::real::{Real, Vec3};
use crate::sim::step;
use crate::static_mesh::{Bounds, Volume};
use crate::world::{BeamSpec, World};

const ANCHOR: Vec3 = Vec3::new(0.0, 6371000.0, 0.0);
fn bounds() -> Bounds {
    Bounds(Vec3::new(-10.0, -10.0, -10.0), Vec3::new(10.0, 10.0, 10.0))
}

fn world(tris: Vec<(u32, [Vec3; 3])>) -> World {
    let mut w = World::new();
    w.set_planet(Planet::new(-ANCHOR, ANCHOR.y, 9.81, 0.0));
    let mut g = PlanetGround::sphere(0.8);
    g.volume = Some(Box::new(Volume::new(ANCHOR, bounds(), tris).unwrap()));
    w.planet_ground = Some(g);
    w.planet_ground_ever = true;
    w
}

#[test]
fn uncovered_sphere_still_supports_while_empty_volume_replaces_grid_and_patch() {
    for grid in [false, true] {
        let mut w = world(vec![]);
        if grid {
            let mut g = PlanetGround::with_grid(0.8, 3);
            g.set_patch(2, -0.000064, -0.000064, 0.000001);
            g.volume = w.planet_ground.take().unwrap().volume;
            w.planet_ground = Some(g);
        }
        for x in [0.0, 11.0] {
            w.add_node(Vec3::new(x, 0.1, 0.0), 1.0, 0.1);
        }
        for _ in 0..30 {
            step(&mut w);
        }
        assert!(w.pos[0].y < -1.0);
        assert!((w.pos[1].y - 0.1).abs() < 0.001);
    }
}

#[test]
fn upward_strike_stops_at_underside_even_after_rebase() {
    let roof = [
        Vec3::new(-5.0, 4.0, -5.0),
        Vec3::new(5.0, 4.0, -5.0),
        Vec3::new(0.0, 4.0, 5.0),
    ];
    let mut w = world(vec![(1, roof)]);
    let shift = Vec3::new(1024.0, 2048.0, -1024.0);
    w.shift_planet(shift.x, shift.y, shift.z);
    let site = Site::from(w.ground().unwrap()).unwrap();

    let (d, _, plane) = site
        .mesh
        .ray(shift - site.origin, Vec3::new(0.0, 1.0, 0.0), 10.0)
        .unwrap();
    assert_eq!(d, 4.0);
    assert_eq!(plane.normal.y, -1.0);
    w.add_node(shift + Vec3::new(0.0, 3.5, 0.0), 1.0, 0.1);
    w.vel[0].y = 8.0;
    let mut peak: Real = 0.0;
    for _ in 0..15 {
        step(&mut w);
        peak = peak.max(w.pos[0].y - shift.y);
    }
    assert!((peak - 3.9).abs() < 0.001, "peak {peak}");
    assert!(w.vel[0].y < 0.0);
}

#[test]
fn short_wall_scrape_pushes_beam_off_centre_without_touching_either_node() {
    // Normal +Z. Only the beam near its quarter point can reach the wall.
    let wall = [
        Vec3::new(-1.3, 0.0, 0.0),
        Vec3::new(-0.7, 0.0, 0.0),
        Vec3::new(-1.0, 2.0, 0.0),
    ];
    let mut w = world(vec![(0, wall)]);
    for x in [-2.0, 2.0] {
        w.add_node(Vec3::new(x, 1.0, 0.105), 1.0, 0.1);
    }
    w.vel.fill(Vec3::new(1.0, 0.0, -1.0));
    w.add_beam(
        0,
        1,
        BeamSpec {
            rest: 4.0,
            compliance: 1e-8,
            damping: 1.0,
            yield_strain: 0.5,
            break_strain: 1.0,
        },
    );
    let mut isl = build_islands(&w).remove(0);
    find_contacts(&mut isl, w.ground().unwrap());
    assert!(isl.contact_node.is_empty());
    assert_eq!(isl.beam_contact.len(), 1);
    let t = isl.beam_t[0];
    assert!((0.2..0.3).contains(&t));
    step(&mut w);
    assert!(w.pos[0].x > -2.0);
    assert!(w.vel[0].z > w.vel[1].z);
    assert!(isl.ground_point(0, w.pos[0], w.pos[1]).z >= 0.0999);
}

#[test]
fn shared_diagonal_yields_one_plane_and_a_sharp_corner_keeps_both() {
    let a = Vec3::new(-2.0, 0.0, 0.0);
    let b = Vec3::new(2.0, 0.0, 0.0);
    let c = Vec3::new(2.0, 0.0, 2.0);
    let d = Vec3::new(-2.0, 0.0, 2.0);
    let w = world(vec![
        (2, [a, c, b]),
        (1, [a, d, c]),
        (3, [a, b, Vec3::new(0.0, 3.0, 0.0)]),
    ]);
    let mut site = Site::from(w.ground().unwrap()).unwrap();
    for (p, n) in [(Vec3::new(0.0, 0.1, 1.0), 1), (Vec3::new(0.0, 0.1, 0.1), 2)] {
        site.visit(p, p, 0.1, 0.01, false, |_, _| {});
        assert_eq!(site.scratch.hits.len(), n);
    }
}

#[test]
fn seam_does_not_push_a_node_sideways_and_sharp_boundary_stays_active() {
    let a = Vec3::new(-2.0, 0.0, 0.0);
    let b = Vec3::new(2.0, 0.0, 0.0);
    let c = Vec3::new(2.0, 0.0, 2.0);
    let d = Vec3::new(-2.0, -0.0, 2.0);
    let w = world(vec![(7, [a, c, b]), (2, [a, d, c])]);
    let mut site = Site::from(w.ground().unwrap()).unwrap();
    for (z, expected_y) in [(1.01, 1.0), (-0.06, 0.8)] {
        let p = Vec3::new(0.0, 0.08, z);
        site.visit(p, p, 0.1, 0.01, false, |_, _| {});
        assert_eq!(site.scratch.hits.len(), 1);
        assert!((site.scratch.hits[0].plane.normal.y - expected_y).abs() < 1e-9);
    }
}

#[test]
fn node_crossing_matching_ground_has_no_second_push_from_the_mesh_lip() {
    for x in [9.98, 10.0, 10.02] {
        let mut w = approach();
        w.add_node(Vec3::new(x, 0.099, 0.0), 1.0, 0.1);
        let mut isl = build_islands(&w).remove(0);
        find_contacts(&mut isl, w.ground().unwrap());
        assert_eq!(isl.contact_node.len(), 1, "node x={x}");
        assert!(isl.contact_normal[0].x.abs() < 0.00001);
    }
}

fn approach() -> World {
    let a = Vec3::new(8.0, 0.0, -2.0);
    let b = Vec3::new(10.0, 0.0, -2.0);
    let c = Vec3::new(10.0, 0.0, 2.0);
    let d = Vec3::new(8.0, 0.0, 2.0);
    world(vec![(0, [a, c, b]), (1, [a, d, c])])
}

fn beam_contacts(mut w: World, a: Vec3, b: Vec3) -> crate::island::Island {
    for p in [a, b] {
        w.add_node(p, 1.0, 0.1);
    }
    w.add_beam(
        0,
        1,
        BeamSpec {
            rest: (b - a).length(),
            compliance: 1e-8,
            damping: 1.0,
            yield_strain: 0.5,
            break_strain: 1.0,
        },
    );
    let mut isl = build_islands(&w).remove(0);
    find_contacts(&mut isl, w.ground().unwrap());
    isl
}

#[test]
fn beam_keeps_one_midpoint_support_on_matching_ground_in_both_orders() {
    for x in [9.75, 10.0, 10.25] {
        for dx in [-1.0, 1.0] {
            let a = Vec3::new(x - dx, 0.099, 0.0);
            let b = Vec3::new(x + dx, 0.099, 0.0);
            let isl = beam_contacts(approach(), a, b);
            assert_eq!(isl.beam_contact.len(), 1);
            assert_eq!(isl.ground_fraction(0), 0.5, "centre x={x}, dx={dx}");
        }
    }
}

#[test]
fn beam_over_known_void_can_rest_on_the_uncovered_end() {
    let a = Vec3::new(8.0, 0.099, 0.0);
    let b = Vec3::new(11.0, 0.099, 0.0);
    for (p, q) in [(a, b), (b, a)] {
        let isl = beam_contacts(world(vec![]), p, q);
        assert_eq!(isl.beam_t.len(), 1);
        let hit = isl.ground_point(0, p, q);
        assert!((hit.x - 10.5).abs() < 0.00001);
    }
}

#[test]
fn radial_tread_just_inside_cannot_fill_a_real_hole_or_a_step() {
    let p = Vec3::new(9.999999, 0.0, 0.0);
    for (mut w, step, covered) in [
        (approach(), 0.0, false),
        (world(vec![]), 0.0, true),
        (approach(), 0.05, true),
    ] {
        w.planet.as_mut().unwrap().radius -= step;
        let g = w.ground().unwrap();
        let site = Site::from(g).unwrap();
        assert_eq!(site.wheel_covered(p, g.plane_at(p)), covered);
    }
}

#[test]
fn a_real_step_at_the_join_still_pushes_sideways() {
    let mut w = approach();
    w.planet.as_mut().unwrap().radius -= 0.05;
    w.add_node(Vec3::new(10.04, 0.06, 0.0), 1.0, 0.1);
    let mut isl = build_islands(&w).remove(0);
    find_contacts(&mut isl, w.ground().unwrap());
    assert!(isl.contact_normal.iter().any(|n| n.x > 0.5));
}

#[test]
fn reject_broken_geometry_and_duplicate_keys() {
    let p = Vec3::ZERO;
    let good = [p, Vec3::new(0.0, 0.0, 1.0), Vec3::new(1.0, 0.0, 0.0)];
    for bad in [p, Vec3::new(Real::NAN, 1.0, 0.0), Vec3::new(11.0, 0.0, 0.0)] {
        assert!(Volume::new(ANCHOR, bounds(), vec![(0, [p, good[1], bad])]).is_none());
    }
    assert!(Volume::new(ANCHOR, bounds(), vec![(0, good), (0, good)]).is_none());
}

fn deck(planet: bool) -> World {
    let mut w = if planet { world(vec![]) } else { World::new() };
    if planet {
        w.planet_ground.as_mut().unwrap().friction = 0.0;
    } else {
        w.terrain = Some(crate::terrain::Terrain::flat(2, 2, -10.0, -10.0, 20.0, 0.0));
    }
    let mut bytes = Vec::new();
    let mut push = |p: Vec3| {
        for v in [p.x, p.y, p.z] {
            bytes.extend(v.to_le_bytes());
        }
    };
    push(if planet { ANCHOR } else { Vec3::ZERO });
    push(bounds().0);
    push(bounds().1);
    for x in -10..10 {
        let x = x as Real;
        let a = Vec3::new(x, 2.0, -4.0);
        let b = Vec3::new(x, 2.0, 4.0);
        let c = Vec3::new(x + 1.0, 2.0, 4.0);
        let d = Vec3::new(x + 1.0, 2.0, -4.0);
        for v in [a, b, c, a, c, d] {
            push(v);
        }
    }
    assert!(w.activate_terrain_mesh(Some(Box::new(Volume::decode(&bytes).unwrap()))));
    w
}

#[test]
fn sliding_shape_crosses_diagonals_and_resumes_from_save() {
    use crate::solid::*;
    for planet in [false, true] {
        for kind in [SHAPE_BOX, SHAPE_SPHERE, SHAPE_CAPSULE, SHAPE_HULL] {
            let mut w = deck(planet);
            let half = if kind == SHAPE_CAPSULE { 1.0 } else { 0.5 };
            let mut points = vec![];
            if kind == SHAPE_HULL {
                for i in 0..8 {
                    let sign = |bit| if i & bit != 0 { 0.5 } else { -0.5 };
                    points.push(Vec3::new(sign(1), sign(2), sign(4)));
                }
            }
            let spec = ShapeSpec {
                kind,
                at: Vec3::new(-6.0, 2.0 + half, 0.0),
                rot: crate::maths::Quat::IDENTITY,
                size: Vec3::new(0.5, 0.5, 0.5),
                amount: 500.0,
                by_mass: false,
                points,
            };
            w.add_solid(false, Vec3::new(6.0, 0.0, 0.0), Vec3::ZERO, &[spec])
                .unwrap();
            let mut peak: Real = 0.0;
            let mut saved = None;
            for i in 0..120 {
                if i == 60 {
                    saved = Some(World::load(&w.save()).unwrap());
                }
                step(&mut w);
                if let Some(ref mut other) = saved {
                    step(other);
                    assert_eq!(crate::sim::state_hash(&w), crate::sim::state_hash(other));
                }
                peak = peak.max((w.shape_pose(0).0.y - 2.0 - half).abs());
            }
            eprintln!(
                "planet {planet} kind {kind} peak {peak} m, end {:?}",
                w.shape_pose(0).0
            );
            assert!(peak < 0.001 && w.shape_pose(0).0.x > 5.9);
            assert!(w.activate_terrain_mesh(None));
            for _ in 0..12 {
                step(&mut w);
            }
            assert!(w.shape_pose(0).0.y < 2.0 + half - 0.1);
        }
    }
}

#[test]
fn off_centre_task_preserves_fraction() {
    use crate::wire::*;
    let i = beam_contacts(
        world(vec![]),
        Vec3::new(8.0, 0.099, 0.0),
        Vec3::new(11.0, 0.099, 0.0),
    );
    let mut out = Out::default();
    pack_island(&i, &mut out);
    assert_eq!(i, unpack_island(&mut In::new(&out.bytes)).unwrap());
}

#[test]
fn narrow_ledge_catches_the_centre_of_a_box() {
    let a = Vec3::new(-0.1, 2.0, -0.1);
    let b = Vec3::new(-0.1, 2.0, 0.1);
    let c = Vec3::new(0.1, 2.0, 0.1);
    let d = Vec3::new(0.1, 2.0, -0.1);
    let mut w = world(vec![(0, [a, b, c]), (1, [a, c, d])]);
    let spec = crate::solid::ShapeSpec {
        kind: crate::solid::SHAPE_BOX,
        at: Vec3::new(0.0, 2.51, 0.0),
        rot: crate::maths::Quat::IDENTITY,
        size: Vec3::new(0.5, 0.5, 0.5),
        amount: 500.0,
        by_mass: false,
        points: vec![],
    };
    w.add_solid(false, Vec3::ZERO, Vec3::ZERO, &[spec]).unwrap();
    for _ in 0..5 {
        step(&mut w);
    }
    assert!(w.shape_pose(0).0.y > 2.49);
    assert!(!w.solids.contacts.is_empty());
}

#[test]
fn two_levels_agree_across_thread_counts_and_task_order() {
    for planet in [false, true] {
        let mut hashes = vec![];
        for threads in [1, 2, 8] {
            let mut w = deck(planet);
            w.threads = threads;
            if threads > 1 {
                w.task_order = crate::task::TaskOrder::Reversed;
            }
            for i in 0..8 {
                w.add_node(Vec3::new(i as Real - 4.0, 2.4, 0.0), 1.0, 0.1);
            }
            w.add_node(Vec3::new(0.0, 1.0, 0.0), 1.0, 0.1);
            for _ in 0..25 {
                step(&mut w);
            }
            assert!(w.pos[8].y < 0.5);
            assert!((w.pos[2].y - 2.1).abs() < 0.001);
            hashes.push(crate::sim::state_hash(&w));
        }
        assert!(hashes.iter().all(|&v| v == hashes[0]));
    }
}

#[test]
fn crossing_island_keeps_static_mesh_and_wave_velocities_aligned() {
    use crate::ground_wave::{GroundWave, WAVE_QUAKE};
    use crate::wire::*;
    let a = Vec3::new(9.0, 0.099, 0.0);
    let b = Vec3::new(11.0, 0.099, 0.0);
    let mut island = beam_contacts(approach(), a, b);
    let w = approach();
    let wave = GroundWave {
        kind: WAVE_QUAKE,
        seed: 7,
        origin: b,
        peak_speed: 1.0,
        radius: 20.0,
        duration: 2.0,
        start_step: 0,
    };
    crate::contact::find_contacts_with_waves(&mut island, w.ground().unwrap(), &[wave], 0);
    assert_eq!(island.contact_node, [0, 1]);
    assert_eq!(island.contact_vel[0], Vec3::ZERO);
    assert_eq!(island.contact_vel[1], wave.sample_step_motion(b, 0).1);
    assert_eq!(island.beam_contact.len(), island.beam_contact_vel.len());
    let mut out = Out::default();
    pack_island(&island, &mut out);
    assert_eq!(island, unpack_island(&mut In::new(&out.bytes)).unwrap());
}
