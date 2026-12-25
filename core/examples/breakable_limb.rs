//! Spike (not for landing): can a character's rigid, jointed piece turn into live node-beams?
//!
//! A walker's thighs, shins and upper arms get extra "flesh" nodes, weak flesh beams and stiff
//! "bone" beams between their hinge nodes. Beams inside one rigid body are not solved, so they are
//! inert until the segment is released (`CMD_RELEASE_RIGID` does the same from a host).
//!
//! `cargo run --release --example breakable_limb -- behave` prints what walking and hits do.
//! `cargo run --release --example breakable_limb -- cost` times 1 and 50 walkers.

#[path = "../tests/support/walker.rs"]
mod walker_support;

use std::time::Instant;

use beam_core::event::EVENT_CHARACTER_FELL;
use beam_core::real::{Real, Vec3};
use beam_core::sim::step;
use beam_core::world::{BeamSpec, World, BEAM_BROKEN, BEAM_YIELDED};
use walker_support::*;

/// Stiffness in N/m, damping in N·s/m, yield and break strain.
#[derive(Clone, Copy)]
struct Material {
    k: Real,
    damping: Real,
    yields: Real,
    breaks: Real,
}

const BONE: Material = Material { k: 4.0e5, damping: 200.0, yields: 0.02, breaks: 0.12 };
const FLESH: Material = Material { k: 6.0e4, damping: 80.0, yields: 0.12, breaks: 0.6 };

fn beam(w: &mut World, a: u32, b: u32, m: Material) -> u32 {
    let d = w.pos[b as usize] - w.pos[a as usize];
    let rest = (d.x * d.x + d.y * d.y + d.z * d.z).sqrt();
    // `SOFT=0.25` scales every stiffness, to price softer pieces.
    let scale: Real = std::env::var("SOFT").ok().and_then(|v| v.parse().ok()).unwrap_or(1.0);
    let spec = BeamSpec { rest, compliance: 1.0 / (m.k * scale), damping: m.damping, yield_strain: m.yields, break_strain: m.breaks };
    w.add_beam(a, b, spec).index
}

struct Piece {
    segment: u32,
    beams: Vec<u32>,
    /// The hinge nodes at each end.
    top: [u32; 3],
    bottom: [u32; 3],
}

/// Gives one hinged piece bone and flesh. `flesh_kg` moves from the hinge nodes to two rings of
/// four flesh nodes, so the piece weighs what it did.
fn flesh(w: &mut World, top: [u32; 3], bottom: [u32; 3]) -> Piece {
    let segment = w.node_segment[top[0] as usize];
    let ends: Vec<u32> = top.iter().chain(&bottom).copied().collect();
    let total: Real = ends.iter().map(|&n| 1.0 / w.inv_mass[n as usize]).sum();
    let flesh_each = total * 0.5 / 8.0;
    let (a, b) = (w.pos[top[0] as usize], w.pos[bottom[0] as usize]);
    let (a2, b2) = (w.pos[top[1] as usize], w.pos[bottom[1] as usize]);
    let (hi, lo) = ((a + a2) * 0.5, (b + b2) * 0.5);
    for &n in &ends {
        w.set_inv_mass(n, 12.0 / total);
    }
    let mut rings = Vec::new();
    for t in [0.33 as Real, 0.67] {
        let c = hi + (lo - hi) * t;
        let mut ring = [0u32; 4];
        for (i, (dx, dz)) in [(0.07, 0.0), (0.0, 0.07), (-0.07, 0.0), (0.0, -0.07)].into_iter().enumerate() {
            let n = w.add_node(c + Vec3::new(dx, 0.0, dz), 1.0 / flesh_each, 0.03).index;
            assert!(w.assign_node_segment(n, segment));
            ring[i] = n;
        }
        rings.push(ring);
    }
    let mut beams = Vec::new();
    // Bone: every pair of the six hinge nodes.
    for i in 0..6 {
        for j in i + 1..6 {
            beams.push(beam(w, ends[i], ends[j], BONE));
        }
    }
    // Flesh: each ring, between the rings (straight and diagonal), and each ring to its end.
    for r in &rings {
        for i in 0..4 {
            beams.push(beam(w, r[i], r[(i + 1) % 4], FLESH));
        }
        beams.push(beam(w, r[0], r[2], FLESH));
        beams.push(beam(w, r[1], r[3], FLESH));
    }
    for i in 0..4 {
        beams.push(beam(w, rings[0][i], rings[1][i], FLESH));
        beams.push(beam(w, rings[0][i], rings[1][(i + 1) % 4], FLESH));
        for &n in &top {
            beams.push(beam(w, rings[0][i], n, FLESH));
        }
        for &n in &bottom {
            beams.push(beam(w, rings[1][i], n, FLESH));
        }
    }
    Piece { segment, beams, top, bottom }
}

fn joint_side(w: &World, joint: u32, second: bool) -> [u32; 3] {
    let n = w.joint_nodes[joint as usize];
    if second {
        [n[3], n[4], n[5]]
    } else {
        [n[0], n[1], n[2]]
    }
}

/// Thighs (0, 1), then shins (2, 3), then upper arms (4, 5).
fn flesh_walker(w: &mut World, k: &Walker) -> Vec<Piece> {
    let mut pairs = Vec::new();
    for l in 0..2 {
        pairs.push((joint_side(w, k.hips[l], true), joint_side(w, k.knees[l], false)));
    }
    for l in 0..2 {
        pairs.push((joint_side(w, k.knees[l], true), joint_side(w, k.ankles[l], false)));
    }
    for a in 0..2 {
        pairs.push((joint_side(w, k.shoulders[a], true), joint_side(w, k.elbows[a], false)));
    }
    pairs.into_iter().map(|(t, b)| flesh(w, t, b)).collect()
}

fn mean(w: &World, nodes: &[u32]) -> Vec3 {
    nodes.iter().fold(Vec3::ZERO, |s, &n| s + w.pos[n as usize]) / nodes.len() as Real
}

fn length(v: Vec3) -> Real {
    (v.x * v.x + v.y * v.y + v.z * v.z).sqrt()
}

/// How far the piece's end-to-end length is from what it was built with, metres.
fn squash(w: &World, p: &Piece, built: Real) -> Real {
    length(mean(w, &p.top) - mean(w, &p.bottom)) - built
}

fn flagged(w: &World, p: &Piece, flag: u32) -> usize {
    p.beams.iter().filter(|&&b| w.beam_flags[b as usize] & flag != 0).count()
}

/// What happens to the walker after `release` at step 180, with an optional hit at step 240.
fn scene(name: &str, release: &[usize], hit: Real, drop: Real, speed: Real, stiffen: bool) {
    let mut w = flat_world();
    let k = walker(&mut w, Vec3::new(0.0, drop, 0.0), HUMAN);
    let pieces = flesh_walker(&mut w, &k);
    let built: Vec<Real> = pieces.iter().map(|p| length(mean(&w, &p.top) - mean(&w, &p.bottom))).collect();
    w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), speed);
    // How far apart each flesh node and the piece's first hinge node were built.
    let flesh_nodes = |w: &World, p: &Piece| -> Vec<usize> { (0..w.pos.len()).filter(|&n| w.node_segment[n] == p.segment && w.radius[n] > 0.025).collect() };
    let reach = |w: &World, p: &Piece| -> Vec<Real> { flesh_nodes(w, p).iter().map(|&n| length(w.pos[n] - mean(w, &p.top))).collect() };
    let shape: Vec<Vec<Real>> = pieces.iter().map(|p| reach(&w, p)).collect();
    let mut fell = 0;
    let (mut worst, mut most_substeps, mut last_substeps) = (0.0 as Real, 0, 0);
    for t in 0..600 {
        if t == 180 {
            for &i in release {
                assert!(w.release(&[pieces[i].segment]));
            }
        }
        if t == 240 && hit > 0.0 {
            // A side-on blow: the flesh of the left thigh only, well above its hinge nodes.
            let p = &pieces[0];
            let seg = p.segment;
            let ring: Vec<usize> = (0..w.pos.len()).filter(|&n| w.node_segment[n] == seg && w.radius[n] > 0.025).collect();
            for n in ring {
                w.vel[n] = w.vel[n] + Vec3::new(hit, 0.0, 0.0);
            }
        }
        if t == 360 && stiffen {
            for &i in release {
                w.make_rigid(&[pieces[i].segment]).expect("rigid again");
            }
        }
        last_substeps = step(&mut w);
        most_substeps = most_substeps.max(last_substeps);
        fell += w.events.iter().filter(|e| e.kind == EVENT_CHARACTER_FELL).count();
        for &i in release {
            if t >= 180 {
                worst = worst.max(squash(&w, &pieces[i], built[i]).abs());
            }
        }
    }
    let dent = release.iter().flat_map(|&i| reach(&w, &pieces[i]).into_iter().zip(&shape[i]).map(|(now, then)| (now - then).abs())).fold(0.0 as Real, |a, b| a.max(b));
    let c = centre(&w, &k);
    let broken: usize = pieces.iter().map(|p| flagged(&w, p, BEAM_BROKEN)).sum();
    let bent: usize = pieces.iter().map(|p| flagged(&w, p, BEAM_YIELDED)).sum();
    // The first fifteen beams of a piece are its bone.
    let bone = |flag: u32| -> usize { pieces.iter().map(|p| p.beams[..15].iter().filter(|&&b| w.beam_flags[b as usize] & flag != 0).count()).sum() };
    let (bone_bent, bone_broken) = (bone(BEAM_YIELDED), bone(BEAM_BROKEN));
    let left: Vec<String> = release.iter().map(|&i| format!("{:+.3}", squash(&w, &pieces[i], built[i]))).collect();
    println!(
        "{name:<34} z {:6.2} y {:5.2} falls {fell} state {} | worst length change {worst:.3} m, at end {:?} | bent {bent} broken {broken} (bone {bone_bent}/{bone_broken}) | flesh moved {dent:.3} m | substeps {most_substeps}, at end {last_substeps}",
        c.z,
        c.y - drop * 0.0,
        w.chars[0].state,
        left,
    );
}

fn behave() {
    let speed = 1.2;
    scene("all rigid", &[], 0.0, 0.0, speed, false);
    scene("one thigh live, walking", &[0], 0.0, 0.0, speed, false);
    scene("both thighs live, walking", &[0, 1], 0.0, 0.0, speed, false);
    scene("thighs and shins live, walking", &[0, 1, 2, 3], 0.0, 0.0, speed, false);
    scene("thighs and shins live, standing", &[0, 1, 2, 3], 0.0, 0.0, 0.0, false);
    for hit in [5.0, 15.0, 30.0, 60.0] {
        scene(&format!("left thigh live, hit {hit} m/s"), &[0], hit, 0.0, speed, false);
    }
    for hit in [30.0, 60.0] {
        scene(&format!("thigh hit {hit} m/s, then rigid again"), &[0], hit, 0.0, speed, true);
    }
    for drop in [3.0, 8.0, 20.0] {
        scene(&format!("thighs and shins live, drop {drop} m"), &[0, 1, 2, 3], 0.0, drop, 0.0, false);
    }
}

/// `walkers` in rows 3 m apart, walking; `meshed` adds the beams, `live` releases that many pieces.
fn cost(walkers: usize, meshed: bool, live: usize) -> (f64, u32, u32, u32, usize) {
    let mut w = flat_world();
    let mut all = Vec::new();
    for i in 0..walkers {
        let k = walker(&mut w, Vec3::new((i % 10) as Real * 3.0, 0.0, (i / 10) as Real * 3.0), HUMAN);
        let pieces = if meshed { flesh_walker(&mut w, &k) } else { Vec::new() };
        w.set_character_move(k.ch, Vec3::new(0.0, 0.0, 1.0), 1.2);
        all.push((k, pieces));
    }
    for _ in 0..60 {
        step(&mut w);
    }
    for (_, pieces) in &all {
        for p in pieces.iter().take(live) {
            assert!(w.release(&[p.segment]));
        }
    }
    for _ in 0..30 {
        step(&mut w);
    }
    let (mut ms, mut substeps, mut falls) = (Vec::new(), 0, 0);
    for _ in 0..240 {
        let t = Instant::now();
        substeps = substeps.max(step(&mut w));
        ms.push(t.elapsed().as_secs_f64() * 1000.0);
        falls += w.events.iter().filter(|e| e.kind == EVENT_CHARACTER_FELL).count();
    }
    ms.sort_by(f64::total_cmp);
    (ms[ms.len() / 2], substeps, w.node_count(), w.beam_count(), falls)
}

fn main() {
    match std::env::args().nth(1).as_deref() {
        Some("cost") => {
            for walkers in [1, 50] {
                for (name, meshed, live) in [("plain", false, 0), ("meshed, all rigid", true, 0), ("one thigh live", true, 1), ("both thighs live", true, 2), ("legs and upper arms live", true, 6)] {
                    let (ms, substeps, nodes, beams, falls) = cost(walkers, meshed, live);
                    println!("{walkers:>2} walkers, {name:<26} median {ms:8.3} ms/step | substeps {substeps} | nodes {nodes} beams {beams} | falls {falls}");
                }
            }
        }
        _ => behave(),
    }
}
