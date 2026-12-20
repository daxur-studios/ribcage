use beam_core::fracture::resolve;

#[test]
fn fire_redistributes_load_before_the_span_falls() {
    let mut rows = [
        1, 10, 0, 0, 0, 0, 5, 0, 1, 11, 0, 0, 0, 0, 0, 0, 8, 12, 1, 1, 2, 0, 0, 0,
    ];
    assert!(resolve(&mut rows));
    assert_eq!(rows[7], 0);
    rows[6] = 1;
    assert!(resolve(&mut rows));
    assert_eq!((rows[5], rows[7], rows[15], rows[23]), (6, 3, 0, 0));
    rows[13] = 3;
    assert!(resolve(&mut rows));
    assert_eq!((rows[15], rows[23]), (3, 2));
}

#[test]
fn reject_cycles_and_duplicate_supports_before_applying_damage() {
    let mut rows = [1, 4, 0, 0, 0, 0, 1, 0, 1, 4, 1, 2, 0, 0, 0, 0];
    assert!(!resolve(&mut rows));
    assert_eq!(rows[5], 0);
    rows[11] = 1;
    rows[12] = 1;
    assert!(!resolve(&mut rows));
}

use beam_core::fracture::contacts::Scene;
use beam_core::island::build_islands;
use beam_core::real::{Real, Vec3};
use beam_core::segment::{NO_SEGMENT, SEG_NEVER_LIVE};
use beam_core::solver::SubstepRule;
use beam_core::task::{solve_prepared, Substeps};
use beam_core::world::World;

fn slab_and_chip(x: Real) -> (World, Vec<u8>) {
    let mut world = World::new();
    let seg = world
        .add_segment(NO_SEGMENT, SEG_NEVER_LIVE, 0.0, 0.0)
        .unwrap();
    let mut data = Vec::new();
    for first in [0u32, 8] {
        for c in 0..8 {
            let side = |k| if c & k == 0 { -1.0 } else { 1.0 };
            let fixed = first == 0;
            let p = if fixed {
                Vec3::new(2.0 * side(1), 0.1 * side(2), 2.0 * side(4))
            } else {
                Vec3::new(x + 0.1 * side(1), 0.24 + 0.1 * side(2), 0.1 * side(4))
            };
            let n = world.add_node(p, if fixed { 0.0 } else { 1.0 }, 0.01).index;
            if !fixed {
                assert!(world.assign_node_segment(n, seg));
                world.vel[n as usize].y = -5.0;
            }
        }
        data.extend(
            [
                first, 8, 6, 4, 0, 4, 6, 2, 4, 1, 3, 7, 5, 4, 0, 1, 5, 4, 4, 2, 6, 7, 3, 4, 0, 2,
                3, 1, 4, 4, 5, 7, 6,
            ]
            .into_iter()
            .flat_map(u32::to_le_bytes),
        );
    }
    world.make_rigid(&[seg]).unwrap();
    (world, data)
}

#[test]
fn release_force_reaches_a_face_even_when_the_previous_speed_was_zero() {
    let (world, bytes) = slab_and_chip(0.0);
    let scene = Scene::read(&world, &bytes).unwrap();
    let mut island = build_islands(&world).pop().unwrap();
    island.vel.fill(Vec3::ZERO);
    island.body_vel[0] = Vec3::ZERO;
    scene.prepare(&mut island);
    assert!(island.contact_node.is_empty());
    island.body_force[0].y = -600.0 * island.body_mass[0];
    scene.prepare(&mut island);
    assert_eq!(island.contact_node.len(), 4);
}

#[test]
fn small_chips_can_brush_corners_without_getting_a_box_impulse() {
    use beam_core::fracture::contacts::debris::Debris;
    let (mut a, bytes) = slab_and_chip(0.0);
    let (mut b, _) = slab_and_chip(0.0);
    let scene = Scene::read(&a, &bytes).unwrap();
    let mut pairs = Debris::default();
    // Boxes overlap by 2 cm on two axes, their inscribed balls are clear.
    pairs.gather(&scene, &a, Vec3::ZERO, false);
    pairs.gather(&scene, &b, Vec3::new(0.18, 0.0, 0.18), false);
    pairs.solve();
    pairs.apply(0, &mut a);
    pairs.apply(1, &mut b);
    for body in [&a, &b] {
        assert_eq!(body.body_vel[0], Vec3::new(0.0, -5.0, 0.0));
        assert_eq!(body.body_omega[0], Vec3::ZERO);
    }
}

#[test]
fn two_moving_chips_share_momentum_across_a_quarter_turn() {
    use beam_core::fracture::contacts::debris::Debris;
    let (mut a, bytes) = slab_and_chip(0.0);
    let (mut b, _) = slab_and_chip(0.0);
    a.body_vel[0].x = 9.0;
    b.body_vel[0].z = -3.0;
    for v in &mut a.vel[8..] {
        v.x = 9.0;
    }
    for v in &mut b.vel[8..] {
        v.z = -3.0;
    }
    let scene = Scene::read(&a, &bytes).unwrap();
    let mut pairs = Debris::default();
    pairs.gather(&scene, &a, Vec3::ZERO, false);
    pairs.gather(&scene, &b, Vec3::new(0.24, 0.0, 0.0), true);
    pairs.solve();
    pairs.apply(0, &mut a);
    pairs.apply(1, &mut b);
    let (left, right) = (a.body_vel[0].x, b.body_vel[0].z);
    assert!((left + right - 6.0).abs() < 1e-10);
    assert!((left - right - 0.04 * 60.0).abs() < 0.01);
    assert_eq!(a.body_vel[0].y, -5.0);
    assert_eq!(b.body_vel[0].y, -5.0);
}

#[test]
fn convex_face_stops_a_chip_in_the_middle_but_leaves_the_opening_clear() {
    for x in [0.0, 2.5] {
        let (world, bytes) = slab_and_chip(x);
        let scene = Scene::read(&world, &bytes).unwrap();
        let mut island = build_islands(&world).pop().unwrap();
        scene.prepare(&mut island);
        assert_eq!(island.contact_node.len(), if x == 0.0 { 4 } else { 0 });
        let out = solve_prepared(&mut island, 100.0, Substeps::Rule(SubstepRule::DEFAULT));
        assert!(!out.frozen);
        let y = island
            .pos
            .iter()
            .map(|p| p.y)
            .fold(Real::INFINITY, Real::min);
        if x == 0.0 {
            assert!(y > 0.099 && y < 0.101, "{y}");
        } else {
            assert!(y < 0.08, "{y}");
        }
    }
}

#[test]
fn landing_requires_a_fast_closing_contact_and_a_solved_impulse() {
    let (world, bytes) = slab_and_chip(0.0);
    let scene = Scene::read(&world, &bytes).unwrap();
    for (lift, speed, lands) in [(0.0, 5.0, true), (0.05, 5.0, false), (-0.04, 0.0, false)] {
        let mut isl = build_islands(&world).pop().unwrap();
        isl.body_centre[0].y += lift;
        isl.body_vel[0].y = -speed;
        for (p, v) in isl.pos.iter_mut().zip(&mut isl.vel) {
            p.y += lift;
            v.y = -speed;
        }
        let patch = scene.prepare(&mut isl);
        assert_eq!(isl.contact_node.len(), 4);
        let out = solve_prepared(&mut isl, 100.0, Substeps::Rule(SubstepRule::DEFAULT));
        assert!(!out.frozen);
        let mut packet = Vec::new();
        patch.write(&isl, &mut packet);
        if !lands {
            assert!(packet.is_empty());
            continue;
        }
        assert_eq!(packet.len(), 72);
        assert_eq!(&packet[..8], &[8, 0, 0, 0, 0, 0, 0, 0]);
        let read = |k: usize| Real::from_le_bytes(packet[k..k + 8].try_into().unwrap());
        assert_eq!(read(8), isl.contact_jn.iter().sum::<Real>());
        assert!((read(16) - speed).abs() < 1e-8);
        assert!((read(32) - 0.1).abs() < 1e-8);
        assert_eq!(read(56), 1.0);
    }
}

#[test]
fn fixed_edge_alone_cannot_put_a_released_span_to_sleep() {
    use beam_core::fracture::contacts::debris::Debris;
    for x in [0.0, 2.04] {
        let (mut world, bytes) = slab_and_chip(x);
        let mut scene = Scene::read(&world, &bytes).unwrap();
        let mut pairs = Debris::default();
        pairs.gather(&scene, &world, Vec3::ZERO, false);
        pairs.solve();
        pairs.apply_shared(0, &mut world, &mut scene);
        let mut isl = build_islands(&world).pop().unwrap();
        scene.prepare(&mut isl);
        isl.contact_jn.resize(isl.contact_node.len(), 1.0);
        isl.contact_jn.fill(1.0);
        // Feed the same quiet contact patch throughout the sleep window.
        isl.vel.fill(Vec3::ZERO);
        isl.body_vel[0] = Vec3::ZERO;
        for _ in 0..12 {
            scene.settle(&mut isl, 0);
        }
        assert_eq!(scene.sleeping(), usize::from(x == 0.0));
    }
}

#[test]
fn an_embedded_overhang_recovers_on_the_entire_supporting_edge() {
    let (world, bytes) = slab_and_chip(2.04);
    let scene = Scene::read(&world, &bytes).unwrap();
    // Only the inner two corners are over the slab. Far corners should
    // be free to tip until the lower face actually sinks into the slab.
    for (drop, expected) in [(0.0, 2), (0.05, 4)] {
        let mut island = build_islands(&world).pop().unwrap();
        for point in &mut island.pos {
            point.y -= drop;
        }
        scene.prepare(&mut island);
        assert_eq!(island.contact_node.len(), expected);
    }
}

#[test]
fn inline_slab_matches_pinned_contacts_and_rejects_bad_coordinates() {
    let (world, bytes) = slab_and_chip(0.0);
    let mut inline = u32::MAX.to_le_bytes().to_vec();
    inline.extend_from_slice(&bytes[4..12]);
    for p in &world.pos[..8] {
        for v in [p.x, p.y, p.z] {
            inline.extend_from_slice(&v.to_le_bytes());
        }
    }
    inline.extend_from_slice(&bytes[12..]);
    let contacts = |data: &[u8]| {
        let mut island = build_islands(&world).pop().unwrap();
        Scene::read(&world, data).unwrap().prepare(&mut island);
        (
            island.contact_node,
            island.contact_normal,
            island.contact_offset,
        )
    };
    assert_eq!(contacts(&inline), contacts(&bytes));
    assert!(Scene::read(&world, &inline[..20]).is_none());
    inline[12..20].copy_from_slice(&Real::NAN.to_le_bytes());
    assert!(Scene::read(&world, &inline).is_none());
}

#[test]
fn invalid_convex_records_are_rejected() {
    let (world, mut bytes) = slab_and_chip(0.0);
    assert!(Scene::read(&world, &bytes[..bytes.len() - 4]).is_none());
    assert!(Scene::read(&world, &bytes[..bytes.len() - 1]).is_none());
    bytes[16] = 8;
    assert!(Scene::read(&world, &bytes).is_none());
}
