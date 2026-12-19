//! The small tank fire's checks (ER 035, trial of 2026-12-19): a live craft with a hurt belly tank.
#[path = "../experiments/burning_craft.rs"]
mod burning_craft;
#[path = "../experiments/heat.rs"]
mod heat;
#[path = "../experiments/tank_fire.rs"]
mod tank_fire;
#[path = "support/truss.rs"]
mod truss;

use burning_craft::*;
use heat::Surroundings;
use tank_fire::FireSpec;

const S: CraftSpec = CraftSpec::STANDARD;

/// The same craft hit harder and harder: it holds, leaks, leaks and burns, then bursts.
#[test]
fn a_harder_hit_does_more() {
    let hit = |drop| run(CraftSpec { drop, ..S }, 10);
    let (held, leaked, burned, burst) = (hit(2.0), hit(3.5), hit(5.0), hit(12.0));
    assert!(held.leaked.is_none() && held.fuel_left == S.fuel, "{held:?}");
    assert!(leaked.leaked.is_some() && leaked.lit.is_none() && leaked.fuel_left < S.fuel, "{leaked:?}");
    assert!(burned.lit.is_some() && burned.burst.is_none() && burned.hottest > 300.0, "{burned:?}");
    assert!(burst.burst.is_some() && burst.fuel_left == 0.0, "{burst:?}");
}

/// A little fuel burns out and the craft still stands.
#[test]
fn a_small_fire_runs_dry_and_the_craft_stands() {
    let s = run(CraftSpec { fuel: 3.0, ..S }, 180);
    println!("{s:?}");
    assert!(s.out.is_some() && s.fuel_left == 0.0 && s.hottest > 600.0);
    assert!(s.broken == 0 && s.burst.is_none() && s.upright > 0.95 && s.droop.abs() < 0.1);
}

/// More fuel, and the back gives way under the ends' weight. Its tank never bursts. With no air
/// the same craft with the same leak stands, so the fire did it.
#[test]
fn a_long_fire_breaks_the_craft_in_two() {
    let s = run(S, 180);
    println!("{s:?}");
    assert!(s.burst.is_none() && s.lit.unwrap() < 1.0);
    assert!(s.broke.unwrap() > 30.0 && s.in_two.unwrap() > s.broke.unwrap());
    assert!(s.droop > 1.0 && s.at_split.1 < s.at_split.0);

    let v = run(CraftSpec { world: Surroundings::VACUUM, ..S }, 180);
    println!("{v:?}");
    assert!(v.leaked.is_some() && v.lit.is_none() && v.burned == 0.0);
    assert!(v.broken == 0 && v.upright > 0.95 && v.hottest <= 288.0 + 1e-9);
}

/// A tank with its own oxidiser burns with no air.
#[test]
fn own_oxidiser_burns_in_vacuum() {
    let fire = FireSpec { own_oxidiser: true, ..S.fire };
    let s = run(CraftSpec { world: Surroundings::VACUUM, fire, ..S }, 10);
    assert!(s.lit.is_some() && s.burned > 0.0 && s.hottest > 300.0, "{s:?}");
}

/// A hot wall bursts the tank, and more fuel behind the wall delays it.
#[test]
fn a_fuller_tank_takes_longer_to_cook_off() {
    let fire = FireSpec { cook_off: 600.0, ..S.fire };
    let t = |fuel| {
        let s = run(CraftSpec { fuel, ends: 20.0, fire, ..S }, 120);
        println!("{fuel} kg: {s:?}");
        assert!(s.hottest_wall >= 600.0 && s.fuel_left == 0.0);
        s.burst.expect("cooks off")
    };
    assert!(t(6.0) + 5.0 < t(12.0));
}

/// Nothing leaks, nothing is hot: the craft moves exactly as it does with no heat lab at all.
#[test]
fn an_unhurt_craft_is_unchanged_and_runs_repeat() {
    let spec = CraftSpec { drop: 2.0, ..S };
    let (mut with, mut without) = (Craft::new(spec), Craft::new(spec));
    for _ in 0..600 {
        with.step();
        beam_core::sim::step(&mut without.w);
    }
    assert_eq!(beam_core::sim::state_hash(&with.w), beam_core::sim::state_hash(&without.w));
    assert_eq!(run(S, 90).hash, run(S, 90).hash);
}
