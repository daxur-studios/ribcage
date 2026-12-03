//! Phase 8.5: the craft contact constraint. The search's pairs are pushed apart, after the ground,
//! through the one kernel; these tests check the hand cases, momentum, a riding end, friction, no
//! pull, and the hash. Since phase 8.6 the contact joins the craft into one island, so no scene
//! needs a join flag. Run with `--nocapture` to see the measured numbers.

use beam_core::command::{apply_commands, Command, CMD_ADD_FORCE, CMD_ADD_NODE, CMD_SET_COLLIDE, CMD_SET_CONTACT};
use beam_core::event::{EVENT_CONTACT_BEGAN, EVENT_WAKE};
use beam_core::sleep::WAKE_CRAFT;
use beam_core::island::build_islands;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{gravity_at, state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::{BeamSpec, World};
use beam_core::STEP_SECONDS;

const NO_PARENT: u32 = u32::MAX;
const STIFF: BeamSpec = BeamSpec { rest: 0.0, compliance: 1e-8, damping: 0.0, yield_strain: 1e9, break_strain: 1e9 };

fn beam(w: &mut World, a: u32, b: u32) -> u32 {
    let rest = (w.pos[a as usize] - w.pos[b as usize]).length();
    w.add_beam(a, b, BeamSpec { rest, ..STIFF }).index
}

/// Sets the collide flag of exactly the listed node (or beam) slots, every other one clear.
fn flag(w: &mut World, beams: bool, on: &[u32]) {
    let n = if beams { w.beam_count() } else { w.node_count() };
    for start in (0..n).step_by(24) {
        let mut m = 0u32;
        for &i in on {
            if i >= start && i < start + 24 {
                m |= 1 << (i - start);
            }
        }
        assert!(w.set_collide(beams, start, &[m]));
    }
}

/// A world for one scene. Until phase 8.6 this set a test-only join flag; the contact joins now.
fn joined() -> World {
    World::new()
}

fn close(a: Vec3, b: Vec3, tol: Real, what: &str) {
    let e = (a - b).length();
    assert!(e <= tol, "{what}: {a:?} against {b:?}, off by {e:e} (bound {tol:e})");
}

/// One step of a hand case: each listed node's move less the free fall of `witness`, a node with
/// no contact. The fall depends on the island's substep count, so a scene with beams takes its
/// witness from [`witness_beam`] (since 8.6 the witness is in an island of its own). Also checks no node came out of the step with speed beyond the fall's by more
/// than `speed` (recovery adds none; a tilted beam's own reaction to the push adds a little).
fn moves(w: &mut World, nodes: &[u32], witness: u32, speed: Real) -> Vec<Vec3> {
    let before: Vec<Vec3> = nodes.iter().map(|&i| w.pos[i as usize]).collect();
    let w0 = w.pos[witness as usize];
    let stats = step_with_rule(w, SubstepRule::DEFAULT);
    assert_eq!(stats.craft_contacts, 1, "one craft contact solved");
    let fall = w.pos[witness as usize] - w0;
    let vfall = w.vel[witness as usize];
    for &i in nodes {
        close(w.vel[i as usize], vfall, speed, "speed after recovery");
    }
    nodes.iter().zip(before).map(|(&i, p)| w.pos[i as usize] - p - fall).collect()
}

/// A copy of a scene's beam, 20 m away with the same inverse masses and length, unloaded: its
/// island takes the same substep count, so its first node falls as the scene would without the
/// contact. Returns that node.
fn witness_beam(w: &mut World, inv_a: Real, inv_b: Real, along: Vec3) -> u32 {
    let a = w.add_node(Vec3::new(20.0, 5.0, 0.0), inv_a, 0.1).index;
    let b = w.add_node(Vec3::new(20.0, 5.0, 0.0) + along, inv_b, 0.1).index;
    beam(w, a, b);
    a
}

/// The pair as the island packs it: (side A's parameter, side B's, summed radius, normal).
fn packed(w: &mut World) -> (Real, Real, Real, Vec3) {
    w.find_craft_pairs();
    let islands = build_islands(w);
    let isl = islands.iter().find(|i| !i.craft_radius.is_empty()).expect("an island with the pair");
    assert_eq!(isl.craft_radius.len(), 1);
    (isl.craft_a[0].2, isl.craft_b[0].2, isl.craft_radius[0], isl.craft_normal[0])
}

/// Sphere against sphere: 1 kg and 3 kg, 1 cm deep along (1, 2, 2) / 3. The overlap (under the
/// 2 m/s recovery cap for one step, 3.3 cm) is drained in the step, split by inverse mass:
/// three quarters to the light one.
#[test]
fn sphere_sphere_hand_case() {
    let mut w = joined();
    let dir = Vec3::new(1.0, 2.0, 2.0) * (1.0 / 3.0);
    let a = w.add_node(Vec3::new(0.0, 5.0, 0.0), 1.0, 0.2).index;
    let b = w.add_node(Vec3::new(0.0, 5.0, 0.0) + dir * 0.39, 1.0 / 3.0, 0.2).index;
    let witness = w.add_node(Vec3::new(20.0, 5.0, 0.0), 1.0, 0.2).index;
    flag(&mut w, false, &[a, b]);
    let (s, t, r, n) = packed(&mut w);
    assert_eq!((s, t), (0.0, 0.0));
    assert_eq!(r, 0.4);
    close(n, dir, 1e-15, "normal");
    let m = moves(&mut w, &[a, b], witness, 1e-12);
    println!("sphere-sphere: a {:?} b {:?}", m[0], m[1]);
    close(m[0], dir * -0.0075, 1e-12, "light sphere");
    close(m[1], dir * 0.0025, 1e-12, "heavy sphere");
}

/// Sphere against capsule: a 1 kg sphere 1 mm into a beam from a 1 kg node to a 2 kg node, a
/// quarter of the way along. The beam's point weighs (3/4)² · 1 + (1/4)² · ½ = 0.59375, so of the
/// 1 mm the sphere takes 1 / 1.59375 and the beam's ends move (3/4) · 1 and (1/4) · ½ of the
/// push. Bound 1e-8 m: the push tilts the beam, which moves the nearest point a little and makes
/// the stiff beam react, both second order in the depth.
#[test]
fn sphere_capsule_hand_case() {
    let mut w = joined();
    let n0 = w.add_node(Vec3::new(-1.0, 5.0, 0.0), 1.0, 0.1).index;
    let n1 = w.add_node(Vec3::new(1.0, 5.0, 0.0), 0.5, 0.1).index;
    let k = beam(&mut w, n0, n1);
    let sp = w.add_node(Vec3::new(-0.5, 5.299, 0.0), 1.0, 0.2).index;
    let witness = witness_beam(&mut w, 1.0, 0.5, Vec3::new(2.0, 0.0, 0.0));
    flag(&mut w, false, &[sp]);
    flag(&mut w, true, &[k]);
    let (s, t, r, n) = packed(&mut w);
    assert_eq!(s, 0.0);
    assert!((t - 0.25).abs() < 1e-15, "t {t}");
    assert!((r - 0.3).abs() < 1e-15, "radius {r}");
    // From the capsule (side A) to the sphere, or the other way: the search's kind order decides.
    assert!((n.y.abs() - 1.0).abs() < 1e-15, "normal {n:?}");
    let m = moves(&mut w, &[sp, n0, n1], witness, 1e-5);
    println!("sphere-capsule: sphere {:?} ends {:?} {:?}", m[0], m[1], m[2]);
    let dl = 0.001 / 1.59375;
    let up = Vec3::new(0.0, 1.0, 0.0);
    close(Vec3::new(0.0, m[0].y, 0.0), up * dl, 1e-8, "sphere");
    close(Vec3::new(0.0, m[1].y, 0.0), up * (-0.75 * dl), 1e-8, "near end");
    close(Vec3::new(0.0, m[2].y, 0.0), up * (-0.125 * dl), 1e-8, "far end");
    // Equal and opposite: the momentum along the push sums to zero (rounding of the 5 m coordinates only).
    let p = m[0].y * 1.0 + m[1].y * 1.0 + m[2].y * 2.0;
    assert!(p.abs() < 1e-13, "momentum along the push {p:e}");
}

/// Capsule against capsule: a beam along x and one along z cross 1 mm deep, three quarters along
/// the first and a quarter along the second (1 kg nodes). Each point weighs (1/4)² + (3/4)² =
/// 0.625, so each side moves half of the 1 mm, split over its ends as 1/4 and 3/4 of its push.
/// Bound 1e-8 m, as for the sphere and capsule.
#[test]
fn capsule_capsule_hand_case() {
    let mut w = joined();
    let a0 = w.add_node(Vec3::new(-1.0, 5.0, 0.0), 1.0, 0.1).index;
    let a1 = w.add_node(Vec3::new(1.0, 5.0, 0.0), 1.0, 0.1).index;
    let ka = beam(&mut w, a0, a1);
    let b0 = w.add_node(Vec3::new(0.5, 5.199, -0.5), 1.0, 0.1).index;
    let b1 = w.add_node(Vec3::new(0.5, 5.199, 1.5), 1.0, 0.1).index;
    let kb = beam(&mut w, b0, b1);
    let witness = witness_beam(&mut w, 1.0, 1.0, Vec3::new(2.0, 0.0, 0.0));
    flag(&mut w, true, &[ka, kb]);
    let (s, t, r, n) = packed(&mut w);
    assert!((s - 0.75).abs() < 1e-15 && (t - 0.25).abs() < 1e-15, "s {s} t {t}");
    assert!((r - 0.2).abs() < 1e-15, "radius {r}");
    close(n, Vec3::new(0.0, 1.0, 0.0), 1e-15, "normal");
    let m = moves(&mut w, &[a0, a1, b0, b1], witness, 1e-5);
    println!("capsule-capsule: {:?}", m.iter().map(|v| v.y).collect::<Vec<_>>());
    let dl = 0.001 / 1.25;
    for (i, want) in [-0.25 * dl, -0.75 * dl, 0.75 * dl, 0.25 * dl].into_iter().enumerate() {
        assert!((m[i].y - want).abs() < 1e-8, "end {i}: {} against {want}", m[i].y);
    }
}

/// Mass, linear momentum, and angular momentum about the centre of mass, of the listed nodes.
fn momenta(w: &World, nodes: &[u32]) -> (Real, Vec3, Vec3, Real) {
    let (mut mass, mut p, mut mx) = (0.0, Vec3::ZERO, Vec3::ZERO);
    for &i in nodes {
        let m = 1.0 / w.inv_mass[i as usize];
        mass += m;
        p = p + w.vel[i as usize] * m;
        mx = mx + w.pos[i as usize] * m;
    }
    let c = mx * (1.0 / mass);
    let (mut l, mut scale) = (Vec3::ZERO, 0.0);
    for &i in nodes {
        let m = 1.0 / w.inv_mass[i as usize];
        let r = w.pos[i as usize] - c;
        l = l + r.cross(w.vel[i as usize] * m);
        scale += m * r.length() * w.vel[i as usize].length();
    }
    (mass, p, l, scale)
}

/// Steps a frictionless collision for half a second (the whole bounce) and holds linear momentum
/// (less gravity's `M g t`) and angular momentum about the centre of mass to 1e-12 of the scene's
/// own scale (the sums of `m |v|` and `m |r| |v|` at that step), every step. The scenes start at
/// the origin: the velocities are derived from positions, so their rounding grows with the
/// coordinates and the substep count. The same dumbbells starting 5 m up drift by 1e-10 of `|P|`
/// over a second whether or not they touch: the beams' rounding, not the contact's.
/// Returns how much the first node's velocity turned, to show the contact did something.
fn momentum_kept(w: &mut World, nodes: &[u32], what: &str) -> Real {
    w.collide.contact = Some((0.0, 2.0));
    let v0 = w.vel[nodes[0] as usize];
    let (mass, p0, l0, _) = momenta(w, nodes);
    let (mut contacts, mut subs, mut worst_p, mut worst_l): (u32, u32, Real, Real) = (0, 0, 0.0, 0.0);
    for s in 1..=30 {
        let stats = step_with_rule(w, SubstepRule::DEFAULT);
        contacts += stats.craft_contacts;
        subs = subs.max(stats.max_substeps);
        let (_, p, l, lscale) = momenta(w, nodes);
        let fall = gravity_at(Vec3::ZERO) * (mass * STEP_SECONDS * s as Real);
        let pscale: Real = nodes.iter().map(|&i| w.vel[i as usize].length() / w.inv_mass[i as usize]).sum();
        worst_p = worst_p.max((p - fall - p0).length() / pscale);
        worst_l = worst_l.max((l - l0).length() / lscale.max(l0.length()));
    }
    println!("{what}: {contacts} contacts, {subs} substeps, worst P {worst_p:e}, worst L {worst_l:e}");
    assert!(contacts > 0, "{what}: the craft met");
    assert!(worst_p <= 1e-12, "{what}: linear momentum off by {worst_p:e}");
    assert!(worst_l <= 1e-12, "{what}: angular momentum off by {worst_l:e}");
    (w.vel[nodes[0] as usize] - v0 - gravity_at(Vec3::ZERO) * 0.5).length()
}

/// Two spheres (1 kg and 2.5 kg) meeting off-centre: the push is along the line between their
/// centres, so it spins the pair's momentum about the centre of mass not at all.
#[test]
fn off_centre_spheres_keep_momentum() {
    let mut w = joined();
    let a = w.add_node(Vec3::new(0.0, 0.0, 0.0), 1.0, 0.3).index;
    let b = w.add_node(Vec3::new(1.5, 0.25, 0.1), 0.4, 0.25).index;
    w.vel[a as usize] = Vec3::new(3.0, 0.0, 0.0);
    w.vel[b as usize] = Vec3::new(-1.0, 0.2, 0.0);
    flag(&mut w, false, &[a, b]);
    let turned = momentum_kept(&mut w, &[a, b], "off-centre spheres");
    assert!(turned > 1.0, "the light sphere bounced: velocity changed by {turned}");
}

/// Two dumbbells (beams of 1 kg and 1.5 kg nodes) crossed and meeting head-on, capsule against
/// X, so
/// the island takes fewer substeps and the velocities' rounding stays under the bound.
#[test]
fn head_on_dumbbells_keep_momentum() {
    let mut w = joined();
    let a0 = w.add_node(Vec3::new(0.0, 0.0, -0.5), 1.0, 0.15).index;
    let a1 = w.add_node(Vec3::new(0.0, 0.0, 0.5), 1.0, 0.15).index;
    let b0 = w.add_node(Vec3::new(1.0, -0.5, 0.0), 1.0 / 1.5, 0.15).index;
    let b1 = w.add_node(Vec3::new(1.0, 0.5, 0.0), 1.0 / 1.5, 0.15).index;
    let soft = BeamSpec { rest: 1.0, compliance: 1e-4, ..STIFF };
    let ka = w.add_beam(a0, a1, soft).index;
    let kb = w.add_beam(b0, b1, soft).index;
    for (i, v) in [(a0, 2.0), (a1, 2.0), (b0, -1.0), (b1, -1.0)] {
        w.vel[i as usize] = Vec3::new(v, 0.0, 0.0);
    }
    flag(&mut w, true, &[ka, kb]);
    let turned = momentum_kept(&mut w, &[a0, a1, b0, b1], "head-on dumbbells");
    assert!(turned > 1.0, "the dumbbells bounced: velocity changed by {turned}");
}

/// Adds a segment holding the given nodes, each `(position, mass)`, all of `radius`.
fn segment_of(w: &mut World, nodes: &[(Vec3, Real)], radius: Real) -> (u32, Vec<u32>) {
    let s = w.add_segment(NO_PARENT, 0, 0.01, 1e-5).expect("segment");
    let mut ids = Vec::new();
    for &(p, m) in nodes {
        let n = w.add_node(p, 1.0 / m, radius).index;
        assert!(w.assign_node_segment(n, s));
        ids.push(n);
    }
    (s, ids)
}

/// A riding end pushes its body as a node would (the 5.3 pattern): a 1 kg node flies up into the
/// node at the middle of a 2 kg rigid cube's bottom face, in line with the body's centre of mass,
/// so the push turns nothing. The same scene with the cube replaced by one free 2 kg node there
/// must give the same motion: the flying node's path and the body's velocity against the node's,
/// to rounding (bound 1e-10 m and m/s: the body's velocity comes from its centre, the node's from
/// its own place), over half a second that takes in the whole bounce.
#[test]
fn riding_end_pushes_the_body_as_a_node() {
    let centre = Vec3::new(0.0, 5.0, 0.0);
    let run = |body: bool| -> (Vec<Vec3>, Vec<Vec3>, u32) {
        let mut w = joined();
        let mass = 2.0;
        let bottom = centre - Vec3::new(0.0, 0.5, 0.0);
        let (target, slot) = if body {
            let bottom_mass = mass / 100.0;
            let mut nodes: Vec<(Vec3, Real)> = (0..8)
                .map(|k| {
                    let s = |bit: u32| if k & bit != 0 { 0.5 } else { -0.5 };
                    (centre + Vec3::new(s(1), s(2), s(4)), (mass - bottom_mass) / 8.0)
                })
                .collect();
            nodes.push((bottom, bottom_mass));
            let (s, ids) = segment_of(&mut w, &nodes, 0.1);
            (ids[8], Some(w.make_rigid(&[s]).expect("a cube")))
        } else {
            (w.add_node(bottom, 1.0 / mass, 0.1).index, None)
        };
        let flyer = w.add_node(bottom - Vec3::new(0.0, 0.5, 0.0), 1.0, 0.1).index;
        w.vel[flyer as usize] = Vec3::new(0.0, 4.0, 0.0);
        flag(&mut w, false, &[target, flyer]);
        let (mut path, mut vel, mut contacts) = (Vec::new(), Vec::new(), 0);
        for _ in 0..30 {
            contacts += step_with_rule(&mut w, SubstepRule::DEFAULT).craft_contacts;
            path.push(w.pos[flyer as usize]);
            vel.push(match slot {
                Some(s) => w.body_vel[s as usize],
                None => w.vel[target as usize],
            });
        }
        (path, vel, contacts)
    };
    let (body_path, body_vel, body_contacts) = run(true);
    let (node_path, node_vel, node_contacts) = run(false);
    assert!(body_contacts > 0 && body_contacts == node_contacts, "contacts {body_contacts} {node_contacts}");
    let (mut worst_x, mut worst_v): (Real, Real) = (0.0, 0.0);
    for i in 0..30 {
        worst_x = worst_x.max((body_path[i] - node_path[i]).length());
        worst_v = worst_v.max((body_vel[i] - node_vel[i]).length());
    }
    println!("riding end: worst path {worst_x:e} m, worst velocity {worst_v:e} m/s, {body_contacts} contacts");
    assert!(worst_x <= 1e-10 && worst_v <= 1e-10, "path {worst_x:e}, velocity {worst_v:e}");
    // The push did reach the body: its upward speed beats the fall.
    assert!(body_vel[29].y > -9.81 * 0.5 + 1.0, "body velocity {:?}", body_vel[29]);
}

/// A block sliding on a block stops where Coulomb friction says: a 1 kg node at 2 m/s on a flat
/// beam held by pins slides `v² / (2 μ g)` = 0.408 m at μ = 0.5. Bound 2%. The beam's free end
/// is 1000 kg on two stiff beams to pins, so it sags 0.1 mm and the top is level to 2e-5.
#[test]
fn block_on_block_stops_at_mu() {
    let mu = 0.5;
    let v0 = 2.0;
    let mut w = joined();
    let p1 = w.add_node(Vec3::new(-3.0, 5.0, 0.0), 0.0, 0.1).index;
    let f = w.add_node(Vec3::new(3.0, 5.0, 0.0), 1e-3, 0.1).index;
    let p2 = w.add_node(Vec3::new(3.0, 4.0, 0.0), 0.0, 0.1).index;
    let p3 = w.add_node(Vec3::new(3.0, 5.0, 1.0), 0.0, 0.1).index;
    let top = beam(&mut w, p1, f);
    beam(&mut w, f, p2);
    beam(&mut w, f, p3);
    let block = w.add_node(Vec3::new(-1.5, 5.2, 0.0), 1.0, 0.1).index;
    w.vel[block as usize] = Vec3::new(v0, 0.0, 0.0);
    flag(&mut w, false, &[block]);
    flag(&mut w, true, &[top]);
    w.collide.contact = Some((mu, 2.0));
    let x0 = w.pos[block as usize].x;
    let mut contacts = 0;
    for _ in 0..90 {
        contacts += step_with_rule(&mut w, SubstepRule::DEFAULT).craft_contacts;
    }
    let slid = w.pos[block as usize].x - x0;
    let want = v0 * v0 / (2.0 * mu * 9.81);
    let err = (slid - want).abs() / want;
    println!("block on block: slid {slid:.5} m, Coulomb {want:.5} m, off by {:.3}%, {contacts} contacts", err * 100.0);
    assert_eq!(contacts, 90, "in contact every step");
    assert!(err <= 0.02, "slid {slid}, want {want}");
    assert!(w.vel[block as usize].length() < 1e-6, "stopped: {:?}", w.vel[block as usize]);
    assert!((w.pos[block as usize].y - 5.2).abs() < 1e-3, "rests on top: {:?}", w.pos[block as usize]);
}

/// A separating pair gets no pull: two spheres listed by the search (just touching, and 1 mm
/// apart) and moving apart step exactly as the same spheres with no collide flags.
#[test]
fn separating_pair_gets_no_pull() {
    for gap in [0.0, 0.001] {
        let run = |flags: bool| -> (Vec<Vec3>, u32) {
            let mut w = joined();
            let a = w.add_node(Vec3::new(0.0, 5.0, 0.0), 1.0, 0.2).index;
            let b = w.add_node(Vec3::new(0.4 + gap, 5.1, 0.0), 0.5, 0.2).index;
            // b is placed off the x axis; put it exactly at the gap along the line between them.
            let d = w.pos[b as usize] - w.pos[a as usize];
            w.pos[b as usize] = w.pos[a as usize] + d * ((0.4 + gap) / d.length());
            w.vel[a as usize] = Vec3::new(-0.5, 0.0, 0.0);
            w.vel[b as usize] = Vec3::new(0.3, 0.1, 0.0);
            if flags {
                flag(&mut w, false, &[a, b]);
            }
            let mut contacts = 0;
            let mut out = Vec::new();
            for _ in 0..10 {
                contacts += step_with_rule(&mut w, SubstepRule::DEFAULT).craft_contacts;
                out.push(w.pos[a as usize]);
                out.push(w.pos[b as usize]);
                out.push(w.vel[a as usize]);
                out.push(w.vel[b as usize]);
            }
            (out, contacts)
        };
        let (with, contacts) = run(true);
        let (without, _) = run(false);
        assert!(contacts > 0, "gap {gap}: the pair was listed and solved");
        assert_eq!(with, without, "gap {gap}: a separating pair moved");
    }
}

fn rec(kind: u32, a: u32, b: u32, f: [Real; 6]) -> Command {
    Command { kind, a, b, reserved: 0, f }
}

/// The contact scene that test/craft-contact.test.ts builds from the same commands: two spheres
/// meeting off-centre, the settings sent, both pushed for the first step.
fn hash_scene() -> Vec<Command> {
    vec![
        rec(CMD_ADD_NODE, 0, 0, [0.0, 5.0, 0.0, 1.0, 0.3, 0.0]),
        rec(CMD_ADD_NODE, 0, 0, [1.2, 5.3, 0.1, 0.4, 0.25, 0.0]),
        rec(CMD_SET_COLLIDE, 0, 0, [3.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_SET_CONTACT, 0, 0, [0.3, 1.5, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_ADD_FORCE, 0, 0, [180.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
        rec(CMD_ADD_FORCE, 1, 0, [-150.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
    ]
}

/// Pinned: the hash after 60 steps of the scene. test/craft-contact.test.ts pins the same number
/// in WebAssembly.
pub const CONTACT_HASH: u64 = 0xa6d5_1ed7_e2c9_8dc7;

#[test]
fn contact_scene_hash_is_pinned() {
    let mut w = joined();
    let mut results = Vec::new();
    assert_eq!(apply_commands(&mut w, &hash_scene(), &mut results), 0, "a command was rejected");
    let mut contacts = 0;
    for _ in 0..60 {
        contacts += step_with_rule(&mut w, SubstepRule::DEFAULT).craft_contacts;
    }
    let h = state_hash(&w);
    println!("contact scene: {contacts} contacts, hash {h:#018x}");
    assert!(contacts > 0);
    assert_eq!(h, CONTACT_HASH, "the contact scene's hash moved");
}

/// A sleeping craft touched by a live one wakes before the solve (phase 8.6): an 8 kg cube on one
/// segment falls asleep in free fall, then a lone 1 kg node falling beside it drifts into it at
/// 0.5 m/s. On the step the pair is first listed the cube's segment wakes with
/// [`WAKE_CRAFT`], the vessels' contact begins and the contact is solved in that same step; the
/// wake keeps the momentum to 1e-12.
#[test]
fn sleeping_craft_touched_by_a_live_one_wakes_before_the_solve() {
    let mut w = joined();
    let nodes: Vec<(Vec3, Real)> = (0..8)
        .map(|k| {
            let s = |bit: u32| if k & bit != 0 { 0.5 } else { -0.5 };
            (Vec3::new(s(1), 100.0 + s(2), s(4)), 1.0)
        })
        .collect();
    let (seg, cube) = segment_of(&mut w, &nodes, 0.1);
    for i in 0..8u32 {
        for bit in [1u32, 2, 4] {
            if i & bit == 0 {
                beam(&mut w, cube[i as usize], cube[(i | bit) as usize]);
            }
        }
    }
    // Face diagonals hold the cube's shape.
    for (a, b) in [(0, 3), (4, 7), (0, 5), (2, 7), (0, 6), (1, 7)] {
        beam(&mut w, cube[a], cube[b]);
    }
    let lone = w.add_node(Vec3::new(-1.7, 99.5, -0.5), 1.0, 0.1).index;
    w.vel[lone as usize] = Vec3::new(0.5, 0.0, 0.0);
    let mut all = cube.clone();
    all.push(lone);
    flag(&mut w, false, &all);
    w.set_sleeping(true);
    let mut woke = None;
    for s in 0..240u32 {
        let was_asleep = w.sleep.asleep.get(seg as usize).is_some_and(|&a| a != 0);
        w.events.clear();
        let stats = step_with_rule(&mut w, SubstepRule::DEFAULT);
        let wake = w.events.iter().position(|e| e.kind == EVENT_WAKE && e.index == seg);
        if let Some(at) = wake {
            assert!(was_asleep, "step {s}: the cube woke without having slept");
            assert_eq!(w.events[at].value, WAKE_CRAFT as Real, "step {s}: woken by the craft contact");
            let began = w.events.iter().position(|e| e.kind == EVENT_CONTACT_BEGAN).expect("the contact began this step");
            assert!(at < began, "the wake event comes before the contact-began event");
            assert!(stats.craft_contacts > 0, "step {s}: the contact was solved in the step the cube woke");
            assert_eq!(w.sleep.checks.len(), 1);
            let c = &w.sleep.checks[0];
            let p = c.momentum_before.length();
            let dp = (c.momentum_after - c.momentum_before).length();
            println!("craft wake at step {s}: momentum {p:.6} kg m/s, changed by {dp:e}");
            assert!(dp <= 1e-12 * p.max(1.0), "the wake moved the momentum by {dp:e}");
            woke = Some(s);
            break;
        }
        assert_eq!(stats.craft_contacts, 0, "step {s}: contact before the cube woke");
    }
    let s = woke.expect("the cube should sleep, then wake when the node reaches it");
    assert!(s > 60, "the cube slept before the touch (woke at step {s})");
}

/// The joined island's substep count is the larger of the two craft's (phase 8.6): a stiff light
/// dumbbell and a soft heavy one, touching, are one island solved at the stiff one's count.
#[test]
fn joined_island_takes_the_larger_substep_count() {
    let dumbbell = |w: &mut World, x: Real, inv: Real, compliance: Real| -> (u32, u32) {
        let a = w.add_node(Vec3::new(x, 5.0, 0.0), inv, 0.2).index;
        let b = w.add_node(Vec3::new(x, 6.0, 0.0), inv, 0.2).index;
        let rest = 1.0;
        w.add_beam(a, b, BeamSpec { rest, compliance, ..STIFF });
        (a, b)
    };
    // (x, inverse mass, compliance): stiff and light, soft and heavy, 2 cm into each other (under
    // one step's recovery, so a contact and not a ghost, phase 8.7).
    let crafts: [(Real, Real, Real); 2] = [(0.0, 10.0, 1e-8), (0.38, 0.1, 1e-4)];
    let first = |which: &[usize]| -> StepStatsLite {
        let mut w = joined();
        let mut ids = Vec::new();
        for &k in which {
            let (x, inv, c) = crafts[k];
            let (a, b) = dumbbell(&mut w, x, inv, c);
            ids.extend([a, b]);
        }
        flag(&mut w, false, &ids);
        let s = step_with_rule(&mut w, SubstepRule::DEFAULT);
        StepStatsLite { islands: s.islands, max_substeps: s.max_substeps, beam_solves: s.beam_solves, contacts: s.craft_contacts }
    };
    let (stiff, soft, both) = (first(&[0]), first(&[1]), first(&[0, 1]));
    println!("substeps: stiff {} alone, soft {} alone, joined {} ({} beam solves)", stiff.max_substeps, soft.max_substeps, both.max_substeps, both.beam_solves);
    assert!(stiff.max_substeps > soft.max_substeps, "the scene needs two different counts");
    assert_eq!(both.islands, 1, "touching, the two dumbbells are one island");
    assert!(both.contacts > 0);
    assert_eq!(both.max_substeps, stiff.max_substeps);
    // One island: both beams solved at the larger count.
    assert_eq!(both.beam_solves, 2 * stiff.max_substeps as u64);
}

struct StepStatsLite {
    islands: u32,
    max_substeps: u32,
    beam_solves: u64,
    contacts: u32,
}

/// The 16.1 follow-up (plan 016, phase 16.2): the ghost pass drops ghosted pairs from the list
/// before the craft wake reads it by index with flags made for the unfiltered list. Scene: the
/// sleeping cube of the test above, a lone node drifting into its corner at 0.2 m/s (under
/// [`beam_core::sleep::CONTACT_WAKE_SPEED`], so only a new touch wakes it), and optionally two
/// nodes far away, 10 cm deep in each other from spawn, one pinned and one hung by a stiff beam
/// from another pin (unflagged): a ghost that never ends (both vessels hold a pin, so neither is
/// moved), whose pair sorts first. The cube must wake on the step the touch is first listed
/// with or without the unrelated ghost.
#[test]
fn unrelated_ghost_does_not_hide_a_new_touch() {
    let run = |ghost: bool| -> (Option<u32>, usize) {
        let mut w = joined();
        let mut all = Vec::new();
        if ghost {
            all.push(w.add_node(Vec3::new(50.0, 100.0, 0.0), 0.0, 0.1).index);
            all.push(w.add_node(Vec3::new(50.1, 100.0, 0.0), 1.0, 0.1).index);
            let hook = w.add_node(Vec3::new(50.1, 101.0, 0.0), 0.0, 0.1).index;
            beam(&mut w, all[1], hook);
        }
        let nodes: Vec<(Vec3, Real)> = (0..8)
            .map(|k| {
                let s = |bit: u32| if k & bit != 0 { 0.5 } else { -0.5 };
                (Vec3::new(s(1), 100.0 + s(2), s(4)), 1.0)
            })
            .collect();
        let (seg, cube) = segment_of(&mut w, &nodes, 0.1);
        for i in 0..8u32 {
            for bit in [1u32, 2, 4] {
                if i & bit == 0 {
                    beam(&mut w, cube[i as usize], cube[(i | bit) as usize]);
                }
            }
        }
        for (a, b) in [(0, 3), (4, 7), (0, 5), (2, 7), (0, 6), (1, 7)] {
            beam(&mut w, cube[a], cube[b]);
        }
        let lone = w.add_node(Vec3::new(-1.5, 99.5, -0.5), 1.0, 0.1).index;
        w.vel[lone as usize] = Vec3::new(0.2, 0.0, 0.0);
        all.extend_from_slice(&cube);
        all.push(lone);
        flag(&mut w, false, &all);
        w.set_sleeping(true);
        let mut first_listed = None;
        let mut slept = false;
        for s in 0..400u32 {
            w.events.clear();
            step_with_rule(&mut w, SubstepRule::DEFAULT);
            slept |= w.sleep.asleep.get(seg as usize).is_some_and(|&a| a != 0);
            let touch = w.craft_pairs().iter().any(|p| p.a == lone || p.b == lone);
            if touch && first_listed.is_none() {
                first_listed = Some(s);
                let woke = w.events.iter().any(|e| e.kind == EVENT_WAKE && e.index == seg);
                assert!(slept, "the cube never slept before the touch");
                return (if woke { Some(s) } else { None }, w.collide.ghosts.len());
            }
        }
        panic!("the lone node never reached the cube (ghost {ghost})");
    };
    let (plain, g0) = run(false);
    let (with_ghost, g1) = run(true);
    println!("new touch wake: no ghost {plain:?} ({g0} ghosts), unrelated ghost {with_ghost:?} ({g1} ghosts)");
    assert_eq!(g0, 0);
    assert_eq!(g1, 1, "the pinned pair should be a standing ghost");
    assert!(plain.is_some(), "control: the new touch did not wake the cube");
    assert!(with_ghost.is_some(), "an unrelated ghost hid the new touch from the craft wake");
}
