//! Tank fires in the engine (plan 035, phase 35.2b): a craft on its belly tank, hit harder and
//! harder, leaks, burns, runs dry, breaks in two or cooks off, and a craft without a leak steps as
//! it always did. Draft numbers.

#[path = "support/parts.rs"]
mod parts;
#[path = "support/truss.rs"]
mod truss;

use beam_core::command::*;
use beam_core::event::*;
use beam_core::fire::NO_LEAK;
use beam_core::park::NODE_PARKED;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::terrain::Terrain;
use beam_core::world::{BeamSpec, World, BEAM_ALIVE, BEAM_BROKEN};
use parts::{apply, cmd};

const ALUMINIUM: &[(Real, Real)] = &[(293.0, 1.0), (373.0, 0.95), (423.0, 0.91), (473.0, 0.79), (523.0, 0.55), (573.0, 0.31), (623.0, 0.10), (823.0, 0.0)];

#[derive(Clone, Copy, Debug)]
struct Spec {
    /// Speed it is dropped at, m/s.
    drop: Real,
    /// kg of 60 in the belly tank.
    fuel: Real,
    /// kg at each end.
    ends: Real,
    air: bool,
    own_oxidiser: bool,
    cook_off: Real,
    /// Tagged to leak and burn.
    tagged: bool,
}

const S: Spec = Spec { drop: 5.0, fuel: 12.0, ends: 160.0, air: true, own_oxidiser: false, cook_off: 900.0, tagged: true };

fn tag(tank: u32, s: &Spec) -> [Command; 2] {
    [
        cmd(CMD_SET_TANK_FIRE, tank, if s.own_oxidiser { 3 } else { 1 }, &[3.0, 4.5, 0.06, 43e6 * 0.05, 500.0, s.cook_off]),
        cmd(CMD_SET_TANK_FLAME, tank, 0, &[1.2, 1.1, 2000.0, 0.0]),
    ]
}

/// A 6 m truss on a belly tank, a heavy block at each end, so the middle carries both ends.
fn craft(s: &Spec) -> World {
    let ts = truss::TrussSpec { ea: 1.44e6, node_mass: 2.0, damping: 800.0, ..truss::TrussSpec::standard() };
    let mut w = World::new();
    w.terrain = Some(Terrain::flat(2, 2, -50.0, -50.0, 100.0, 0.8));
    let lift = Vec3::new(-0.5 * ts.length(), 1.1, -0.25);
    // Two degrees nose down, so one corner of the tank always lands first.
    let place = |p: Vec3| Vec3::new(p.x, p.y + 0.035 * p.x + 0.15, p.z);
    for i in 0..=ts.bays {
        let m = ts.node_mass + if i == 0 || i == ts.bays { s.ends / 4.0 } else { 0.0 };
        for j in 0..4 {
            w.add_node(place(truss::corner(&ts, i, j) + lift), 1.0 / m, 0.05);
        }
    }
    let mut tank: Vec<u32> = (5..=7).flat_map(|i| [4 * i, 4 * i + 3]).collect();
    for i in 5..=7u32 {
        for j in [0, 3] {
            let p = truss::corner(&ts, i, j) + lift;
            let (x, z) = (p.x + 0.35 * (i as Real - 6.0), p.z + if j == 0 { -0.35 } else { 0.35 });
            tank.push(w.add_node(place(Vec3::new(x, 0.1, z)), 1.0 / ts.node_mass, 0.05).index);
        }
    }
    let mut beams = truss::members(&ts);
    for k in 0..tank.len() {
        for l in k + 1..tank.len() {
            let (a, b) = (tank[k], tank[l]);
            let far = (w.pos[a as usize] - w.pos[b as usize]).length();
            if far < 1.5 && !beams.contains(&(a, b)) && !beams.contains(&(b, a)) {
                beams.push((a, b));
            }
        }
    }
    for (a, b) in beams {
        let rest = (w.pos[b as usize] - w.pos[a as usize]).length();
        w.add_beam(a, b, BeamSpec { rest, compliance: rest / ts.ea, damping: ts.damping, yield_strain: 200e6 / 7e9, break_strain: 0.1 });
    }
    let dry: Vec<Real> = w.inv_mass.iter().map(|m| 1.0 / m).collect();
    let t = w.add_tank(60.0, 0.0).expect("tank");
    let shares: Vec<(u32, Real)> = tank.iter().map(|&n| (n, 1.0 / tank.len() as Real)).collect();
    assert!(w.add_tank_nodes(t, &shares) && w.set_fuel(t, s.fuel));
    assert!(w.set_tank_explosive(t, 0.2, 10.0, 20.0, 40.0, 20.0, 0.5));
    for v in &mut w.vel {
        *v = Vec3::new(0.0, -s.drop, 0.0);
    }
    let rho = if s.air { 1.225 } else { 0.0 };
    let mut c = vec![
        cmd(CMD_SET_AIR, 0, 0, &[rho, 8500.0, 0.0, 0.0, 0.0, 340.0]),
        cmd(CMD_SET_HEAT, 1, 0, &[288.0, if s.air { 288.0 } else { 3.0 }, 10.0, 0.85, 288.0]),
        cmd(CMD_SET_HEAT_MATERIAL, 0, 0, &[170.0]),
    ];
    c.extend(ALUMINIUM.iter().map(|&(t, v)| cmd(CMD_ADD_HEAT_POINT, 0, 0, &[t, v])));
    c.extend(dry.iter().enumerate().map(|(i, m)| cmd(CMD_SET_NODE_HEAT, i as u32, 0, &[m * 900.0, 0.1])));
    c.extend((0..w.beam_a.len() as u32).map(|k| cmd(CMD_SET_BEAM_HEAT, k, 0, &[1e-4])));
    if s.tagged {
        c.extend(tag(t, s));
    }
    apply(&mut w, &c);
    w
}

/// Whether a chain of whole beams still joins nodes `a` and `b`.
fn joined(w: &World, a: usize, b: usize) -> bool {
    let mut seen = vec![false; w.pos.len()];
    let mut todo = vec![a];
    while let Some(n) = todo.pop() {
        if std::mem::replace(&mut seen[n], true) {
            continue;
        }
        for k in 0..w.beam_a.len() {
            if w.beam_flags[k] & (BEAM_ALIVE | BEAM_BROKEN) == BEAM_ALIVE {
                let (i, j) = (w.beam_a[k] as usize, w.beam_b[k] as usize);
                if i == n { todo.push(j) } else if j == n { todo.push(i) }
            }
        }
    }
    seen[b]
}

/// What happened. Times are seconds from the drop.
#[derive(Debug, Default)]
struct Story {
    leaked: Option<Real>,
    lit: Option<Real>,
    out: Option<Real>,
    broke: Option<Real>,
    in_two: Option<Real>,
    burst: Option<Real>,
    broken: usize,
    upright: Real,
    hottest: Real,
    wall: Real,
    fuel: Real,
    burned: Real,
    hash: u64,
}

fn run_world(mut w: World, seconds: u32) -> Story {
    let mut s = Story::default();
    for n in 0..seconds * 60 {
        step(&mut w);
        let now = (n + 1) as Real / 60.0;
        let mut breaks = 0;
        for e in &w.events {
            assert!(e.step == w.step_count);
            match e.kind {
                EVENT_TANK_LEAK => assert!(s.leaked.replace(now).is_none(), "one leak a tank"),
                EVENT_TANK_LIT => s.lit = Some(now),
                EVENT_TANK_FIRE_OUT => s.out = Some(now),
                EVENT_TANK_RUPTURED => s.burst = Some(now),
                EVENT_BREAK => breaks += 1,
                _ => {}
            }
        }
        s.broken += breaks;
        if breaks > 0 {
            s.broke.get_or_insert(now);
            if s.in_two.is_none() && !joined(&w, 0, 48) {
                s.in_two = Some(now);
            }
        }
        if n % 6 == 0 {
            s.hottest = w.heat.temp.iter().copied().fold(s.hottest, Real::max);
            s.wall = w.fuel.nodes[0].iter().map(|&i| w.temperature(i)).fold(s.wall, Real::max);
        }
    }
    s.upright = (w.pos[25].y - w.pos[24].y) / 0.5;
    s.fuel = w.fuel.fuel[0];
    s.burned = w.fire.burned.first().copied().unwrap_or(0.0);
    s.hash = state_hash(&w);
    println!("{s:?}");
    s
}

fn run(s: Spec, seconds: u32) -> Story {
    run_world(craft(&s), seconds)
}

/// The same craft hit harder and harder: it holds, leaks, leaks and burns, then bursts.
#[test]
fn a_harder_hit_does_more() {
    let hit = |drop| run(Spec { drop, ..S }, 10);
    let (held, leaked, burned, burst) = (hit(2.0), hit(3.5), hit(5.0), hit(12.0));
    assert!(held.leaked.is_none() && held.fuel == S.fuel);
    assert!(leaked.leaked.is_some() && leaked.lit.is_none() && leaked.fuel < S.fuel);
    assert!(burned.lit.is_some() && burned.burst.is_none() && burned.hottest > 300.0);
    assert!(burst.burst.is_some() && burst.lit.is_none() && burst.fuel == 0.0);
}

#[test]
fn a_small_fire_runs_dry_and_the_craft_stands() {
    let s = run(Spec { fuel: 3.0, ..S }, 180);
    assert!(s.out.is_some() && s.fuel == 0.0 && s.hottest > 600.0);
    assert!((s.burned - 3.0).abs() < 1e-9, "burned {}", s.burned);
    assert!(s.in_two.is_none() && s.burst.is_none() && s.upright > 0.95);
}

/// More fuel and the back gives way under the ends' weight; the tank never bursts. Hot metal folds
/// before it parts, so this short truss sags onto the ground still joined; the rocket in
/// `test/heat-scenes.test.ts` comes in two. With no air the same leak leaves the craft standing, so
/// the fire did it.
#[test]
fn a_long_fire_breaks_the_crafts_back() {
    let s = run(S, 180);
    assert!(s.burst.is_none() && s.lit.unwrap() < 1.0);
    assert!(s.broke.unwrap() > 20.0 && s.broken > 20 && s.upright < 0.95);

    let v = run(Spec { air: false, ..S }, 180);
    assert!(v.leaked.is_some() && v.lit.is_none() && v.burned == 0.0);
    assert!(v.broken == 0 && v.upright > 0.95 && v.hottest <= 288.0 + 1e-9);
}

#[test]
fn own_oxidiser_burns_in_vacuum() {
    let s = run(Spec { air: false, own_oxidiser: true, ..S }, 10);
    assert!(s.lit.is_some() && s.burned > 0.0 && s.hottest > 300.0);
}

/// A hot wall bursts the tank, and more fuel behind the wall delays it.
#[test]
fn a_fuller_tank_takes_longer_to_cook_off() {
    let t = |fuel| {
        let s = run(Spec { fuel, ends: 20.0, cook_off: 600.0, ..S }, 120);
        assert!(s.fuel == 0.0);
        s.burst.expect("cooks off")
    };
    assert!(t(6.0) + 5.0 < t(12.0));
}

/// Tagging changes nothing that moves until a tank leaks, and a fire repeats exactly.
#[test]
fn an_unhurt_craft_moves_as_before_and_fires_repeat() {
    let quiet = Spec { drop: 2.0, ..S };
    let (mut with, mut without) = (craft(&quiet), craft(&Spec { tagged: false, ..quiet }));
    for _ in 0..600 {
        step(&mut with);
        step(&mut without);
    }
    assert!(with.pos == without.pos && with.vel == without.vel);
    assert!(!without.fire.ever && without.fire.spec.is_empty());
    assert_ne!(state_hash(&with), state_hash(&without), "a tag is state");
    assert_eq!(run(S, 90).hash, run(S, 90).hash);
}

/// Saved while burning and loaded, it goes on to the same hash.
#[test]
fn a_fire_survives_a_save() {
    let mut w = craft(&S);
    for _ in 0..600 {
        step(&mut w);
    }
    assert!(w.fire.lit[0]);
    let mut back = World::load(&w.save()).expect("loads");
    for _ in 0..600 {
        step(&mut w);
        step(&mut back);
    }
    assert_eq!(state_hash(&w), state_hash(&back));
}

/// Fire and a passing storm are told apart (both were once command 99), run together and save together.
#[test]
fn a_fire_and_a_storm_share_a_world() {
    let mut w = craft(&S);
    apply(&mut w, &[cmd(CMD_SET_VORTEX, 1, 28000, &[-8.0, 0.0, 0.0, 30.0, 10.0, 2.0])]);
    assert!(w.weather.vortex.is_some() && w.fire.spec[0].is_some());
    for _ in 0..600 {
        step(&mut w);
    }
    assert!(w.fire.lit[0]);
    let mut back = World::load(&w.save()).expect("loads");
    for _ in 0..600 {
        step(&mut w);
        step(&mut back);
    }
    assert!(back.weather.vortex.is_some());
    assert_eq!(state_hash(&w), state_hash(&back));
}

/// A parked craft wakes to leak, then sleeps again once its tank is dry.
#[test]
fn a_leak_wakes_a_parked_craft() {
    // Light ends: heavy ones sway on the belly tank for over a minute.
    let mut w = craft(&Spec { drop: 0.5, fuel: 1.0, ends: 20.0, ..S });
    apply(&mut w, &[cmd(CMD_SET_SLEEPING, 2, 0, &[])]);
    for _ in 0..1800 {
        step(&mut w);
    }
    assert!(w.node_flags[0] & NODE_PARKED != 0, "parks first");
    let before = w.fuel.fuel[0];
    apply(&mut w, &[cmd(CMD_LEAK_TANK, 0, NO_LEAK, &[0.0])]);
    step(&mut w);
    assert!(w.events.iter().any(|e| e.kind == EVENT_TANK_LEAK && e.index == 0));
    for _ in 0..60 {
        step(&mut w);
    }
    assert!(w.fuel.fuel[0] < before && w.node_flags[0] & NODE_PARKED == 0);
    for _ in 0..3600 {
        step(&mut w);
    }
    assert!(w.fuel.fuel[0] == 0.0 && w.node_flags[0] & NODE_PARKED != 0, "parks again");
}

/// A lit leak goes out under water. A hot wall and a running engine each light one with no spark.
#[test]
fn water_puts_it_out_and_heat_or_an_engine_lights_it() {
    let settled = || {
        let mut w = craft(&Spec { drop: 0.5, ..S });
        for _ in 0..120 {
            step(&mut w);
        }
        w
    };
    let leak = cmd(CMD_LEAK_TANK, 0, NO_LEAK, &[0.0]);
    let go = |w: &mut World| (0..12).for_each(|_| { step(w); });

    let mut w = settled();
    apply(&mut w, &[leak]);
    go(&mut w);
    assert!(!w.fire.lit[0], "nothing lit it");
    apply(&mut w, &[cmd(CMD_LEAK_TANK, 0, NO_LEAK, &[1.0])]);
    go(&mut w);
    assert!(w.fire.lit[0]);
    apply(&mut w, &[cmd(CMD_SET_WATER, 0, 0, &[5.0, 1000.0])]);
    go(&mut w);
    assert!(!w.fire.lit[0], "under water");

    let mut w = settled();
    let wall = w.fuel.nodes[0][0];
    apply(&mut w, &[leak, cmd(CMD_SET_TEMPERATURE, wall, 0, &[700.0])]);
    go(&mut w);
    assert!(w.fire.lit[0], "a hot wall");

    let mut w = settled();
    let t = w.add_thruster(20, 22, 1.0);
    w.thr_throttle[t as usize] = 1.0;
    apply(&mut w, &[leak]);
    go(&mut w);
    assert!(w.fire.lit[0], "an engine beside it");
}

#[test]
fn bad_commands_change_nothing() {
    let mut w = craft(&Spec { tagged: false, ..S });
    let h = state_hash(&w);
    let no = |w: &mut World, c: Command| {
        let mut out = Vec::new();
        apply_commands(w, &[c], &mut out);
        assert_eq!(out[0], REJECTED, "{c:?}");
    };
    let good = [3.0, 4.5, 0.06, 2e6, 500.0, 900.0];
    no(&mut w, cmd(CMD_SET_TANK_FIRE, 9, 1, &good));
    no(&mut w, cmd(CMD_SET_TANK_FIRE, 0, 2, &good));
    for k in 0..6 {
        let mut f = good;
        f[k] = Real::NAN;
        no(&mut w, cmd(CMD_SET_TANK_FIRE, 0, 1, &f));
    }
    no(&mut w, cmd(CMD_SET_TANK_FLAME, 0, 0, &[1.2, 1.1, 2000.0, 0.0]));
    no(&mut w, cmd(CMD_LEAK_TANK, 0, NO_LEAK, &[1.0]));
    assert_eq!(state_hash(&w), h);
    apply(&mut w, &tag(0, &S));
    no(&mut w, cmd(CMD_SET_TANK_FLAME, 0, 0, &[1.2, 1.1, 2000.0, 1.5]));
    no(&mut w, cmd(CMD_LEAK_TANK, 0, 0, &[1.0]));
}
