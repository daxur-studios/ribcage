//! Plan 034, phase 34.8: the wind a thruster blows. One fan pointing down (a rotor) or along x (a
//! propeller) over wings, plates, stations and loose drag.
use beam_core::{
    aero::{AERO_DRAG, AERO_PLATE, AERO_STATION, AERO_STRIP, NO_FRAME},
    command::{
        apply_commands, Command, CMD_SET_AIR, CMD_SET_SLEEPING, CMD_SET_STREAM, CMD_SET_THROTTLE, CMD_SET_WEATHER,
    },
    event::EVENT_UNPARK,
    real::{Real, Vec3},
    sim::{state_hash, step},
    terrain::Terrain,
    weather::WAKE_WIND,
    world::World,
};

const RADIUS: Real = 4.0;
const THRUST: Real = 12_000.0;

fn send(w: &mut World, kind: u32, a: u32, b: u32, f: [Real; 6]) -> bool {
    let cmd = Command { kind, a, b, reserved: 0, f };
    apply_commands(w, &[cmd], &mut Vec::new()) == 0
}

/// A pinned fan at `hub`, pushing along `push`: thruster 0, nodes 0 and 1.
fn fan(hub: Vec3, push: Vec3) -> World {
    let mut w = World::new();
    let tail = w.add_node(hub - push, 0., 0.).index;
    let head = w.add_node(hub, 0., 0.).index;
    assert_eq!(w.add_thruster(tail, head, THRUST), 0);
    assert!(send(&mut w, CMD_SET_STREAM, 0, 1, [RADIUS, 6., 0., 2., 0., 0.]));
    w
}

fn pin(w: &mut World, p: Vec3) -> u32 {
    w.add_node(p, 0., 0.).index
}

/// A pinned surface of `kind` centred at `c`, with edges along `a` and `b`.
fn surface(w: &mut World, kind: u32, coef: [Real; 6], c: Vec3, a: Vec3, b: Vec3) -> usize {
    let n = [c - a, c + a, c - b, c + b].map(|p| pin(w, p));
    let e = w.add_aero_element(kind, coef).unwrap();
    for i in n {
        assert!(w.add_aero_node(e, i, 1.));
    }
    assert!(w.set_aero_frame(e, n));
    if kind == AERO_PLATE {
        assert!(w.set_aero_deflection(e, 1.));
    }
    e as usize
}

fn drag(w: &mut World, p: Vec3, inv_mass: Real) -> usize {
    let n = w.add_node(p, inv_mass, 0.1).index;
    let e = w.add_aero_element(AERO_DRAG, [0.5, 0., 0., 0., 0., 0.]).unwrap();
    assert!(w.add_aero_node(e, n, 1.));
    e as usize
}

fn throttle(w: &mut World, t: Real) {
    assert!(send(w, CMD_SET_THROTTLE, 0, 0, [t, 0., 0., 0., 0., 0.]));
}

const X: Vec3 = Vec3 { x: 1., y: 0., z: 0. };
const Y: Vec3 = Vec3 { x: 0., y: 1., z: 0. };
const Z: Vec3 = Vec3 { x: 0., y: 0., z: 1. };

#[test]
fn a_wing_a_canopy_and_loose_drag_all_feel_the_same_column() {
    let mut w = fan(Vec3::new(0., 30., 0.), Y);
    let at = |x: Real| Vec3::new(x, 24., 0.);
    let wing = surface(&mut w, AERO_STRIP, [2., 6., 0.02, 0., 0., 0.], at(0.), X * 0.5, Z);
    let canopy = surface(&mut w, AERO_PLATE, [9., 0., 0., 0., 0., 0.], at(0.), X, Z);
    let loose = drag(&mut w, at(0.), 0.);
    let clear = surface(&mut w, AERO_PLATE, [9., 0., 0., 0., 0., 0.], at(12.), X, Z);
    let above = drag(&mut w, Vec3::new(0., 34., 0.), 0.);
    step(&mut w);
    for e in [wing, canopy, loose, clear, above] {
        assert_eq!(w.aero_force[e], Vec3::ZERO, "nothing blows with the throttle shut");
    }
    throttle(&mut w, 1.);
    step(&mut w);
    // Momentum theory: the column moves at twice the speed added at the disc.
    let rho = w.air.density(30.);
    let far = 2. * (THRUST / (2. * rho * std::f64::consts::PI * RADIUS * RADIUS)).sqrt();
    for e in [wing, canopy, loose] {
        assert!((w.aero_flow[e] + Y * far).length() < 1e-9, "{:?} against {far}", w.aero_flow[e]);
    }
    assert!(w.aero_force[canopy].y < -1000., "{:?}", w.aero_force[canopy]);
    assert!(w.aero_force[wing].y < -200., "{:?}", w.aero_force[wing]);
    let q = 0.5 * w.air.density(24.) * far * far;
    assert!((w.aero_force[loose].y + q * 0.5).abs() < 1e-9 * q);
    assert_eq!(w.aero_force[clear], Vec3::ZERO, "beside the column");
    assert_eq!(w.aero_force[above], Vec3::ZERO, "above the disc");
}

#[test]
fn it_adds_to_weather_and_stops_in_vacuum_and_when_cleared() {
    let mut w = fan(Vec3::new(0., 30., 0.), Y);
    let e = drag(&mut w, Vec3::new(0., 24., 0.), 0.);
    throttle(&mut w, 1.);
    step(&mut w);
    let alone = w.aero_flow[e];
    assert!(send(&mut w, CMD_SET_WEATHER, 1, 0, [9., 0., 0., 0., 0., 0.]));
    step(&mut w);
    // A crosswind does not go through the disc, so the column keeps its speed.
    assert!((w.aero_flow[e] - alone - X * 9.).length() < 1e-9, "{:?}", w.aero_flow[e]);
    assert_eq!(w.stream_at(Vec3::new(0., 24., 0.)), alone, "the probe reads the same stream");
    assert!(send(&mut w, CMD_SET_WEATHER, 0, 0, [0.; 6]));
    assert!(send(&mut w, CMD_SET_AIR, 0, 0, [0., 0., 0., 0., 0., 340.]));
    step(&mut w);
    assert_eq!(w.aero_force[e], Vec3::ZERO, "no wind without air");
    assert!(send(&mut w, CMD_SET_AIR, 0, 0, [1.2, 0., 0., 0., 0., 340.]));
    assert!(send(&mut w, CMD_SET_STREAM, 0, 0, [0.; 6]));
    step(&mut w);
    assert_eq!(w.aero_force[e], Vec3::ZERO, "cleared");
}

#[test]
fn a_craft_does_not_feel_its_own_but_feels_anothers() {
    let mut w = fan(Vec3::new(0., 30., 0.), Y);
    let e = drag(&mut w, Vec3::new(0., 24., 0.), 0.);
    throttle(&mut w, 1.);
    // The element's node is 2: count it into the craft.
    assert!(send(&mut w, CMD_SET_STREAM, 0, 1, [RADIUS, 6., 0., 3., 0., 0.]));
    step(&mut w);
    assert_eq!(w.aero_force[e], Vec3::ZERO);
    assert!(send(&mut w, CMD_SET_STREAM, 0, 1, [RADIUS, 6., 0., 2., 0., 0.]));
    step(&mut w);
    assert!(w.aero_force[e].y < -10.);
}

#[test]
fn it_runs_out_along_the_ground_and_is_gone_far_off() {
    let mut w = fan(Vec3::new(0., 3., 0.), Y);
    w.terrain = Some(Terrain::flat(3, 3, -100., -100., 100., 0.8));
    throttle(&mut w, 1.);
    let v = w.stream_at(Vec3::new(0., 0.4, 7.));
    assert!(v.z > 10. && v.x == 0. && v.y == 0., "{v:?}");
    assert_eq!(w.stream_at(Vec3::new(0., 0.4, 35.)), Vec3::ZERO);
    assert_eq!(w.stream_at(Vec3::new(0., 5., 7.)), Vec3::ZERO, "above the layer");
}

#[test]
fn bad_settings_are_refused() {
    let mut w = fan(Vec3::new(0., 30., 0.), Y);
    let good = [RADIUS, 6., 0., 2., 0., 0.];
    let h = state_hash(&w);
    assert!(!send(&mut w, CMD_SET_STREAM, 1, 1, good), "unknown thruster");
    assert!(!send(&mut w, CMD_SET_STREAM, 0, 2, good));
    for (slot, bad) in [(0, 0.), (0, 101.), (1, 0.5), (1, 41.), (2, -1.), (2, 0.5), (3, 1e12), (0, Real::NAN)] {
        let mut f = good;
        f[slot] = bad;
        assert!(!send(&mut w, CMD_SET_STREAM, 0, 1, f), "slot {slot} = {bad}");
    }
    assert_eq!(state_hash(&w), h);
}

#[test]
fn drag_never_overshoots_a_light_node() {
    let mut w = fan(Vec3::new(0., 30., 0.), Y);
    // A gram in a column of about 28 m/s: uncapped, one step would throw it past the wind's speed.
    let e = drag(&mut w, Vec3::new(0., 26., 0.), 1000.);
    let n = w.aero_el.node[e] as usize;
    throttle(&mut w, 1.);
    let mut top: Real = 0.;
    for _ in 0..20 {
        step(&mut w);
        top = top.max(-w.vel[n].y);
    }
    assert!(top > 15. && top < 31., "{top}");
}

#[test]
fn one_hash_across_threads_and_a_restore() {
    let mut hashes = Vec::new();
    for threads in [1, 2, 8] {
        let mut w = fan(Vec3::new(0., 30., 0.), X);
        w.threads = threads;
        for i in 0..12 {
            drag(&mut w, Vec3::new(-6. - i as Real, 29. + 0.2 * i as Real, 0.3), 0.5);
        }
        throttle(&mut w, 0.7);
        assert!(send(&mut w, CMD_SET_WEATHER, 1, 173, [4., -3., 0.5, 0.3, 0., 0.]));
        for _ in 0..20 {
            step(&mut w);
        }
        let mut copy = World::load(&w.save()).unwrap();
        for _ in 0..40 {
            step(&mut w);
            step(&mut copy);
            assert_eq!(state_hash(&w), state_hash(&copy));
        }
        hashes.push(state_hash(&w));
    }
    assert_eq!(hashes[0], hashes[1]);
    assert_eq!(hashes[0], hashes[2]);
}

#[test]
fn it_wakes_only_the_parked_things_it_can_push() {
    // Balls 8 m apart resting on the ground, parked; then a fan 10 m over the first starts. Its flow
    // along the ground ends at eight radii, 32 m: balls 0 to 3.
    let mut w = fan(Vec3::new(0., 10., 0.), Y);
    w.terrain = Some(Terrain::flat(2, 2, -100., -100., 8100., 0.8));
    let nodes: Vec<u32> = (0..500).map(|i| {
        let p = Vec3::new(8. * i as Real, 1., 0.);
        let n = w.add_node(p, 1., 1.).index;
        let base = pin(&mut w, p - Y);
        let e = w.add_aero_element(AERO_STATION, [1., 1., 0., 1., 0., 0.]).unwrap();
        assert!(w.add_aero_node(e, n, 1.));
        assert!(w.set_aero_frame(e, [base, n, NO_FRAME, NO_FRAME]));
        n
    }).collect();
    assert!(send(&mut w, CMD_SET_SLEEPING, 2, 0, [0.; 6]));
    for _ in 0..100 {
        step(&mut w);
    }
    assert!(nodes.iter().all(|&n| w.node_parked(n)), "all parked before the fan runs");
    throttle(&mut w, 1.);
    let mut copy = World::load(&w.save()).unwrap();
    for world in [&mut w, &mut copy] {
        step(world);
        let wakes: Vec<_> = world.events.iter().filter(|e| e.kind == EVENT_UNPARK).map(|e| (e.index, e.value)).collect();
        assert_eq!(wakes, [0, 1, 2, 3].map(|i| (nodes[i], WAKE_WIND as Real)));
    }
    assert_eq!(state_hash(&w), state_hash(&copy));
    for _ in 0..30 {
        step(&mut w);
        assert!(nodes[4..].iter().all(|&n| w.node_parked(n)), "the rest sleep on");
    }
}
