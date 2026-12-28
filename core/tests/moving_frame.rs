#[path = "support/parts.rs"]
mod parts;
use beam_core::command::*;
use beam_core::frame::Frame;
use beam_core::real::Vec3;
use beam_core::sim::{state_hash, step};
use beam_core::world::World;
use parts::cmd;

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

/// A four-legged lander 11 m off the middle of a deck rolling 0.54 degrees every 9 s, on a planet.
/// Returns how far its middle slid between 3 s and 63 s, in metres.
fn slide_on_a_rolling_deck(friction: f64) -> f64 {
    use beam_core::maths::{cos, sin};
    let (r, g, off) = (6_371_000.0, 9.81, 11.0);
    let p = [[off - 4.0, -4.0], [off + 4.0, -4.0], [off + 4.0, 4.0], [off - 4.0, 4.0]]
        .map(|[x, z]| Vec3::new(x, 0.3, z));
    let p = [p[0], p[1], p[2], p[3], Vec3::new(off, 9.0, 0.0)];
    // Its gravity turns with the deck below, so the planet itself only holds the deck.
    let mut setup = vec![
        cmd(CMD_SET_PLANET, 0, 0, &[0.0, -r, 0.0, r, 0.0, 0.0]),
        cmd(CMD_SET_PLANET_GROUND, 0, 0, &[friction]),
        cmd(CMD_PLANET_MESH, 1, 1, &[0.0, r, 0.0, 0.0, 4.0, 2.0]),
        cmd(CMD_MESH_VERTICES, 0, 0, &[-45.0, 0.0, -25.0, -45.0, 0.0, 25.0]),
        cmd(CMD_MESH_VERTICES, 0, 0, &[45.0, 0.0, 25.0, 45.0, 0.0, -25.0]),
        cmd(CMD_MESH_INDICES, 0, 0, &[0.0, 1.0, 2.0, 0.0, 2.0, 3.0]),
    ];
    for q in p {
        setup.push(cmd(CMD_ADD_NODE, 0, 0, &[q.x, q.y, q.z, 1.0 / 8000.0, 0.3]));
    }
    for a in 0..5 {
        for b in a + 1..5 {
            setup.push(cmd(CMD_ADD_BEAM, a as u32, b as u32, &[(p[a] - p[b]).length(), 1e-9, 1e-7, 1.0, 2.0]));
        }
    }
    let mut w = World::new();
    assert_eq!(apply_commands(&mut w, &setup, &mut vec![]), 0);
    let middle = |w: &World| (w.pos[0] + w.pos[1] + w.pos[2] + w.pos[3]) * 0.25;
    let (size, rate) = (0.54_f64.to_radians(), 2.0 * core::f64::consts::PI / 9.0);
    let mut start = Vec3::ZERO;
    for n in 0..63 * 60 {
        let t = n as f64 / 60.0;
        let roll = size * sin(rate * t);
        let frame = Frame {
            pivot: Vec3::ZERO,
            residual: Vec3::new(-g * sin(roll), -g * cos(roll), 0.0),
            omega: Vec3::new(0.0, 0.0, size * rate * cos(rate * t)),
            alpha: Vec3::new(0.0, 0.0, -size * rate * rate * sin(rate * t)),
        };
        frame.step(&mut w, true);
        if n == 180 {
            start = middle(&w);
        }
    }
    let d = middle(&w) - start;
    (d.x * d.x + d.z * d.z).sqrt()
}

#[test]
fn a_lander_holds_still_on_a_rolling_deck_on_a_planet_unless_it_has_no_grip() {
    assert!(slide_on_a_rolling_deck(0.85) < 1e-3);
    // Half a degree needs a grip of about 0.01. Below that it has to slide.
    assert!(slide_on_a_rolling_deck(0.004) > 0.05);
}

#[test]
fn planet_gravity_stays_and_the_frame_adds_to_it() {
    use beam_core::planet::Planet;
    let planet = Planet::new(Vec3::new(0.0, -70_000.0, 0.0), 70_000.0, 5.0, 0.0);
    let (mut framed, mut plain, mut pushed) = (World::new(), World::new(), World::new());
    for w in [&mut framed, &mut plain, &mut pushed] {
        w.set_planet(planet);
        w.add_node(Vec3::new(1.0, 300.0, 0.0), 0.5, 0.1);
    }
    let lean = Frame { residual: Vec3::new(3.0, 0.0, 0.0), ..Frame::default() };
    for _ in 0..60 {
        Frame::default().step(&mut framed, false);
        step(&mut plain);
        assert_eq!(state_hash(&framed), state_hash(&plain));
        lean.step(&mut pushed, false);
    }
    // Moving off to the side, a round planet pulls it back by a ten-thousandth.
    assert!((pushed.vel[0].x - 3.0).abs() < 1e-3, "{:?}", pushed.vel[0]);
}

/// A 55 m rigid rocket on four small feet, its mass 28 m up, leaning steadily: friction tips it, a
/// foot sinks a little, and digging that foot out must not walk the rocket sideways.
/// Returns how far its first foot slid between 2 s and 12 s, in metres.
fn slide_under_a_steady_lean(friction: f64) -> f64 {
    let feet = [[-7.45, -7.45], [7.45, -7.45], [7.45, 7.45], [-7.45, 7.45]];
    let mut nodes = feet.map(|[x, z]| (Vec3::new(x, 0.222, z), 14.7, 0.222)).to_vec();
    for [x, z] in feet {
        for y in [2.0, 54.0] {
            nodes.push((Vec3::new(x * 0.5, y, z * 0.5), 18_400.0, 0.3));
        }
    }
    let mut setup = vec![cmd(CMD_SET_TERRAIN, 2, 2, &[-50.0, -50.0, 100.0, friction]), cmd(CMD_ADD_SEGMENT, u32::MAX, 0, &[])];
    for (i, (p, mass, radius)) in nodes.into_iter().enumerate() {
        setup.push(cmd(CMD_ADD_NODE, 0, 0, &[p.x, p.y, p.z, 1.0 / mass, radius]));
        setup.push(cmd(CMD_SET_NODE_SEGMENT, i as u32, 0, &[]));
    }
    setup.extend([cmd(CMD_MAKE_RIGID, 0, u32::MAX, &[]), cmd(CMD_SET_SLEEPING, 2, 0, &[])]);
    let mut w = World::new();
    assert_eq!(apply_commands(&mut w, &setup, &mut vec![]), 0);
    let lean = Frame { residual: Vec3::new(0.1, -9.81, 0.04), ..Frame::default() };
    let mut start = Vec3::ZERO;
    for n in 0..12 * 60 {
        lean.step(&mut w, true);
        if n == 120 {
            start = w.pos[0];
        }
    }
    let d = w.pos[0] - start;
    (d.x * d.x + d.z * d.z).sqrt()
}

#[test]
fn a_tall_rigid_rocket_does_not_walk_under_a_steady_lean() {
    let held = slide_under_a_steady_lean(0.85);
    assert!(held < 1e-4, "{held}");
    // The lean needs a grip of about 0.011. Below that it has to slide.
    assert!(slide_under_a_steady_lean(0.005) > 0.05);
}
