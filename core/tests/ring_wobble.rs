//! Plan 013: a tall rigid body standing on a ring of nodes, like a rocket on its engine ring, set
//! rocking or turning on ground with friction, settles and stays put. With friction taken one
//! corner after another, each corner's sticking turned the body and moved the others, and the
//! order fed it a steady wobble of about 1 degree that grew to 280 J and never died (ER 013). With
//! no friction nothing can settle, so the check there is only that no energy is made.

use beam_core::real::{Real, Vec3};
use beam_core::sim::{gravity_at, step};
use beam_core::terrain::Terrain;
use beam_core::world::World;

const NO_PARENT: u32 = u32::MAX;
const RING: usize = 18;

/// A ring of `RING` 60 kg nodes of radius 0.22 m resting on the ground, ring radius 0.6 m, and four
/// 800 kg nodes 3.5 m up, all in one segment.
fn tower(w: &mut World) -> (u32, Vec<u32>) {
    let s = w.add_segment(NO_PARENT, 0, 0.01, 1e-5).expect("segment");
    let mut ids = Vec::new();
    for k in 0..RING {
        let a = 2.0 * std::f64::consts::PI as Real * k as Real / RING as Real;
        ids.push(w.add_node(Vec3::new(0.6 * a.cos(), 0.22, 0.6 * a.sin()), 1.0 / 60.0, 0.22).index);
    }
    for k in 0..4 {
        let a = std::f64::consts::FRAC_PI_2 as Real * k as Real;
        ids.push(w.add_node(Vec3::new(0.5 * a.cos(), 3.5, 0.5 * a.sin()), 1.0 / 800.0, 0.22).index);
    }
    for &i in &ids {
        assert!(w.assign_node_segment(i, s));
    }
    (s, ids)
}

/// Kinetic plus potential energy, J.
fn energy(w: &World, ids: &[u32]) -> Real {
    let g = gravity_at(Vec3::ZERO).length();
    ids.iter()
        .map(|&i| {
            let m = 1.0 / w.inv_mass[i as usize];
            0.5 * m * w.vel[i as usize].length_squared() + m * g * w.pos[i as usize].y
        })
        .sum()
}

struct Sample {
    energy: Real,
    kinetic: Real,
    /// The top's centre off the ring's centre, across the vertical, m: the tilt.
    tilt: Real,
    /// The ring's centre off where it started, across the vertical, m.
    drift: Real,
}

/// Rigid tower, started turning at `spin` rad/s about the vertical (scaled by height) and rocking at
/// `rock` rad/s about x through the ring's centre, run for `seconds`; one sample per step.
fn run(spin: Real, rock: Real, mu: Real, seconds: usize) -> Vec<Sample> {
    let mut w = World::new();
    w.terrain = Some(Terrain::flat(2, 2, -100.0, -100.0, 200.0, mu));
    let (s, ids) = tower(&mut w);
    for &i in &ids {
        let p = w.pos[i as usize];
        let turn = Vec3::new(-spin * p.z * p.y / 3.5, 0.0, spin * p.x * p.y / 3.5);
        w.vel[i as usize] = turn + Vec3::new(rock, 0.0, 0.0).cross(p - Vec3::new(0.0, 0.22, 0.0));
    }
    w.make_rigid(&[s]).expect("not degenerate");
    let mean = |w: &World, ids: &[u32]| ids.iter().fold(Vec3::ZERO, |a, &i| a + w.pos[i as usize]) / ids.len() as Real;
    let mut out = Vec::new();
    for _ in 0..(60 * seconds) {
        step(&mut w);
        let kinetic = ids.iter().map(|&i| 0.5 / w.inv_mass[i as usize] * w.vel[i as usize].length_squared()).sum();
        let (ring, top) = (mean(&w, &ids[..RING]), mean(&w, &ids[RING..]));
        out.push(Sample {
            energy: energy(&w, &ids),
            kinetic,
            tilt: Vec3::new(top.x - ring.x, 0.0, top.z - ring.z).length(),
            drift: Vec3::new(ring.x, 0.0, ring.z).length(),
        });
    }
    out
}

#[test]
fn a_rocking_or_turning_tower_on_a_ring_settles_and_stays_put() {
    // Before the shared friction pass: 151 J at 10 s and 284 J at 60 s, tilt 0.08 m. After: under
    // 1 J, tilt under a millimetre, and a creep of about 0.1 m a minute (ER 013).
    for (spin, rock) in [(0.0, 0.1), (0.3, 0.0)] {
        let e = run(spin, rock, 0.6, 40);
        let settled = &e[10 * 60..];
        let most = settled.iter().map(|s| s.kinetic).fold(0.0, Real::max);
        let tilt = settled.iter().map(|s| s.tilt).fold(0.0, Real::max);
        let gain = settled.iter().map(|s| s.energy).fold(Real::MIN, Real::max) - settled[0].energy;
        let last = e.last().unwrap();
        let tag = format!("spin {spin}, rock {rock}");
        assert!(most < 5.0, "{tag}: kinetic energy after 10 s reaches {most:.2} J");
        assert!(tilt < 0.005, "{tag}: tilt after 10 s reaches {tilt:.4} m");
        assert!(gain < 10.0, "{tag}: energy after 10 s rises {gain:.2} J");
        assert!(last.drift < 0.2, "{tag}: the ring creeps {:.3} m", last.drift);
    }
}

#[test]
fn without_friction_a_rocking_turning_tower_makes_no_energy() {
    let e = run(0.3, 0.1, 0.0, 20);
    let start = e[60].energy;
    let most = e[60..].iter().map(|s| s.energy).fold(Real::MIN, Real::max);
    assert!(most - start < 15.0, "energy rises {:.2} J above {start:.2} J", most - start);
}
