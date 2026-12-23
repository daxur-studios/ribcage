//! Plan 034. The ordinary step owns weather and its clock.
use beam_core::{
    aero::{AERO_STATION, NO_FRAME},
    command::{
        apply_commands, Command, CMD_SET_SLEEPING, CMD_SET_THERMAL, CMD_SET_VORTEX, CMD_SET_WEATHER,
    },
    event::EVENT_UNPARK,
    real::{Real, Vec3},
    sim::{state_hash, step},
    terrain::Terrain,
    weather::WAKE_WIND,
    world::World,
};

fn send(w: &mut World, kind: u32, a: u32, b: u32, f: [Real; 6]) {
    let cmd = Command {
        kind,
        a,
        b,
        reserved: 0,
        f,
    };
    assert_eq!(apply_commands(w, &[cmd], &mut Vec::new()), 0);
}

// Each load acts on one independent mass. A fixed point defines its axis.
fn fleet(count: u32, height: Real) -> World {
    let mut w = World::new();
    for i in 0..count {
        let p = Vec3::new(8. * i as Real, height, 0.);
        let n = w.add_node(p, 1., 1.).index;
        let base = w.add_node(p - Vec3::new(0., 1., 0.), 0., 0.).index;
        let e = w
            .add_aero_element(AERO_STATION, [1., 1., 0., 1., 0., 0.])
            .unwrap();
        assert!(w.add_aero_node(e, n, 1.));
        assert!(w.set_aero_frame(e, [base, n, NO_FRAME, NO_FRAME]));
    }
    w
}

#[test]
fn local_edits_find_the_same_loads_after_rebase_and_reload() {
    let mut w = fleet(256, 1.);
    w.terrain = Some(Terrain::flat(2, 2, -10., -10., 2100., 0.8));
    send(&mut w, CMD_SET_SLEEPING, 2, 0, [0.; 6]);
    for _ in 0..100 { step(&mut w); }
    assert!((0..256).all(|i| w.node_parked(2 * i)));
    send(&mut w, CMD_SET_THERMAL, 1, 0, [40., 0., 0., 4., 0.1, 0.]);
    assert!(w.park.pending.is_empty());
    send(&mut w, beam_core::command::CMD_REBASE, 0, 0, [8192., 0., 0., 0., 0., 0.]);
    let mut cold = World::load(&w.save()).unwrap();
    for world in [&mut w, &mut cold] {
        send(world, CMD_SET_THERMAL, 1, 0, [8232., 0., 0., 4., 100., 0.]);
        assert_eq!(world.park.pending, [(10, WAKE_WIND)]);
        // Replacing the column must check the old and new footprint in id order.
        send(world, CMD_SET_THERMAL, 1, 0, [9792., 0., 0., 4., 100., 0.]);
        assert_eq!(world.park.pending, [(10, WAKE_WIND), (10, WAKE_WIND), (400, WAKE_WIND)]);
        step(world);
        assert!((0..256).all(|i| world.node_parked(2 * i) == (i != 5 && i != 200)));
    }
    assert_eq!(state_hash(&w), state_hash(&cold));
}

#[test]
fn weather_hash_across_threads_and_restore() {
    let mut hashes = Vec::new();
    for threads in [1, 2, 8] {
        let mut w = fleet(16, 50.);
        w.threads = threads;
        send(&mut w, CMD_SET_WEATHER, 1, 173, [4., -3., 0.5, 0.3, 0., 0.]);
        send(&mut w, CMD_SET_THERMAL, 1, 0, [8., 0., 0., 60., 7., 0.]);
        for _ in 0..23 {
            step(&mut w);
        }
        let mut copy = World::load(&w.save()).unwrap();
        for _ in 23..60 {
            step(&mut w);
            step(&mut copy);
            assert_eq!(state_hash(&w), state_hash(&copy));
        }
        assert_eq!(state_hash(&w), 0xaf8df6ca320c74a6);
        send(&mut w, CMD_SET_VORTEX, 1, 28000, [-8., 0., 0., 30., 10., 2.]);
        for _ in 0..60 {
            step(&mut w);
        }
        hashes.push(state_hash(&w));
    }
    assert_eq!(hashes, vec![hashes[0]; 3]);
    assert_eq!(hashes[0], 0x16a27dba74f2fe1b); // also test/weather.test.ts
}

#[test]
fn light_gust_leaves_a_thousand_parked_then_one_column_wakes_one() {
    let mut w = fleet(1000, 1.);
    w.terrain = Some(Terrain::flat(2, 2, -10., -10., 8100., 0.8));
    send(&mut w, CMD_SET_SLEEPING, 2, 0, [0.; 6]);
    for _ in 0..100 {
        step(&mut w);
    }
    assert!((0..1000).all(|i| w.node_parked(i * 2)));
    let rest = w.pos.clone();
    send(&mut w, CMD_SET_WEATHER, 1, 17, [0.1, 0., 0.5, 0.5, 0., 0.]);
    let initial = w.wind_field().velocity(rest[0]);
    for _ in 0..120 {
        step(&mut w);
        assert!(!w.events.iter().any(|e| e.kind == EVENT_UNPARK));
        assert!(w.aero_flow.iter().all(|&v| v == Vec3::ZERO));
    }
    assert_ne!(initial, w.wind_field().velocity(rest[0]));
    assert_eq!(w.pos, rest);
    // Radius 4 m reaches only the centre of station 5. Save before
    // consuming the pending wake and check it is delivered on reload.
    send(&mut w, CMD_SET_THERMAL, 1, 0, [40., 0., 0., 4., 100., 0.]);
    let mut copy = World::load(&w.save()).unwrap();
    step(&mut w);
    step(&mut copy);
    assert_eq!(state_hash(&w), state_hash(&copy));
    for world in [&w, &copy] {
        let wakes: Vec<_> = world
            .events
            .iter()
            .filter(|e| e.kind == EVENT_UNPARK)
            .map(|e| (e.index, e.value))
            .collect();
        assert_eq!(wakes, [(10, WAKE_WIND as Real)]);
        assert!(world.pos[10].y > rest[10].y);
        assert!((0..1000).all(|i| world.node_parked(i * 2) == (i != 5)));
    }
}

#[test]
fn moving_vortex_only_wakes_the_crossed_station_even_between_probes() {
    let mut w = fleet(1000, 1.);
    w.terrain = Some(Terrain::flat(2, 2, -10., -10., 8100., 0.8));
    send(&mut w, CMD_SET_SLEEPING, 2, 0, [0.; 6]);
    for _ in 0..100 {
        step(&mut w);
    }
    assert!((0..1000).all(|i| w.node_parked(i * 2)));

    // A 1 m radius crossing at 4 m per step. Passes x=40 between z=2 and z=-2.
    for speed in [0.1, 78.] {
        send(
            &mut w,
            CMD_SET_VORTEX,
            1,
            1000,
            [40., 0., 18., speed, 0., 240.],
        );
        for _ in 0..4 {
            step(&mut w);
            assert!((0..1000).all(|i| w.node_parked(i * 2)));
        }
        let mut copy = World::load(&w.save()).unwrap();
        for world in [&mut w, &mut copy] {
            assert_eq!(world.wind_field().velocity(world.pos[10]), Vec3::ZERO);
            step(world);
            assert_eq!(world.wind_field().velocity(world.pos[10]), Vec3::ZERO);
            let wakes: Vec<_> = world
                .events
                .iter()
                .filter(|e| e.kind == EVENT_UNPARK)
                .map(|e| (e.index, e.value))
                .collect();
            if speed < 1. {
                assert!(wakes.is_empty());
            } else {
                assert_eq!(wakes, [(10, WAKE_WIND as Real)]);
            }
            assert!((0..1000).all(|i| world.node_parked(i * 2) == (i != 5 || speed < 1.)));
        }
        assert_eq!(state_hash(&w), state_hash(&copy));
    }
}

#[test]
fn cancelling_a_track_removes_its_pending_crossings() {
    let mut w = fleet(1, 1.);
    w.terrain = Some(Terrain::flat(2, 2, -10., -10., 20., 0.8));
    send(&mut w, CMD_SET_SLEEPING, 2, 0, [0.; 6]);
    for _ in 0..100 {
        step(&mut w);
    }
    send(&mut w, CMD_SET_VORTEX, 1, 4000, [-8., 0., 0., 60., 60., 0.]);
    step(&mut w);
    send(&mut w, CMD_SET_VORTEX, 0, 0, [0.; 6]);
    for _ in 0..15 {
        step(&mut w);
        assert!(w.node_parked(0));
    }
    send(&mut w, CMD_SET_VORTEX, 1, 4000, [-8., 0., 0., 60., 60., 0.]);
    for _ in 0..4 {
        step(&mut w);
        assert!(w.node_parked(0));
    }
    step(&mut w);
    assert!(!w.node_parked(0));
    let flow = w.wind_field().velocity(w.pos[0]);
    step(&mut w);
    assert!(flow.z > 0. && w.aero_flow[0].z == flow.z);
}

#[test]
fn a_gust_at_its_zero_does_not_leave_a_mass_parked() {
    let mut w = fleet(1, 1.);
    w.terrain = Some(Terrain::flat(2, 2, -10., -10., 20., 0.8));
    send(&mut w, CMD_SET_SLEEPING, 2, 0, [0.; 6]);
    for _ in 0..120 {
        step(&mut w);
    }
    assert!(w.node_parked(0));
    send(&mut w, CMD_SET_WEATHER, 1, 0, [5., 0., 0., 1., 0., 0.]);
    assert!(w.wind_field().velocity(w.pos[0]).length() < 1e-6);
    for _ in 0..120 {
        step(&mut w);
        assert!(!w.node_parked(0));
    }
}

#[test]
fn planetary_storm_returns_to_a_parked_load_after_the_first_pass() {
    use beam_core::{command::CMD_SET_PLANET_GROUND, maths::PI, planet::Planet};
    let mut w = fleet(1, 1.);
    w.set_planet(Planet::new(Vec3::new(0., -100., 0.), 100., 9.81, 0.));
    send(&mut w, CMD_SET_PLANET_GROUND, 0, 0, [0.8, 0., 0., 0., 0., 0.]);
    send(&mut w, CMD_SET_SLEEPING, 2, 0, [0.; 6]);
    for _ in 0..120 {
        step(&mut w);
    }
    assert!(w.node_parked(0));
    // Starting a quarter turn ahead, one lap takes 240 ticks. The
    // 1 m radius disk first touches the station during tick 179.
    send(&mut w, CMD_SET_VORTEX, 1, 1000, [100., -100., 0., 60., 50.*PI, 0.]);
    for _ in 0..160 {
        step(&mut w);
        assert!(w.node_parked(0));
    }
    let mut copy = World::load(&w.save()).unwrap();
    for t in 160..=180 {
        step(&mut w);
        step(&mut copy);
        assert_eq!(state_hash(&w), state_hash(&copy));
        assert_eq!(w.node_parked(0), t < 179);
        if t == 179 {
            assert!(w.events.iter().any(|e| e.kind == EVENT_UNPARK && e.value == WAKE_WIND as Real));
        }
    }
    assert!((w.aero_flow[0].y - 42.).abs() < 1e-9);
}

#[test]
fn earth_scale_storm_stays_on_course_for_a_hundred_laps() {
    use beam_core::{maths::TAU, planet::Planet};
    let mut w = World::new();
    let r = 6_371_000.;
    w.set_planet(Planet::new(Vec3::ZERO, r, 9.81, 0.));
    let lap_seconds = 1_000_000;
    let east = TAU * r / lap_seconds as Real;
    send(&mut w, CMD_SET_VORTEX, 1, 28000, [0., r, 0., 60., east, 0.]);
    // Sample a far future clock directly, without simulating 3 years.
    w.step_count = 401 * lap_seconds * 15;
    let eye = Vec3::new(r + 10., 0., 0.);
    let expected = Vec3::new(42., 0., 0.);
    assert!((w.wind_field().velocity(eye) - expected).length() < 1e-5);
    assert_eq!(w.wind_field().velocity(eye * -1.), Vec3::ZERO);
    let copy = World::load(&w.save()).unwrap();
    assert_eq!(copy.wind_field().velocity(eye), w.wind_field().velocity(eye));
}
