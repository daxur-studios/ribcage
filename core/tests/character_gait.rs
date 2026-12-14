//! Characters (plan 028, phase 28.2): a human and a robot built of a torso, two thighs and two
//! shins on hinges walk where they are told, turn, climb, stop and send footsteps.

#[path = "support/walker.rs"]
mod walker_support;

use beam_core::real::{Real, Vec3};
use beam_core::sim::step;
use beam_core::terrain::Terrain;
use beam_core::world::World;
use walker_support::*;

use beam_core::event::{EVENT_CHARACTER_FELL, EVENT_CHARACTER_STUCK, EVENT_FOOTSTEP};
use beam_core::sim::state_hash;

const STYLES: [(&str, Style); 2] = [("human", HUMAN), ("robot", ROBOT)];

/// A world with a ramp: flat to `z = 2`, then rising at 15 degrees, one metre cells.
fn ramp_world() -> World {
    let (nx, nz) = (20u32, 80u32);
    let mut t = Terrain::flat(nx, nz, -10.0, -4.0, 1.0, 0.8);
    let slope = (15.0 as Real).to_radians().tan();
    for j in 0..nz {
        let z = -4.0 + j as Real;
        let h = (z - 2.0).max(0.0) * slope;
        for i in 0..nx {
            t.heights[(i + j * nx) as usize] = h;
        }
    }
    let mut w = World::new();
    w.terrain = Some(t);
    w
}

fn settle(w: &mut World) {
    for _ in 0..120 {
        step(w);
    }
}

/// Heading that steers back onto the x = 0 line while going along +z.
fn steer(c: Vec3) -> Vec3 {
    Vec3::new((-0.3 * c.x).clamp(-0.4, 0.4), 0.0, 1.0)
}

fn fell(w: &World) -> usize {
    w.events.iter().filter(|e| e.kind == EVENT_CHARACTER_FELL).count()
}

#[test]
fn walks_twenty_metres_on_the_line() {
    for (name, s) in STYLES {
        let mut w = flat_world();
        let k = walker(&mut w, Vec3::ZERO, s);
        settle(&mut w);
        let mut falls = 0;
        let mut steps = 0;
        while centre(&w, &k).z < 20.0 && steps < 60 * 40 {
            if steps % 10 == 0 {
                w.set_character_move(k.ch, steer(centre(&w, &k)), 1.2);
            }
            step(&mut w);
            falls += fell(&w);
            steps += 1;
        }
        let c = centre(&w, &k);
        println!("{name}: z {:.2} x {:.2} after {:.1} s", c.z, c.x, steps as f32 / 60.0);
        assert_eq!(falls, 0, "{name} fell");
        assert!(c.z >= 20.0, "{name} did not reach 20 m in 40 s");
        assert!(c.x.abs() < 1.0, "{name} ended {:.2} m off the line", c.x);
    }
}

#[test]
fn turns_ninety_degrees_and_settles() {
    for (name, s) in STYLES {
        let mut w = flat_world();
        let k = walker(&mut w, Vec3::ZERO, s);
        settle(&mut w);
        w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
        for _ in 0..300 {
            step(&mut w);
        }
        w.set_character_move(k.ch, Vec3::new(1.0, 0.0, 0.0), 1.2);
        for _ in 0..180 {
            step(&mut w);
        }
        let a = centre(&w, &k);
        for _ in 0..120 {
            step(&mut w);
        }
        let b = centre(&w, &k);
        let d = b - a;
        let ang = d.z.atan2(d.x).to_degrees();
        println!("{name}: after the turn the track runs {ang:.1} deg from +x, {:.2} m", (d.x * d.x + d.z * d.z).sqrt());
        assert!(ang.abs() < 20.0, "{name} still heads {ang:.1} deg off +x 3 s after the turn");
        assert_eq!(w.chars[0].state, 0, "{name} fell in the turn");
    }
}

#[test]
fn climbs_a_fifteen_degree_slope() {
    for (name, s) in STYLES {
        let mut w = ramp_world();
        let k = walker(&mut w, Vec3::ZERO, s);
        settle(&mut w);
        let y0 = centre(&w, &k).y;
        let mut steps = 0;
        while centre(&w, &k).z < 11.7 && steps < 60 * 120 {
            if steps % 300 == 0 {
                let c = centre(&w, &k);
                println!("{name} t={} z={:.2} y={:.2} x={:.2} st={}", steps / 60, c.z, c.y, c.x, w.chars[0].state);
            }
            if steps % 10 == 0 {
                w.set_character_move(k.ch, steer(centre(&w, &k)), 1.2);
            }
            step(&mut w);
            steps += 1;
        }
        let c = centre(&w, &k);
        println!("{name}: slope z {:.2} rose {:.2} in {:.1} s", c.z, c.y - y0, steps as f32 / 60.0);
        assert!(c.z >= 11.7, "{name} stalled on the slope at z {:.2}", c.z);
        assert!(c.y - y0 > 2.4, "{name} rose only {:.2} m", c.y - y0);
        assert_eq!(w.chars[0].state, 0, "{name} fell on the slope");
    }
}

#[test]
fn stops_within_a_metre_and_stands_still() {
    for (name, s) in STYLES {
        let mut w = flat_world();
        let k = walker(&mut w, Vec3::ZERO, s);
        settle(&mut w);
        w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
        for _ in 0..300 {
            step(&mut w);
        }
        w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 0.0);
        let a = centre(&w, &k);
        for _ in 0..180 {
            step(&mut w);
        }
        let b = centre(&w, &k);
        for _ in 0..180 {
            step(&mut w);
        }
        let c = centre(&w, &k);
        println!("{name}: stopped {:.2} m on, then drifted {:.3} m", (b - a).length(), (c - b).length());
        assert!((b - a).length() < 1.0, "{name} slid {:.2} m", (b - a).length());
        assert!((c - b).length() < 0.05, "{name} kept moving {:.3} m", (c - b).length());
        assert_eq!(w.chars[0].state, 0);
    }
}

#[test]
fn footsteps_alternate_left_and_right() {
    for (name, s) in STYLES {
        let mut w = flat_world();
        let k = walker(&mut w, Vec3::ZERO, s);
        settle(&mut w);
        w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
        let mut legs = Vec::new();
        for _ in 0..600 {
            step(&mut w);
            for e in w.events.iter().filter(|e| e.kind == EVENT_FOOTSTEP) {
                legs.push(e.value as u32);
            }
        }
        println!("{name}: {} footsteps", legs.len());
        assert!(legs.len() >= 8, "{name} made {} footsteps in 10 s", legs.len());
        for p in legs.windows(2) {
            assert_ne!(p[0], p[1], "{name} stepped twice with the same leg: {legs:?}");
        }
    }
}

#[test]
fn walker_at_a_wall_reports_stuck() {
    let (nx, nz) = (20u32, 40u32);
    let mut t = Terrain::flat(nx, nz, -10.0, -4.0, 1.0, 0.8);
    for j in 0..nz {
        for i in 0..nx {
            t.heights[(i + j * nx) as usize] = if -4.0 + j as Real >= 4.0 { 3.0 } else { 0.0 };
        }
    }
    let mut w = World::new();
    w.terrain = Some(t);
    let k = walker(&mut w, Vec3::ZERO, HUMAN);
    settle(&mut w);
    w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
    let mut stuck = 0;
    for _ in 0..900 {
        step(&mut w);
        stuck += w.events.iter().filter(|e| e.kind == EVENT_CHARACTER_STUCK).count();
    }
    println!("stuck events: {stuck}, z {:.2}", centre(&w, &k).z);
    assert!(stuck >= 1, "a walker at a wall for 15 s should report stuck");
}

#[test]
fn one_hash_on_every_thread_count() {
    let run = |threads: u32, mut w: World| -> u64 {
        w.threads = threads;
        let a = walker(&mut w, Vec3::ZERO, HUMAN);
        let b = walker(&mut w, Vec3::new(6.0, 0.0, 0.0), ROBOT);
        for t in 0..900 {
            if t == 120 {
                w.set_character_move(a.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
                w.set_character_move(b.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
            }
            if t == 500 {
                w.set_character_move(a.ch, Vec3::new(1.0, 0.0, 0.0), 1.2);
                w.set_character_move(b.ch, Vec3::new(1.0, 0.0, 0.0), 0.0);
            }
            step(&mut w);
        }
        state_hash(&w)
    };
    for scene in [flat_world, ramp_world] {
        let one = run(1, scene());
        assert_eq!(run(1, scene()), one, "a repeat differs");
        assert_eq!(run(2, scene()), one);
        assert_eq!(run(8, scene()), one);
    }
}

/// Height noise in [0, 1) from a grid cell: fixed, so every run walks the same ground.
fn noise(i: u32, j: u32) -> Real {
    let mut x = i.wrapping_mul(374_761_393) ^ j.wrapping_mul(668_265_263);
    x = (x ^ (x >> 13)).wrapping_mul(1_274_126_177);
    ((x ^ (x >> 16)) % 1000) as Real / 1000.0
}

/// Flat to `z = 1`, then either lumps (`rocks` false: every 0.5 m, up to `high`) or scattered
/// rocks (about one 0.25 m cell in seventeen, half to all of `high`).
fn broken_world(high: Real, rocks: bool) -> World {
    let cell: Real = if rocks { 0.25 } else { 0.5 };
    let (nx, nz) = ((20.0 / cell) as u32, (60.0 / cell) as u32);
    let mut t = Terrain::flat(nx, nz, -10.0, -4.0, cell, 0.8);
    for j in 0..nz {
        for i in 0..nx {
            if -4.0 + j as Real * cell <= 1.0 {
                continue;
            }
            t.heights[(i + j * nx) as usize] = if !rocks {
                high * noise(i, j)
            } else if noise(i, j) > 0.94 {
                high * (0.5 + 0.5 * noise(j, i))
            } else {
                0.0
            };
        }
    }
    let mut w = World::new();
    w.terrain = Some(t);
    w
}

#[test]
fn crosses_rough_ground_and_rocks() {
    for (name, s) in STYLES {
        for (ground, high, rocks) in [("rough", 0.1, false), ("very rough", 0.18, false), ("rocks", 0.2, true)] {
            let mut w = broken_world(high, rocks);
            let k = walker(&mut w, Vec3::ZERO, s);
            settle(&mut w);
            let mut falls = 0;
            for i in 0..900 {
                if i % 10 == 0 {
                    w.set_character_move(k.ch, steer(centre(&w, &k)), 1.2);
                }
                step(&mut w);
                falls += fell(&w);
            }
            let z = centre(&w, &k).z;
            println!("{name} on {ground}: z {z:.2} after 15 s, {falls} falls");
            assert_eq!(falls, 0, "{name} fell on {ground}");
            assert!(z > 12.0, "{name} only reached z {z:.2} on {ground}");
        }
    }
}

/// Turns the torso over as the preview page's "Knock down" does, until it falls; then waits.
#[test]
fn knocked_over_gets_up_again() {
    for (name, s) in STYLES {
        for side in [Vec3::new(1.0, 0.0, 0.0), Vec3::new(-1.0, 0.0, 0.0), Vec3::new(0.0, 0.0, 1.0), Vec3::new(0.0, 0.0, -1.0)] {
            let mut w = flat_world();
            let k = walker(&mut w, Vec3::ZERO, s);
            settle(&mut w);
            let force = 1500.0 * s.torso_kg / 46.0;
            let mut down = false;
            for _ in 0..40 {
                for (i, &n) in k.torso.iter().enumerate() {
                    let sign: Real = if i & 2 != 0 { 1.0 } else { -1.0 };
                    w.add_force(n, side * (sign * force));
                }
                step(&mut w);
                if fell(&w) > 0 {
                    down = true;
                    break;
                }
            }
            let mut up = None;
            for i in 0..900 {
                step(&mut w);
                down |= fell(&w) > 0;
                if down && up.is_none() && w.chars[0].state == 0 {
                    up = Some(i);
                }
            }
            println!("{name} pushed ({}, {}): down {down}, up after {up:?} steps, state {}", side.x, side.z, w.chars[0].state);
            assert!(down, "{name} did not fall");
            assert_eq!(w.chars[0].state, 0, "{name} did not get up");
        }
    }
}

/// The head rides on top and the arms hang below the shoulders and swing while walking.
#[test]
fn head_stays_up_and_arms_swing() {
    for (name, s) in STYLES {
        let mut w = flat_world();
        let k = walker(&mut w, Vec3::ZERO, s);
        settle(&mut w);
        let head0 = w.pos[k.head as usize].y;
        assert!((head0 - HEAD_Y).abs() < 0.08, "{name} stands with its head at {head0:.2}");
        w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
        let (mut near, mut far) = (Real::MAX, Real::MIN);
        let mut highest: Real = 0.0;
        for _ in 0..900 {
            step(&mut w);
            let reach = w.pos[k.hands[0] as usize].z - centre(&w, &k).z;
            near = near.min(reach);
            far = far.max(reach);
            highest = highest.max(w.pos[k.hands[0] as usize].y);
        }
        println!("{name}: head {head0:.2}, hand swings {near:.2} to {far:.2} m, highest {highest:.2} m");
        assert!(far - near > 0.05, "{name}'s arm does not move");
        assert!(highest < SHOULDER_Y, "{name}'s hand flew over its shoulder");
    }
}
