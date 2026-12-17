//! A local gust must reach the flight latch at the very same weighted point
//! as the strip. The legacy air stays calm throughout these checks.
use beam_core::{
    aero::AERO_STRIP,
    real::Vec3,
    segment::NO_SEGMENT,
    sim::{state_hash, step, step_with_wind},
    world::World,
};

fn wing() -> World {
    let mut w = World::new();
    w.add_segment(NO_SEGMENT, 0, 0., 0.).unwrap();
    let strip = w.add_aero_element(AERO_STRIP, [1., 6., 0.01, 0., 0., 0.]).unwrap();
    for (x, z, weight) in [(2., -0.5, 1.), (2., 0.5, 1.), (1., 0., 1.), (3., 0., 5.)] {
        let n = w.add_node(Vec3::new(x, 50., z), 0.1, 0.03).index;
        assert!(w.assign_node_segment(n, 0));
        assert!(w.add_aero_node(strip, n, weight));
    }
    assert!(w.set_aero_frame(strip, [0, 1, 2, 3]));
    w.set_sleeping(true);
    w
}

#[test]
fn one_strip_in_a_gust() {
    let mut w = wing();
    let before = w.save();
    let gust = Vec3::new(0., 1., -12.);
    let field = |p: Vec3| if p == Vec3::new(2.5, 50., 0.) { gust } else { Vec3::ZERO };
    step_with_wind(&mut w, field);
    assert_eq!(w.aero_flow[0], gust);
    assert!(w.aero_force[0].y > 0.);
    assert_eq!(w.sleep.flying[0], 1);
    assert_eq!(w.air.wind, Vec3::ZERO);
    let mut restored = World::load(&before).unwrap();
    step_with_wind(&mut restored, field);
    assert_eq!(state_hash(&restored), state_hash(&w));
    let mut calm = World::load(&before).unwrap();
    step(&mut calm);
    assert_eq!(calm.sleep.flying[0], 0);
    assert_eq!(calm.aero_force[0], Vec3::ZERO);
}

#[test]
fn uniform_field_matches_ordinary_step() {
    let mut a = wing();
    let wind = Vec3::new(0., 0.5, -10.);
    a.air.wind = wind;
    a.air.ever = true;
    let mut b = World::load(&a.save()).unwrap();
    for _ in 0..12 {
        step(&mut a);
        step_with_wind(&mut b, |_| wind);
        assert_eq!(a.aero_force, b.aero_force);
        assert_eq!(state_hash(&a), state_hash(&b));
    }
}
