//! Phase 7.7: afloat and asleep. A sealed raft of four pontoon tanks, each its own segment, in
//! still water and in the reference waves, with sleeping on. Afloat counts as grounded
//! (`sleep.rs`, phase 7.7), buoyancy and water drag come through the environment channel, so
//! the raft sleeps as one body and rides the waves rigid. Numbers print with `--nocapture`.

use beam_core::aero::AERO_STATION;
use beam_core::command::*;
use beam_core::event::{EVENT_SLEEP, EVENT_WAKE};
use beam_core::maths::TAU;
use beam_core::real::{Real, Vec3};
use beam_core::sim::step;
use beam_core::sleep::{SwitchCheck, WAKE_ESTIMATE, WAKE_NEIGHBOUR};
use beam_core::world::{BeamSpec, World};

const RHO: Real = 1025.0;
const NONE: u32 = u32::MAX;
const LENGTHS: [Real; 4] = [20.0, 35.0, 60.0, 100.0];
const DIRS: [Real; 4] = [0.0, 0.7, 1.9, 3.0];
/// Summed `Q k A` of the waves the raft rides: a third of the refusal limit (0.9); the 100 m
/// wave is 1.19 m high, the 20 m one 0.24 m.
const SEA: Real = 0.3;

fn rec(kind: u32, a: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b: 0, reserved: 0, f }
}

fn apply(w: &mut World, cmds: &[Command]) {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    assert!(r.iter().all(|&x| x != REJECTED), "refused: {r:?}");
}

/// Water at level 0, still or with the four reference waves summing to `sum`.
fn sea(sum: Real) -> World {
    let mut w = World::new();
    let mut cmds = vec![rec(CMD_SET_WATER, 0, [0.0, RHO, 0.0, 0.0, 0.0, 0.0])];
    if sum > 0.0 {
        for i in 0..4 {
            let k = TAU / LENGTHS[i];
            cmds.push(rec(CMD_ADD_WAVE, 0, [DIRS[i].cos(), DIRS[i].sin(), LENGTHS[i], sum / 4.0 / k, 1.0, 0.0]));
        }
    }
    apply(&mut w, &cmds);
    w
}

/// Pontoon: a regular 8-gon prism, circumradius 1 m, 1.2 m high, sealed, 1000 kg, a beam between
/// every pair of its nodes and one water-drag body station.
const N: usize = 8;
const R: Real = 1.0;
const H: Real = 1.2;
const MASS: Real = 1000.0;
/// Every beam yields at this strain, at `EA = 2e8 N`: 4e5 N a beam. Chosen so the raft's seams
/// read a few percent of yield in the waves, not zero (a reading of zero cannot wake anything).
const YIELD: Real = 1e-4;

struct Raft {
    tanks: Vec<Vec<u32>>,
}

/// Four pontoons at `(±2.5, ±2.5)`, bottoms at `y0`, joined into a tree (0 the root, 1 and 2
/// its children along x and z, 3 the child of 1) by a beam between every pair of nodes across
/// each seam. Sleeping on.
fn raft(w: &mut World, y0: Real) -> Raft {
    let centres = [(-2.5, -2.5), (2.5, -2.5), (-2.5, 2.5), (2.5, 2.5)];
    let parents = [NONE, 0, 0, 1];
    let spec = |rest: Real| BeamSpec { rest, compliance: rest / 2e8, damping: 5000.0, yield_strain: YIELD, break_strain: 1.0 };
    let m = MASS / (2 * N) as Real;
    let a_wp = 0.5 * N as Real * R * R * (TAU / N as Real).sin();
    let mut tanks: Vec<Vec<u32>> = Vec::new();
    for (k, &(cx, cz)) in centres.iter().enumerate() {
        let pos = |ring: usize, j: usize| {
            let a = TAU * j as Real / N as Real;
            Vec3::new(cx + R * a.cos(), y0 + H * ring as Real, cz + R * a.sin())
        };
        let bottom: Vec<u32> = (0..N).map(|j| w.add_node(pos(0, j), 1.0 / m, 0.1).index).collect();
        let top: Vec<u32> = (0..N).map(|j| w.add_node(pos(1, j), 1.0 / m, 0.1).index).collect();
        let comp = w.add_compartment(a_wp * H).unwrap();
        for j in 0..N {
            let j2 = (j + 1) % N;
            w.add_hull_tri(bottom[j], top[j], top[j2], comp).unwrap();
            w.add_hull_tri(bottom[j], top[j2], bottom[j2], comp).unwrap();
        }
        for j in 1..N - 1 {
            w.add_hull_tri(bottom[0], bottom[j], bottom[j + 1], comp).unwrap();
            w.add_hull_tri(top[0], top[j + 1], top[j], comp).unwrap();
        }
        let all: Vec<u32> = bottom.iter().chain(top.iter()).copied().collect();
        for i in 0..all.len() {
            for j in i + 1..all.len() {
                let rest = (w.pos[all[j] as usize] - w.pos[all[i] as usize]).length();
                w.add_beam(all[i], all[j], spec(rest));
            }
        }
        let e = w.add_aero_element(AERO_STATION, [a_wp, 0.8, 0.0, 2.0 * R * H, 0.0, 0.0]).unwrap();
        for &i in &all {
            assert!(w.add_aero_node(e, i, 1.0));
        }
        assert!(w.set_aero_frame(e, [bottom[0], top[0], NONE, NONE]));
        let s = w.add_segment(parents[k], 0, 0.01, 1e-5).unwrap();
        assert_eq!(s, k as u32);
        for &i in &all {
            assert!(w.assign_node_segment(i, s));
        }
        if parents[k] != NONE {
            let other: Vec<u32> = tanks[parents[k] as usize].clone();
            for &i in &all {
                for &j in &other {
                    let rest = (w.pos[j as usize] - w.pos[i as usize]).length();
                    w.add_beam(i, j, spec(rest));
                }
            }
        }
        tanks.push(all);
    }
    apply(w, &[rec(CMD_SET_SLEEPING, 1, [0.0; 6])]);
    Raft { tanks }
}

/// Still-water draft of a pontoon: `m / (ρ A_wp)`.
fn draft() -> Real {
    let a_wp = 0.5 * N as Real * R * R * (TAU / N as Real).sin();
    MASS / (RHO * a_wp)
}

fn mean(w: &World, nodes: &[u32]) -> Vec3 {
    let mut p = Vec3::ZERO;
    for &i in nodes {
        p = p + w.pos[i as usize];
    }
    p / nodes.len() as Real
}

/// Heave (mean height of the four tank centres), roll (about x, from the z pair) and pitch
/// (about z, from the x pair), radians.
fn attitude(w: &World, r: &Raft) -> (Real, Real, Real) {
    let c: Vec<Vec3> = r.tanks.iter().map(|t| mean(w, t)).collect();
    let heave = (c[0].y + c[1].y + c[2].y + c[3].y) / 4.0;
    let roll = ((c[2].y + c[3].y) - (c[0].y + c[1].y)) / 2.0 / 5.0;
    let pitch = ((c[1].y + c[3].y) - (c[0].y + c[2].y)) / 2.0 / 5.0;
    (heave, roll.atan(), pitch.atan())
}

fn close(what: &str, a: Vec3, b: Vec3, tol: Real) {
    let d = (a - b).length();
    assert!(d <= tol, "{what}: {a:?} vs {b:?}, off by {d:e} (allowed {tol:e})");
}

/// Momentum and spin across a switch to 1e-12 of the raft's scale (4 t at up to 10 m/s, 10 m
/// from the origin, so 4e4 kg m/s and 4e5 kg m^2/s); energy never up on a sleep, unchanged on a
/// wake (to 1e-12 of 2e5 J).
fn check_switch(c: &SwitchCheck, step: u32) {
    let (p, l, e) = (4e4, 4e5, 2e5);
    close(&format!("step {step}: momentum"), c.momentum_before, c.momentum_after, 1e-12 * p);
    close(&format!("step {step}: spin"), c.spin_before, c.spin_after, 1e-12 * l);
    let de = c.energy_after - c.energy_before;
    if c.kind == 2.0 {
        assert!(de <= 1e-12 * e, "step {step}: a sleep added {de:e} J");
    } else {
        assert!(de.abs() <= 1e-12 * e, "step {step}: a wake changed the energy by {de:e} J");
    }
}

/// What one run saw.
#[derive(Default)]
struct Log {
    /// Per step: heave, roll, pitch.
    track: Vec<(Real, Real, Real)>,
    /// (step, segment) of each sleep and each wake with its reason.
    sleeps: Vec<(u32, u32)>,
    wakes: Vec<(u32, u32, u32)>,
    /// Steps on which all four segments were asleep in one body.
    one_body: u32,
    switches: u32,
    max_reading: Real,
    /// Largest reading of a segment while asleep.
    max_asleep: Real,
}

fn run(w: &mut World, r: &Raft, steps: u32, sleeping: bool) -> Log {
    if !sleeping {
        apply(w, &[rec(CMD_SET_SLEEPING, 0, [0.0; 6])]);
    }
    let mut log = Log::default();
    for s in 0..steps {
        w.events.clear();
        step(w);
        for c in &w.sleep.checks {
            check_switch(c, s);
            log.switches += 1;
        }
        for e in &w.events {
            if e.kind == EVENT_SLEEP {
                log.sleeps.push((s, e.index));
            }
            if e.kind == EVENT_WAKE {
                log.wakes.push((s, e.index, e.value as u32));
            }
        }
        if sleeping {
            for (k, &x) in w.sleep.ratio.iter().enumerate() {
                log.max_reading = log.max_reading.max(x);
                if w.sleep.asleep[k] == 1 {
                    log.max_asleep = log.max_asleep.max(x);
                }
            }
            let b = w.segment_body(0);
            if w.body_count() == 1 && (0..4).all(|k| w.segment_body(k) == b && w.sleep.asleep[k as usize] == 1) {
                log.one_body += 1;
            }
        }
        log.track.push(attitude(w, r));
    }
    log
}

/// Afloat in still water, released at its draft: it goes to sleep as one body, stays asleep to
/// the end and nothing wakes it.
#[test]
fn a_sealed_raft_in_still_water_sleeps_and_stays_asleep() {
    let mut w = sea(0.0);
    let r = raft(&mut w, -draft());
    let log = run(&mut w, &r, 1200, true);
    println!("still: sleeps {:?}, wakes {:?}, one body for {} of 1200 steps, max reading {:.4}", log.sleeps, log.wakes, log.one_body, log.max_reading);
    assert!(log.wakes.is_empty(), "nothing wakes a raft at rest: {:?}", log.wakes);
    assert_eq!(log.sleeps.len(), 4, "each pontoon sleeps once");
    let last = log.sleeps.iter().map(|x| x.0).max().unwrap();
    assert!(last < 200, "asleep within 200 steps, last at {last}");
    assert_eq!(log.one_body, 1200 - last, "one body from the sleep to the end");
    let (heave, roll, pitch) = *log.track.last().unwrap();
    let rest = -draft() + H / 2.0;
    println!("still: heave {heave:.5} (rest {rest:.5}), roll {roll:e}, pitch {pitch:e}");
    assert!((heave - rest).abs() < 0.01, "floats at its draft: {heave} vs {rest}");
    assert!(log.switches >= 1);
}

/// Statistics of a track from `from` on: mean and RMS of `(heave, roll)`, and RMS difference
/// against another track.
fn rms_diff(a: &[(Real, Real, Real)], b: &[(Real, Real, Real)], from: usize) -> (Real, Real, Real, Real) {
    let (mut dh, mut dr, mut sh, mut sr) = (0.0, 0.0, 0.0, 0.0);
    let n = (a.len() - from) as Real;
    let mh = b[from..].iter().map(|x| x.0).sum::<Real>() / n;
    for i in from..a.len() {
        dh += (a[i].0 - b[i].0).powi(2);
        dr += (a[i].1 - b[i].1).powi(2);
        sh += (b[i].0 - mh).powi(2);
        sr += b[i].1.powi(2);
    }
    ((dh / n).sqrt(), (dr / n).sqrt(), (sh / n).sqrt(), (sr / n).sqrt())
}

/// In the reference waves the raft sleeps as one body and rides them: its heave and roll track
/// the live run's. Buoyancy never trips the jump trigger, nor a contact trigger.
#[test]
fn a_raft_in_the_reference_waves_sleeps_as_one_body_and_rides_them() {
    let steps = 3600;
    let mut live = sea(SEA);
    let rl = raft(&mut live, -draft());
    let ll = run(&mut live, &rl, steps, false);
    let mut w = sea(SEA);
    let r = raft(&mut w, -draft());
    let log = run(&mut w, &r, steps, true);
    let first = log.sleeps.iter().map(|x| x.0).min().unwrap_or(u32::MAX);
    println!("waves: sleeps {:?}", log.sleeps);
    println!("waves: wakes {:?}", log.wakes);
    println!("waves: one body for {} of {steps} steps (first sleep at {first}), max reading {:.4} (asleep {:.4})", log.one_body, log.max_reading, log.max_asleep);
    let (dh, dr, sh, sr) = rms_diff(&log.track, &ll.track, 600);
    println!("waves: heave rms {sh:.4} m, roll rms {sr:.5} rad (live); asleep vs live: heave {dh:.4} m, roll {dr:.5} rad");
    assert!(log.wakes.is_empty(), "nothing wakes it: {:?}", log.wakes);
    assert_eq!(log.sleeps.len(), 4, "each pontoon sleeps once");
    let last = log.sleeps.iter().map(|x| x.0).max().unwrap();
    assert!(last < 600, "asleep within 10 s, last at {last}");
    assert_eq!(log.one_body, steps - last, "one body from the sleep to the end");
    // It rides them: the live raft heaves about 1 m RMS and rolls about 0.06 rad RMS here.
    // Bands: heave within 1 cm RMS, roll within 1 mrad RMS of the live run, from 10 s on.
    assert!(sh > 0.5 && sr > 0.02, "the waves move the raft: heave {sh}, roll {sr}");
    assert!(dh < 0.01, "heave off the live run by {dh} m RMS");
    assert!(dr < 0.001, "roll off the live run by {dr} rad RMS");
}

/// Turns every node of the raft by `angle` about the x axis through its centre (rest lengths
/// are unchanged by a rigid turn).
fn tilt(w: &mut World, r: &Raft, angle: Real) {
    let all: Vec<u32> = r.tanks.iter().flatten().copied().collect();
    let c = mean(w, &all);
    let (sn, cs) = (angle.sin(), angle.cos());
    for &i in &all {
        let d = w.pos[i as usize] - c;
        w.pos[i as usize] = c + Vec3::new(d.x, d.y * cs - d.z * sn, d.y * sn + d.z * cs);
    }
}

/// Sleeping in free fall (in vacuum, so never in flight) and splashing down at about 15 m/s,
/// tilted 15 degrees: water is no contact and buoyancy no host force, so no trigger fires and
/// the only way the entry can wake it is the estimate, at most once a pontoon; it ends asleep
/// afloat at its draft. The raft's seams (256 beams each) read 3% of yield at the splash, so
/// here the estimate rightly leaves it asleep; the hopper test (`test/afloat.test.ts`) is the
/// one that wakes on entry.
#[test]
fn a_raft_asleep_in_free_fall_splashes_down_without_a_trigger_and_ends_asleep_afloat() {
    let mut w = sea(0.0);
    apply(&mut w, &[rec(CMD_SET_AIR, 0, [0.0, 8000.0, 0.0, 0.0, 0.0, 340.0])]);
    let r = raft(&mut w, 12.0);
    tilt(&mut w, &r, 15.0 * TAU / 360.0);
    let log = run(&mut w, &r, 1800, true);
    println!("vacuum splash: sleeps {:?}, wakes {:?}, max reading asleep {:.4}", log.sleeps, log.wakes, log.max_asleep);
    let fell_asleep = log.sleeps.iter().filter(|x| x.0 < 90).count();
    assert_eq!(fell_asleep, 4, "asleep in free fall before the water");
    for &(s, k, why) in &log.wakes {
        assert!(why == WAKE_ESTIMATE || why == WAKE_NEIGHBOUR, "step {s}: segment {k} woken by trigger {why}");
    }
    for k in 0..4 {
        let n = log.wakes.iter().filter(|x| x.1 == k).count();
        assert!(n <= 1, "segment {k} woke {n} times");
    }
    assert!(w.sleep.asleep.iter().all(|&a| a == 1), "asleep at the end");
    assert!(w.sleep.afloat.iter().all(|&a| a == 1), "afloat at the end");
    let (heave, _, _) = *log.track.last().unwrap();
    assert!((heave - (-draft() + H / 2.0)).abs() < 0.01, "afloat at its draft: {heave}");
}

/// Falling through air from 12 m it is in flight (latched, all live, nothing asleep to wake);
/// entering the water clears the latch, nothing trips a trigger, and it sleeps afloat once calm.
#[test]
fn a_raft_falling_in_flight_clears_the_latch_in_the_water_and_sleeps_afloat() {
    let mut w = sea(0.0);
    let r = raft(&mut w, 12.0);
    let mut flew = false;
    let mut log = Log::default();
    for s in 0..1800u32 {
        let one = run(&mut w, &r, 1, true);
        flew |= w.sleep.flying.iter().all(|&f| f == 1);
        log.sleeps.extend(one.sleeps.iter().map(|x| (s, x.1)));
        log.wakes.extend(one.wakes.iter().map(|x| (s, x.1, x.2)));
        if s == 1799 {
            assert!(w.sleep.flying.iter().all(|&f| f == 0), "the latch is clear afloat");
            assert!(w.sleep.afloat.iter().all(|&f| f == 1), "afloat");
        }
    }
    println!("air splash: flew {flew}, sleeps {:?}, wakes {:?}", log.sleeps, log.wakes);
    assert!(flew, "in flight on the way down");
    assert!(log.wakes.is_empty(), "nothing was asleep to wake and no trigger fired: {:?}", log.wakes);
    assert_eq!(log.sleeps.len(), 4, "each pontoon sleeps once, afloat");
    let (heave, _, _) = attitude(&w, &r);
    assert!((heave - (-draft() + H / 2.0)).abs() < 0.01, "afloat at its draft: {heave}");
}

