//! Plan 025, phase 25.4: packing a vessel for rails. A packed vessel leaves the solve and the
//! contact search, frozen as it is; the host carries its rigid state (`Pack::list`) and unpacks it
//! where its own path says, with a velocity and spin of its choosing.
//!
//! Expected values come from the rule: a packed vessel does not move at all (bit for bit); unpack
//! is a rigid move plus a rigid velocity field, so lengths keep to rounding, the momentum is `M V`,
//! the spin is `I ω`, and the kinetic energy cannot exceed what the vessel had (its internal
//! ringing is dropped, nothing is added).

#[path = "support/flat_truss.rs"]
#[allow(dead_code)]
mod flat_truss;

use beam_core::command::{apply_commands, Command, *};
use beam_core::event::{EVENT_BREAK, EVENT_JOINT_BROKEN};
use beam_core::pack::{NODE_PACKED, PACK_REALS};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::World;
use flat_truss::add_flat_truss;

const BAYS: u32 = 4;

fn cmd(kind: u32, a: u32, b: u32, f: &[Real]) -> Command {
    let mut ff = [0.0; 6];
    ff[..f.len()].copy_from_slice(f);
    Command { kind, a, b, reserved: 0, f: ff }
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut r = Vec::new();
    apply_commands(w, cmds, &mut r);
    r
}

fn pack(node: u32) -> Command {
    cmd(CMD_PACK_VESSEL, node, 0, &[])
}

fn unpack(node: u32, v: Vec3, s: Vec3) -> Command {
    cmd(CMD_UNPACK_VESSEL, node, 0, &[v.x, v.y, v.z, s.x, s.y, s.z])
}

fn set_move(shift: Vec3, rot: Vec3) -> Command {
    cmd(CMD_SET_MOVE, 0, 0, &[shift.x, shift.y, shift.z, rot.x, rot.y, rot.z])
}

/// A free truss 100 m up (pins released, 1 kg nodes), moving at `drift`, its tip plucked so it
/// rings and turns.
fn free_truss(drift: Vec3) -> World {
    let mut w = World::new();
    add_flat_truss(&mut w, 0.0, 100.0, BAYS, 1e-6, 0.0);
    w.inv_mass[0] = 1.0;
    w.inv_mass[1] = 1.0;
    let n = w.node_count() as usize;
    for i in 0..n {
        w.vel[i] = drift;
    }
    w.vel[n - 1] = w.vel[n - 1] + Vec3::new(0.0, 0.5, 1.0);
    w
}

/// Mass, momentum, angular momentum about the centre of mass, kinetic energy (1 kg nodes).
fn motion(w: &World) -> (Vec3, Vec3, Vec3, Real) {
    let n = w.node_count() as usize;
    let mut c = Vec3::ZERO;
    let mut p = Vec3::ZERO;
    for i in 0..n {
        c = c + w.pos[i];
        p = p + w.vel[i];
    }
    c = c * (1.0 / n as Real);
    let (mut l, mut e) = (Vec3::ZERO, 0.0 as Real);
    for i in 0..n {
        l = l + (w.pos[i] - c).cross(w.vel[i]);
        e += 0.5 * w.vel[i].dot(w.vel[i]);
    }
    (c, p, l, e)
}

fn lengths(w: &World) -> Vec<Real> {
    (0..w.beam_a.len()).map(|k| (w.pos[w.beam_a[k] as usize] - w.pos[w.beam_b[k] as usize]).length()).collect()
}

fn breaks(w: &World) -> usize {
    w.events.iter().filter(|e| e.kind == EVENT_BREAK || e.kind == EVENT_JOINT_BROKEN).count()
}

fn row_vec(r: &[Real; PACK_REALS], at: usize) -> Vec3 {
    Vec3::new(r[at], r[at + 1], r[at + 2])
}

/// P1: a ringing, drifting, turning truss packs; 600 steps later not one bit of it has moved;
/// unpacked in place with the record's velocity and spin, its momentum and spin are the packed
/// ones, its energy is no higher, and it flies on 600 steps with nothing broken.
#[test]
fn a_packed_truss_holds_still_and_unpacks_with_its_rigid_motion() {
    let mut w = free_truss(Vec3::new(40.0, 0.0, -3.0));
    for _ in 0..60 {
        step(&mut w);
    }
    let (c0, p0, l0, e0) = motion(&w);
    let h_before = state_hash(&w);
    assert_eq!(apply(&mut w, &[pack(3)]), vec![1]);
    assert_ne!(state_hash(&w), h_before, "packing shows in the hash");
    assert_eq!(w.pack.list.len(), 1);
    let r = w.pack.list[0];
    assert_eq!(r[0], 0.0, "the record names the lowest node");
    let m = r[2];
    assert_eq!(m, w.node_count() as Real, "1 kg a node");
    assert!((row_vec(&r, 3) - c0).length() < 1e-12, "the centre");
    assert!((row_vec(&r, 6) * m - p0).length() < 1e-9, "the momentum");
    assert!((0..w.node_count()).all(|i| w.node_flags[i as usize] & NODE_PACKED != 0));
    let (pos, len0) = (w.pos.clone(), lengths(&w));
    for _ in 0..600 {
        step(&mut w);
    }
    assert_eq!(w.pos, pos, "packed: not one bit moved");
    assert!(w.vel.iter().all(|&v| v == Vec3::ZERO));
    let (v, s) = (row_vec(&r, 6), row_vec(&r, 9));
    assert_eq!(apply(&mut w, &[unpack(0, v, s)]), vec![1]);
    assert!(w.pack.list.is_empty() && (0..w.node_count()).all(|i| !w.node_packed(i)));
    assert_eq!(lengths(&w), len0, "in place: the shape is the packed one");
    let (_, p1, l1, e1) = motion(&w);
    println!("P1: momentum gap {:e}, spin gap {:e}, energy {e0} -> {e1}", (p1 - p0).length(), (l1 - l0).length());
    assert!((p1 - p0).length() < 1e-9, "momentum kept");
    assert!((l1 - l0).length() < 1e-9 * l0.length().max(1.0), "spin kept");
    assert!(e1 <= e0 + 1e-9, "no energy gained: {e0} -> {e1}");
    let before = breaks(&w);
    for _ in 0..600 {
        step(&mut w);
    }
    assert_eq!(breaks(&w), before, "nothing breaks after the unpack");
    let worst = lengths(&w).iter().zip(&len0).map(|(a, b)| (a - b).abs()).fold(0.0, Real::max);
    assert!(worst < 1e-3, "it rings no harder than a stiff truss does: {worst}");
}

/// P2: unpacked 1000 km away, turned 2 rad: the shape keeps to 1e-6 m, the centre is where the
/// host put it, and the velocity and spin are the host's (`M V`, `I' ω`).
#[test]
fn a_moved_and_turned_unpack_keeps_the_shape() {
    let mut w = free_truss(Vec3::new(10.0, 0.0, 0.0));
    for _ in 0..30 {
        step(&mut w);
    }
    assert_eq!(apply(&mut w, &[pack(0)]), vec![1]);
    let r = w.pack.list[0];
    let len0 = lengths(&w);
    let shift = Vec3::new(1.0e6, 250.0, -4.0e5);
    let (v, s) = (Vec3::new(7600.0, 0.0, 12.0), Vec3::new(0.0, 0.2, 0.0));
    let r2 = apply(&mut w, &[set_move(shift, Vec3::new(0.0, 2.0, 0.0)), unpack(0, v, s)]);
    assert_eq!(r2, vec![1, 1]);
    let worst = lengths(&w).iter().zip(&len0).map(|(a, b)| (a - b).abs()).fold(0.0, Real::max);
    println!("P2: shape off by {worst:e} m at 1000 km");
    assert!(worst < 1e-6, "the shape: {worst}");
    let (c, p, _, _) = motion(&w);
    assert!((c - (row_vec(&r, 3) + shift)).length() < 1e-6, "the centre is the host's");
    assert!((p - v * r[2]).length() < 1e-6, "the momentum is M V");
    for i in 0..w.node_count() as usize {
        let want = v + s.cross(w.pos[i] - c);
        assert!((w.vel[i] - want).length() < 1e-9, "node {i}: rigid velocity");
    }
    let before = breaks(&w);
    for _ in 0..600 {
        step(&mut w);
    }
    assert_eq!(breaks(&w), before, "nothing breaks at orbital speed after the unpack");
}

/// P3: refusals return 0 and change nothing.
#[test]
fn refusals_change_nothing() {
    // A truss on its pins cannot pack.
    let mut pinned = World::new();
    add_flat_truss(&mut pinned, 0.0, 100.0, BAYS, 1e-6, 0.0);
    let h = state_hash(&pinned);
    assert_eq!(apply(&mut pinned, &[pack(4)]), vec![REJECTED]);
    assert_eq!(state_hash(&pinned), h);

    let mut w = free_truss(Vec3::ZERO);
    step(&mut w);
    let n = w.node_count();
    let h = state_hash(&w);
    let r = apply(&mut w, &[pack(n), unpack(0, Vec3::ZERO, Vec3::ZERO)]);
    assert_eq!(r, vec![REJECTED, REJECTED], "out of range; not packed");
    assert_eq!(state_hash(&w), h);
    assert_eq!(apply(&mut w, &[pack(2)]), vec![1]);
    let h = state_hash(&w);
    let r = apply(&mut w, &[pack(5), unpack(1, Vec3::new(Real::NAN, 0.0, 0.0), Vec3::ZERO), unpack(1, Vec3::ZERO, Vec3::new(0.0, Real::INFINITY, 0.0))]);
    assert_eq!(r, vec![REJECTED, REJECTED, REJECTED], "already packed; not finite");
    assert_eq!(state_hash(&w), h);
}

/// P4: a packed vessel is a ghost: a live node flies through it with no contact, and the packed
/// node does not move. Unpacked, the same pass makes contact.
#[test]
fn a_live_craft_passes_through_a_packed_one() {
    let scene = |packed: bool| -> (u32, Vec3, Vec3) {
        let mut w = World::new();
        let setup = [
            cmd(CMD_ADD_NODE, 0, 0, &[0.0, 50.0, 0.0, 1.0, 0.3]),
            cmd(CMD_ADD_NODE, 0, 0, &[1.2, 50.0, 0.0, 0.4, 0.25]),
            cmd(CMD_SET_COLLIDE, 0, 0, &[3.0]),
            cmd(CMD_SET_CONTACT, 0, 0, &[0.3, 1.5]),
        ];
        assert!(apply(&mut w, &setup).iter().all(|&x| x != REJECTED));
        if packed {
            assert_eq!(apply(&mut w, &[pack(1)]), vec![1]);
        }
        w.vel[0] = Vec3::new(20.0, 0.0, 0.0);
        let mut contacts = 0;
        for _ in 0..30 {
            contacts += step_with_rule(&mut w, SubstepRule::DEFAULT).craft_contacts;
        }
        (contacts, w.pos[1], w.vel[0])
    };
    let (c, p1, _) = scene(true);
    assert_eq!(c, 0, "no contact with a packed vessel");
    assert_eq!(p1, Vec3::new(1.2, 50.0, 0.0), "the packed node never moved");
    let (c, _, _) = scene(false);
    assert!(c > 0, "the same pass unpacked does touch");
}

/// P5: a pack held across a save and load, and a replay of the same commands, give the same
/// hashes after every step; the unpack in the loaded world matches too.
#[test]
fn save_and_replay_mid_pack_keep_the_hash() {
    let run = || -> (World, Vec<u64>) {
        let mut w = free_truss(Vec3::new(3.0, 1.0, 0.0));
        let mut hashes = Vec::new();
        for s in 0..200 {
            if s == 40 {
                assert_eq!(apply(&mut w, &[pack(0)]), vec![1]);
            }
            if s == 150 {
                assert_eq!(apply(&mut w, &[set_move(Vec3::new(5.0, 0.0, 0.0), Vec3::new(0.3, 0.0, 0.0)), unpack(0, Vec3::new(1.0, 0.0, 0.0), Vec3::new(0.0, 0.0, 0.1))]), vec![1, 1]);
            }
            step(&mut w);
            hashes.push(state_hash(&w));
        }
        (w, hashes)
    };
    let (a, ha) = run();
    let (_, hb) = run();
    assert_eq!(ha, hb, "a replay gives the same hashes");
    let _ = a;
    // Save mid-pack, load, unpack both.
    let mut w = free_truss(Vec3::new(3.0, 1.0, 0.0));
    for _ in 0..40 {
        step(&mut w);
    }
    assert_eq!(apply(&mut w, &[pack(0)]), vec![1]);
    for _ in 0..20 {
        step(&mut w);
    }
    let saved = w.save();
    let mut l = World::load(&saved).expect("load");
    assert_eq!(l.save(), saved);
    assert_eq!(state_hash(&l), state_hash(&w));
    for x in [&mut w, &mut l] {
        assert_eq!(apply(x, &[unpack(0, Vec3::new(2.0, 0.0, 0.0), Vec3::ZERO)]), vec![1]);
    }
    for _ in 0..100 {
        step(&mut w);
        step(&mut l);
        assert_eq!(state_hash(&l), state_hash(&w));
    }
}

// ---- a craft on rigid bodies ------------------------------------------------------------------

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}

/// The setup list (step 0) of a committed recording, sleep and air commands left out.
fn setup_of(bytes: &[u8]) -> Vec<Command> {
    let cps = u32_at(bytes, 24) as usize;
    let o = 40 + cps * 8;
    let n = u32_at(bytes, o) as usize;
    let w = std::mem::size_of::<Real>();
    (0..n)
        .map(|i| {
            let b = &bytes[o + 4 + i * COMMAND_BYTES..];
            let mut f = [0.0; 6];
            for (k, x) in f.iter_mut().enumerate() {
                *x = Real::from_le_bytes(b[16 + k * w..16 + (k + 1) * w].try_into().unwrap());
            }
            Command { kind: u32_at(b, 0), a: u32_at(b, 4), b: u32_at(b, 8), reserved: u32_at(b, 12), f }
        })
        .filter(|c| !matches!(c.kind, 7 | 8 | 17))
        .collect()
}

/// Momentum of the live loose nodes and bodies.
fn body_momentum(w: &World) -> Vec3 {
    let mut p = Vec3::ZERO;
    for i in 0..w.node_count() as usize {
        if w.node_alive(i as u32) && w.node_body[i] == beam_core::body::NO_BODY && w.inv_mass[i] != 0.0 {
            p = p + w.vel[i] * (1.0 / w.inv_mass[i]);
        }
    }
    for b in 0..w.body_centre.len() {
        if w.body_alive(b as u32) {
            p = p + w.body_vel[b] * w.body_mass[b];
        }
    }
    p
}

/// P6: the rigid hard-landing hopper (bodies) packs in its fall, holds every body bit for bit,
/// and unpacks with its bodies moving rigidly; the momentum is kept and the run replays.
#[test]
fn a_craft_on_bodies_packs_and_unpacks() {
    let run = || -> (World, Vec<u64>) {
        let mut w = World::new();
        let setup = setup_of(include_bytes!("../../test/fixtures/hard-landing-rigid.rcrd"));
        assert!(apply(&mut w, &setup).iter().all(|&x| x != REJECTED), "the setup");
        for _ in 0..10 {
            step(&mut w);
        }
        let p0 = body_momentum(&w);
        assert_eq!(apply(&mut w, &[pack(0)]), vec![1]);
        let r = w.pack.list[0];
        assert!((row_vec(&r, 6) * r[2] - p0).length() < 1e-9 * p0.length().max(1.0), "the record's momentum");
        assert!(w.body_centre.iter().enumerate().any(|(b, _)| w.body_alive(b as u32)), "the hopper has bodies");
        let (pos, centre, rot) = (w.pos.clone(), w.body_centre.clone(), w.body_rot.clone());
        for _ in 0..100 {
            step(&mut w);
        }
        assert_eq!(w.pos, pos);
        assert_eq!(w.body_centre, centre);
        assert_eq!(w.body_rot, rot);
        let (v, s) = (row_vec(&r, 6), row_vec(&r, 9));
        assert_eq!(apply(&mut w, &[unpack(0, v, s)]), vec![1]);
        let c = row_vec(&r, 3);
        for b in 0..w.body_centre.len() {
            if w.body_alive(b as u32) {
                assert!((w.body_vel[b] - (v + s.cross(w.body_centre[b] - c))).length() < 1e-12, "body {b}");
                assert_eq!(w.body_omega[b], s);
            }
        }
        assert!((body_momentum(&w) - p0).length() < 1e-9 * p0.length().max(1.0), "momentum kept");
        let mut hashes = Vec::new();
        for _ in 0..200 {
            step(&mut w);
            hashes.push(state_hash(&w));
        }
        (w, hashes)
    };
    let (_, a) = run();
    let (_, b) = run();
    assert_eq!(a, b, "the run replays");
}
