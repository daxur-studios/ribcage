//! Plan 022, phase 22.3: fuelled tanks that burst or blast. A tagged tank crashing at the stated
//! speed (40 m/s) blasts and one at half that bursts, with the speeds between split by the
//! spread, the same on every replay; a slow one holds. A tank inside another's blast ruptures and
//! blasts from a later step (a chain); at most four act in a step, in tank order. A tank torn past
//! its share in flight ruptures, and blasts only if its mixing curve says so. `CMD_EXPLODE` sets
//! off a resting tank. Untagged tanks never fail; bad records are refused; a save with a rupture
//! waiting steps on to the same hashes.

use beam_core::command::*;
use beam_core::event::{EVENT_BREAK, EVENT_EXPLOSION, EVENT_TANK_RUPTURED};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::terrain::Terrain;
use beam_core::world::World;

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

fn apply_ok(w: &mut World, cmds: &[Command]) {
    let r = apply(w, cmds);
    assert!(!r.contains(&REJECTED), "a record was rejected: {r:?}");
}

/// Fuel per tank, kg, and the dry mass per node.
const FUEL: Real = 1000.0;
const DRY: Real = 50.0;
/// Kerolox's TNT equivalence and the defaults the host's propellant table sends.
const TNT: Real = 0.2;
const RUPTURE: Real = 10.0;
const MIX_LO: Real = 20.0;
const MIX_HI: Real = 40.0;
const SKIN: Real = 20.0;
const SHARE: Real = 0.3;

/// The tag with the defaults, or with a mixing curve of `lo`..`hi`.
fn tag_with(t: u32, lo: Real, hi: Real) -> Command {
    rec(CMD_SET_TANK_EXPLOSIVE, t, 1, [TNT, RUPTURE, lo, hi, SKIN, SHARE])
}

fn tag(t: u32) -> Command {
    tag_with(t, MIX_LO, MIX_HI)
}

fn explode(t: u32, mix: Real) -> Command {
    rec(CMD_EXPLODE, t, 0, [mix, 0.0, 0.0, 0.0, 0.0, 0.0])
}

fn flat_world() -> World {
    let mut w = World::new();
    w.terrain = Some(Terrain::flat(2, 2, -500.0, -500.0, 1000.0, 0.5));
    w
}

/// A 1 m cube of eight nodes with its bottom face at `base`, every pair joined (28 beams that
/// break at `break_strain`), holding one tank of `FUEL` kg shared equally. Returns the tank and
/// its first node.
fn tank_cube(w: &mut World, base: Vec3, break_strain: Real) -> (u32, u32) {
    tank_cube_c(w, base, break_strain, 1e-8)
}

/// The same with beams of `compliance`.
fn tank_cube_c(w: &mut World, base: Vec3, break_strain: Real, compliance: Real) -> (u32, u32) {
    let first = w.node_count();
    let m = DRY + FUEL / 8.0;
    let mut cmds = Vec::new();
    for k in 0..8 {
        let (x, y, z) = ((k & 1) as Real, ((k >> 1) & 1) as Real, ((k >> 2) & 1) as Real);
        cmds.push(rec(CMD_ADD_NODE, 0, 0, [base.x + x, base.y + y, base.z + z, 1.0 / m, 0.1, 0.0]));
    }
    for a in 0..8u32 {
        for b in a + 1..8u32 {
            let rest = (Vec3::new((a & 1) as Real, ((a >> 1) & 1) as Real, ((a >> 2) & 1) as Real)
                - Vec3::new((b & 1) as Real, ((b >> 1) & 1) as Real, ((b >> 2) & 1) as Real))
            .length();
            cmds.push(rec(CMD_ADD_BEAM, first + a, first + b, [rest, compliance, 5.0, break_strain * 0.5, break_strain, 0.0]));
        }
    }
    apply_ok(w, &cmds);
    let t = w.fuel.tank_count() as u32;
    apply_ok(w, &[rec(CMD_ADD_TANK, 0, 0, [FUEL, FUEL, 0.0, 0.0, 0.0, 0.0])]);
    let s = 1.0 / 8.0;
    for k in [0u32, 3, 6] {
        let mut f = [0.0; 6];
        let n = if k == 6 { 2 } else { 3 };
        for j in 0..n {
            f[2 * j] = (first + k + j as u32) as Real;
            f[2 * j + 1] = s;
        }
        apply_ok(w, &[rec(CMD_ADD_TANK, t, n as u32, f)]);
    }
    (t, first)
}

fn set_vel(w: &mut World, first: u32, v: Vec3) {
    for i in first..first + 8 {
        w.vel[i as usize] = v;
    }
}

/// The tank ruptures this step sent: `(tank, step, yield)`.
fn ruptures(w: &World) -> Vec<(u32, u64, Real)> {
    w.events.iter().filter(|e| e.kind == EVENT_TANK_RUPTURED).map(|e| (e.index, e.step, e.value)).collect()
}

/// Steps `n` times, gathering the ruptures and the state hash after each step.
fn run(w: &mut World, n: usize) -> (Vec<(u32, u64, Real)>, Vec<u64>) {
    let (mut out, mut hashes) = (Vec::new(), Vec::new());
    for _ in 0..n {
        step(w);
        out.extend(ruptures(w));
        hashes.push(state_hash(w));
    }
    (out, hashes)
}

const SPEEDS: [Real; 6] = [5.0, 20.0, 25.0, 30.0, 35.0, 40.0];

/// One world, one tank per crash speed, 80 m apart so no blast reaches another.
fn crash_world() -> World {
    let mut w = flat_world();
    for (k, &v) in SPEEDS.iter().enumerate() {
        let (t, first) = tank_cube(&mut w, Vec3::new(80.0 * k as Real, 0.3, 0.0), 0.5);
        apply_ok(&mut w, &[tag(t)]);
        set_vel(&mut w, first, Vec3::new(0.0, -v, 0.0));
    }
    w
}

#[test]
fn crash_speeds_burst_or_blast_the_same_on_every_replay() {
    let mut a = crash_world();
    let (got, hashes) = run(&mut a, 30);
    let by_tank = |t: u32| got.iter().find(|r| r.0 == t).copied();
    // 5 m/s is under the rupture speed: it holds, its fuel kept.
    assert!(by_tank(0).is_none(), "the 5 m/s tank ruptured: {got:?}");
    assert_eq!(a.fuel.fuel[0], FUEL);
    // Half the stated speed bursts: no yield. The stated speed blasts with all its fuel mixed.
    let half = by_tank(1).expect("the 20 m/s tank did not rupture");
    assert_eq!(half.2, 0.0, "the 20 m/s tank blasted");
    let full = by_tank(5).expect("the 40 m/s tank did not rupture");
    assert!((full.2 - FUEL * TNT).abs() < 1e-9, "the 40 m/s tank's yield is {}", full.2);
    // Every tank that ruptured lost its fuel; every tank above the rupture speed ruptured once.
    for t in 1..SPEEDS.len() as u32 {
        assert_eq!(got.iter().filter(|r| r.0 == t).count(), 1, "tank {t}: {got:?}");
        assert_eq!(a.fuel.fuel[t as usize], 0.0, "tank {t} kept fuel");
    }
    // Each blast in between yields fuel · tnt · its mixing share at most.
    for t in 2..5u32 {
        let r = by_tank(t).unwrap();
        let mix = ((SPEEDS[t as usize] - MIX_LO) / (MIX_HI - MIX_LO)).clamp(0.0, 1.0);
        assert!(r.2 == 0.0 || r.2 <= FUEL * TNT * mix + 1e-6, "tank {t}: {r:?}");
    }
    eprintln!("crash ruptures (tank, step, yield): {got:?}");
    // The same on a replay, step for step.
    let mut b = crash_world();
    let (got_b, hashes_b) = run(&mut b, 30);
    assert_eq!(got, got_b);
    assert_eq!(hashes, hashes_b);
}

#[test]
fn a_blast_sets_off_nearby_tanks_a_step_later() {
    // Three tanks in a row, 6 m apart, in the air with no ground (each 200 kg of TNT when
    // fully mixed): the first is set off, the next ruptures in its blast and blasts, and so on.
    let build = || {
        let mut w = World::new();
        for k in 0..3 {
            let (t, _) = tank_cube(&mut w, Vec3::new(6.0 * k as Real, 10.0, 0.0), 0.5);
            apply_ok(&mut w, &[tag(t)]);
        }
        apply_ok(&mut w, &[explode(0, 1.0)]);
        w
    };
    let mut w = build();
    let (got, hashes) = run(&mut w, 40);
    eprintln!("chain ruptures (tank, step, yield): {got:?}");
    let step_of = |t: u32| got.iter().find(|r| r.0 == t).map(|r| r.1).unwrap_or_else(|| panic!("tank {t} held: {got:?}"));
    assert_eq!(step_of(0), 1, "the set-off tank acts in the coming step");
    assert!(step_of(1) > step_of(0), "the chain did not wait a step");
    assert!(step_of(2) > step_of(0));
    for r in &got {
        assert!(r.2 > 0.0, "tank {} burst inside a blast at 6 m: {got:?}", r.0);
    }
    let mut again = build();
    assert_eq!((got, hashes), run(&mut again, 40));
}

#[test]
fn at_most_four_act_in_a_step_in_tank_order() {
    let mut w = World::new();
    for k in 0..6 {
        let (t, _) = tank_cube(&mut w, Vec3::new(50.0 * k as Real, 10.0, 0.0), 0.5);
        apply_ok(&mut w, &[tag(t)]);
    }
    // Set off in reverse order, all bursts so none sets off another.
    for t in (0..6).rev() {
        apply_ok(&mut w, &[explode(t, 0.0)]);
    }
    step(&mut w);
    let first: Vec<u32> = ruptures(&w).iter().map(|r| r.0).collect();
    assert_eq!(first, vec![0, 1, 2, 3]);
    assert!(!w.events.iter().any(|e| e.kind == EVENT_EXPLOSION), "a burst sent an explosion");
    step(&mut w);
    let second: Vec<u32> = ruptures(&w).iter().map(|r| r.0).collect();
    assert_eq!(second, vec![4, 5]);
    // A burst tank breaks every one of its own beams.
    for k in 0..w.beam_count() as usize {
        assert!(w.beam_flags[k] & beam_core::world::BEAM_BROKEN != 0, "beam {k} held");
    }
}

/// A tank in the air with soft beams, its top four nodes to be pulled up and bottom four down
/// hard enough to tear them; with `lo`..`hi` as its mixing curve.
fn torn(lo: Real, hi: Real) -> World {
    let mut w = World::new();
    let (t, _) = tank_cube_c(&mut w, Vec3::new(0.0, 10.0, 0.0), 0.05, 1e-6);
    apply_ok(&mut w, &[tag_with(t, lo, hi)]);
    w
}

fn pull(w: &mut World) {
    for i in 0..8u32 {
        let up = if (i >> 1) & 1 == 1 { 1.0 } else { -1.0 };
        apply_ok(w, &[rec(CMD_ADD_FORCE, i, 0, [0.0, up * 1.0e6, 0.0, 0.0, 0.0, 0.0])]);
    }
}

#[test]
fn a_tank_torn_in_flight_ruptures_and_blasts_only_if_its_mixing_says() {
    // A curve that starts far above any tear speed here never blasts; one that ends just above 0
    // always does.
    for (lo, hi, blasts) in [(1000.0, 2000.0, false), (0.0, 1e-3, true)] {
        let mut w = torn(lo, hi);
        let mut got = Vec::new();
        let mut broke = 0;
        for _ in 0..30 {
            // Pulled until it ruptures.
            if got.is_empty() {
                pull(&mut w);
            }
            step(&mut w);
            broke += w.events.iter().filter(|e| e.kind == EVENT_BREAK).count();
            got.extend(ruptures(&w));
        }
        assert!(broke > 0, "nothing tore");
        assert_eq!(got.len(), 1, "curve {lo}..{hi}: {got:?}");
        assert_eq!(got[0].2 > 0.0, blasts, "curve {lo}..{hi}: {got:?}");
    }
}

#[test]
fn explode_sets_off_a_resting_tank() {
    let mut w = flat_world();
    let (t, first) = tank_cube(&mut w, Vec3::new(0.0, 0.0, 0.0), 0.5);
    apply_ok(&mut w, &[tag(t)]);
    for _ in 0..60 {
        step(&mut w);
    }
    assert!(ruptures(&w).is_empty());
    let half = 0.5;
    apply_ok(&mut w, &[explode(t, half)]);
    step(&mut w);
    let r = ruptures(&w);
    assert_eq!(r.len(), 1);
    assert!((r[0].2 - FUEL * TNT * half).abs() < 1e-9, "yield {}", r[0].2);
    let boom = w.events.iter().position(|e| e.kind == EVENT_EXPLOSION).expect("no explosion event");
    let rupt = w.events.iter().position(|e| e.kind == EVENT_TANK_RUPTURED).unwrap();
    assert!(rupt < boom, "the rupture came after its explosion");
    assert_eq!(w.fuel.fuel[t as usize], 0.0);
    // The pieces fly.
    let fast = (first..first + 8).map(|i| w.vel[i as usize].length()).fold(0.0, Real::max);
    for _ in 0..3 {
        step(&mut w);
    }
    let later = (first..first + 8).map(|i| w.vel[i as usize].length()).fold(0.0, Real::max);
    assert!(fast.max(later) > 5.0, "the pieces did not move: {fast} {later}");
    // A tank gone cannot be set off or tagged again.
    assert!(apply(&mut w, &[explode(t, 1.0)]).contains(&REJECTED));
    assert!(apply(&mut w, &[tag(t)]).contains(&REJECTED));
}

#[test]
fn untagged_tanks_never_fail_and_bad_records_are_refused() {
    let mut w = flat_world();
    let (t, first) = tank_cube(&mut w, Vec3::new(0.0, 0.3, 0.0), 0.5);
    set_vel(&mut w, first, Vec3::new(0.0, -60.0, 0.0));
    let (got, _) = run(&mut w, 20);
    assert!(got.is_empty());
    assert!(!w.explode.ever);
    assert_eq!(w.fuel.fuel[t as usize], FUEL);
    // Set off an untagged tank, an unknown one, a share past 1; a bad tag.
    let bad = [
        explode(t, 1.0),
        explode(t + 1, 1.0),
        rec(CMD_SET_TANK_EXPLOSIVE, t + 1, 1, [TNT, RUPTURE, MIX_LO, MIX_HI, SKIN, SHARE]),
        rec(CMD_SET_TANK_EXPLOSIVE, t, 2, [TNT, RUPTURE, MIX_LO, MIX_HI, SKIN, SHARE]),
        rec(CMD_SET_TANK_EXPLOSIVE, t, 1, [-1.0, RUPTURE, MIX_LO, MIX_HI, SKIN, SHARE]),
        rec(CMD_SET_TANK_EXPLOSIVE, t, 1, [TNT, 0.0, MIX_LO, MIX_HI, SKIN, SHARE]),
        rec(CMD_SET_TANK_EXPLOSIVE, t, 1, [TNT, RUPTURE, MIX_HI, MIX_LO, SKIN, SHARE]),
        rec(CMD_SET_TANK_EXPLOSIVE, t, 1, [TNT, RUPTURE, MIX_LO, MIX_HI, 0.0, SHARE]),
        rec(CMD_SET_TANK_EXPLOSIVE, t, 1, [TNT, RUPTURE, MIX_LO, MIX_HI, SKIN, 1.5]),
        rec(CMD_SET_TANK_EXPLOSIVE, t, 1, [Real::NAN, RUPTURE, MIX_LO, MIX_HI, SKIN, SHARE]),
    ];
    for c in bad {
        assert_eq!(apply(&mut w, &[c]), vec![REJECTED], "{c:?}");
    }
    assert!(!w.explode.ever, "a refused tag changed the world");
    apply_ok(&mut w, &[tag(t)]);
    assert_eq!(apply(&mut w, &[explode(t, 1.5)]), vec![REJECTED]);
    // Cleared again, it never fails.
    apply_ok(&mut w, &[explode(t, 1.0), rec(CMD_SET_TANK_EXPLOSIVE, t, 0, [0.0; 6])]);
    let (got, _) = run(&mut w, 5);
    assert!(got.is_empty());
}

#[test]
fn a_save_with_a_rupture_waiting_steps_on_the_same() {
    let mut w = crash_world();
    // Step until a contact has noted a rupture that has not acted yet.
    let mut n = 0;
    while w.explode.pending_tank.is_empty() {
        step(&mut w);
        n += 1;
        assert!(n < 30, "no rupture noted");
    }
    let saved = w.save();
    let mut l = World::load(&saved).expect("load failed");
    assert_eq!(state_hash(&l), state_hash(&w));
    assert_eq!(run(&mut w, 20), run(&mut l, 20));
}
