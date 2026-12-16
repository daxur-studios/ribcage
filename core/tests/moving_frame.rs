use beam_core::frame::Frame;
use beam_core::real::Vec3;
use beam_core::sim::{state_hash, step};
use beam_core::world::World;

#[test]
fn spin_axis_euler_and_coriolis_are_local() {
    let frame = Frame {
        pivot: Vec3::new(4.0, 8.0, 9.0),
        omega: Vec3::new(2.0, 0.0, 0.0),
        alpha: Vec3::new(-0.5, 0.0, 0.0),
        residual: Vec3::new(0.0, 0.0, 1.0),
    };
    assert_eq!(frame.acceleration(Vec3::new(15.0, 8.0, 9.0), Vec3::ZERO), frame.residual);
    let p = Vec3::new(4.0, 6.0, 9.0);
    assert_eq!(frame.acceleration(p, Vec3::ZERO), Vec3::new(0.0, -8.0, 0.0));
    assert_eq!(frame.acceleration(p, Vec3::new(0.0, 0.0, 1.0)), Vec3::new(0.0, -4.0, 0.0));
}

#[test]
fn common_free_fall_cancels_and_a_stationary_frame_matches_the_default_step() {
    let mut free = World::new();
    let mut flat = World::new();
    let mut ordinary = World::new();
    let p = Vec3::new(1.0, 3.0, 0.0);
    for w in [&mut free, &mut flat, &mut ordinary] {
        w.add_node(p, 0.5, 0.1);
    }
    let field = Frame { residual: beam_core::planet::FLAT_GRAVITY, ..Frame::default() };
    for _ in 0..60 {
        Frame::default().step(&mut free, false);
        field.step(&mut flat, false);
        step(&mut ordinary);
        assert_eq!(free.pos[0], p);
        assert_eq!(state_hash(&flat), state_hash(&ordinary));
    }
    assert!(flat.pos[0].y < 0.0);
}

#[test]
fn loose_mass_follows_an_inertial_tangent_when_released_from_the_rim() {
    let mut w = World::new();
    w.add_node(Vec3::new(0.0, -24.0, 0.0), 1.0, 0.1);
    let frame = Frame { omega: Vec3::new(0.0, 0.0, 0.5), ..Frame::default() };
    for _ in 0..30 {
        frame.step(&mut w, false);
    }
    let p = w.pos[0];
    let (s, c) = (beam_core::maths::sin(0.25), beam_core::maths::cos(0.25));
    let inertial = Vec3::new(c * p.x - s * p.y, s * p.x + c * p.y, p.z);
    assert!((inertial - Vec3::new(6.0, -24.0, 0.0)).length() < 0.04, "{inertial:?}");
}
