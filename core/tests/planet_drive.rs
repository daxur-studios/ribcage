//! Round planets, phase 20.6 (plan 020): driving round and landing on the far side.
//!
//! - R7: the wheel-unit rover drives a great circle of the 250 m planet (the x–y plane through the
//!   north pole), over the hilly ground of `planet_hills` covered in soft soil, crossing the four face
//!   seams at 45°, 135°, 225° and 315°. The host's follow rule keeps the fine patch under it: whole
//!   spacing moves on the anchor face, and a re-anchor that carries the dents (`CMD_SET_DEFORM_GRID`
//!   with `b = 1`) once it is well onto the next face. It ends back within 5 m of its start, never
//!   parks on the way, and at every seam its rear wheels' rut is there on both sides with no step.
//! - The legs hopper hops from the north pole to the far side and lands, once in vacuum and once
//!   with air: nothing on it sleeps or parks in flight, nothing breaks, and its leg sliders stay
//!   inside their 0.35 m stroke.
//! - One hash on two runs, for a drive over the first seam and for the hop.
//!
//! The craft come from their recordings (`mech-unit.rcrd`, `mech-legs.rcrd`) without their world
//! commands, centred at the pole as `tests/parked.rs` places them. The driver and the pilot are
//! test code, the host's part: they read positions and send commands, as a page would. Their
//! arithmetic may use trig; the core's may not.

#[path = "support/parts.rs"]
mod parts;
#[path = "support/planet_hills.rs"]
mod planet_hills;
#[path = "support/tape.rs"]
mod tape;

use beam_core::body::NO_BODY;
use beam_core::command::*;
use beam_core::event::{EVENT_BREAK, EVENT_JOINT_BROKEN, EVENT_PARK, EVENT_SLEEP};
use beam_core::park::NODE_PARKED;
use beam_core::planet_ground::{face_of, face_uv, face_w, PlanetGround, PATCH_N};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::world::{World, NODE_ALIVE, NODE_FROZEN};
use parts::{cmd, records};

const R: Real = 250.0;
const N: u32 = 129;
const G0: Real = 9.81;
const PI: Real = std::f64::consts::PI;
const DT: Real = 1.0 / 60.0;
const DU: Real = 1.0 / 1024.0;

const LEGS: &[u8] = include_bytes!("../../test/fixtures/mech-legs.rcrd");
const UNIT: &[u8] = include_bytes!("../../test/fixtures/mech-unit.rcrd");

/// The rover's soft soil: stiffness, damping, friction, bearing, max depth. The rover presses
/// about 12 kPa a wheel on its 0.12 m footprint, under the mech scenes' sand (50 kPa) and the
/// ground tests' mud (40 kPa), so its ground bears 10 kPa and ruts a few centimetres.
const SOFT: [Real; 5] = [1.0e6, 1.0e4, 0.5, 10e3, 0.3];

fn centre() -> Vec3 {
    Vec3::new(0.0, -R, 0.0)
}

fn unit(v: Vec3) -> Vec3 {
    v * (1.0 / v.length())
}

fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut res = Vec::new();
    apply_commands(w, cmds, &mut res);
    for (c, r) in cmds.iter().zip(&res) {
        assert!(*r != REJECTED, "a command of kind {} was rejected", c.kind);
    }
    res
}

// ---- Recordings --------------------------------------------------------------------------------

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}

/// A recording's per-step command lists: `[0]` the setup, `[k]` sent before step `k`.
fn lists(bytes: &[u8]) -> Vec<Vec<Command>> {
    assert_eq!(&bytes[0..4], b"RCRD");
    let steps = u32_at(bytes, 16) as usize;
    let cps = u32_at(bytes, 24) as usize;
    let mut o = 40 + cps * 8;
    let mut out = Vec::with_capacity(steps + 1);
    for _ in 0..=steps {
        let n = u32_at(bytes, o) as usize;
        o += 4;
        out.push(records(&bytes[o..o + n * COMMAND_BYTES]));
        o += n * COMMAND_BYTES;
    }
    out
}

/// World commands the recordings carry that the scenes here set themselves.
const WORLD_KINDS: [u32; 11] = [
    CMD_SET_TERRAIN,
    CMD_TERRAIN_HEIGHTS,
    CMD_SET_SLEEPING,
    CMD_SET_AIR,
    CMD_SET_SURFACE,
    CMD_SURFACE_CELLS,
    CMD_SET_DEFORM_GRID,
    CMD_MOVE_DEFORM_GRID,
    CMD_SET_WATER,
    CMD_ADD_WAVE,
    CMD_SET_CONTACT,
];

fn craft_lists(bytes: &[u8]) -> Vec<Vec<Command>> {
    lists(bytes).into_iter().map(|l| l.into_iter().filter(|c| !WORLD_KINDS.contains(&c.kind)).collect()).collect()
}

// ---- The scene -------------------------------------------------------------------------------

/// A lone craft from `bytes`, centred on the north pole of the hilly 250 m planet (soft soil on
/// every cell when `soft`), with air when `air`; parking on. Returns the world, the node count and the
/// recording's lists.
fn scene(bytes: &[u8], soft: bool, air: bool) -> (World, u32, Vec<Vec<Command>>) {
    let l = craft_lists(bytes);
    let h = planet_hills::hills(N as usize, R, planet_hills::SEED);
    let mut cmds = planet_hills::planet_with(R, G0, N, &h, 0.8);
    if soft {
        cmds.push(cmd(CMD_SET_SURFACE, 1, 0, &SOFT));
        // Every cell row 1: sixteen base-8 digits of 1 per float, 96 cells a record.
        let ones = ((1u64 << 48) - 1) as Real / 7.0;
        let cells = 6 * (N - 1) * (N - 1);
        let mut first = 0;
        while first < cells {
            let count = (cells - first).min(96);
            cmds.push(cmd(CMD_SURFACE_CELLS, first, count, &[ones; 6]));
            first += count;
        }
    }
    // The default air is sea-level density at every height, so "no air" is said outright.
    let rho0 = if air { AIR_RHO } else { 0.0 };
    cmds.push(cmd(CMD_SET_AIR, 0, 0, &[rho0, AIR_H, 0.0, 0.0, 0.0, 340.0]));
    cmds.push(cmd(CMD_SET_CONTACT, 0, 0, &[0.5, 2.0]));
    let first_craft = cmds.len();
    cmds.extend(l[0].iter().copied());
    let nodes = l[0].iter().filter(|c| c.kind == CMD_ADD_NODE).count() as u32;
    // Centre it on the pole: its nodes' mean across the ground moves to the origin.
    let (mut o, mut count) = (Vec3::ZERO, 0.0);
    for c in cmds[first_craft..].iter().filter(|c| c.kind == CMD_ADD_NODE) {
        o = o + Vec3::new(c.f[0], 0.0, c.f[2]);
        count += 1.0;
    }
    let o = o * (1.0 / count);
    cmds.push(cmd(CMD_SET_MOVE, 0, 0, &[-o.x, 0.0, -o.z, 0.0, 0.0, 0.0]));
    for i in 0..nodes {
        cmds.push(cmd(CMD_MOVE_VESSEL, i, 1, &[o.x, 0.0, o.z]));
    }
    cmds.push(cmd(CMD_SET_SLEEPING, 2, 0, &[]));
    let mut w = World::new();
    tape::on(&mut w);
    apply(&mut w, &cmds);
    (w, nodes, l)
}

fn ground(w: &World) -> &PlanetGround {
    w.planet_ground.as_ref().unwrap()
}

/// Mass, centre and velocity of the first `n` nodes (loose nodes, then each body once).
fn com(w: &World, n: u32) -> (Real, Vec3, Vec3) {
    let (mut m, mut x, mut v) = (0.0, Vec3::ZERO, Vec3::ZERO);
    let mut bodies: Vec<u32> = Vec::new();
    for i in 0..n as usize {
        if w.node_flags[i] & NODE_ALIVE == 0 {
            continue;
        }
        let b = w.node_body[i];
        if b == NO_BODY {
            if w.inv_mass[i] > 0.0 {
                let mi = 1.0 / w.inv_mass[i];
                m += mi;
                x = x + w.pos[i] * mi;
                v = v + w.vel[i] * mi;
            }
        } else if !bodies.contains(&b) {
            bodies.push(b);
            let mb = w.body_mass[b as usize];
            m += mb;
            x = x + w.body_centre[b as usize] * mb;
            v = v + w.body_vel[b as usize] * mb;
        }
    }
    (m, x * (1.0 / m), v * (1.0 / m))
}

fn sleeping(w: &World, n: u32) -> bool {
    (0..n as usize).any(|i| w.node_flags[i] & (NODE_PARKED | NODE_FROZEN) != 0)
}

// ---- The patch follower ----------------------------------------------------------------------

/// The host's rule for the fine patch (phase 20.6): centred on the craft when placed; moved by
/// whole spacings once the craft is [`MOVE_AT`] spacings off centre, as far as the reach allows;
/// re-anchored on the craft's own face, carrying the dents, once the craft is [`REANCHOR_PAST`]
/// spacings past the anchor face's edge.
struct Follower {
    face: usize,
    u0: Real,
    v0: Real,
    moves: u32,
    reanchors: u32,
}

const MOVE_AT: i64 = 16;
const REANCHOR_PAST: Real = 32.0;
const HALF: Real = (PATCH_N / 2) as Real;

impl Follower {
    fn corner(u: Real) -> Real {
        ((u / DU).floor() - HALF) * DU
    }

    fn start(w: &mut World, p: Vec3) -> Follower {
        let d = p - centre();
        let face = face_of(d);
        let (u, v) = face_uv(face, d).unwrap();
        let (u0, v0) = (Self::corner(u), Self::corner(v));
        apply(w, &[cmd(CMD_SET_DEFORM_GRID, face as u32, 0, &[u0, v0, DU])]);
        Follower { face, u0, v0, moves: 0, reanchors: 0 }
    }

    fn follow(&mut self, w: &mut World, p: Vec3) {
        let d = p - centre();
        let past = match face_uv(self.face, d) {
            Some((u, v)) => u.abs().max(v.abs()) > 1.0 + REANCHOR_PAST * DU,
            None => true,
        };
        if past {
            let face = face_of(d);
            let (u, v) = face_uv(face, d).unwrap();
            let (u0, v0) = (Self::corner(u), Self::corner(v));
            assert!(ground(w).patch_ok(face as u32, u0, v0, DU));
            apply(w, &[cmd(CMD_SET_DEFORM_GRID, face as u32, 1, &[u0, v0, DU])]);
            *self = Follower { face, u0, v0, moves: self.moves, reanchors: self.reanchors + 1 };
            return;
        }
        let (u, v) = face_uv(self.face, d).unwrap();
        let di = ((u - self.u0) / DU).floor() as i64 - HALF as i64;
        let dj = ((v - self.v0) / DU).floor() as i64 - HALF as i64;
        if di.abs() < MOVE_AT && dj.abs() < MOVE_AT {
            return;
        }
        // As far as the reach allows, each way on its own.
        let g = ground(w);
        let mut mi = di;
        while mi != 0 && !g.patch_move_ok(mi, 0) {
            mi -= mi.signum();
        }
        let mut mj = dj;
        while mj != 0 && !g.patch_move_ok(mi, mj) {
            mj -= mj.signum();
        }
        if mi == 0 && mj == 0 {
            return;
        }
        apply(w, &[cmd(CMD_MOVE_DEFORM_GRID, 0, 0, &[mi as Real, mj as Real])]);
        self.u0 += mi as Real * DU;
        self.v0 += mj as Real * DU;
        self.moves += 1;
    }
}

// ---- The rover lap -----------------------------------------------------------------------------

/// The rover's wheel units: (joint, hub a, hub b). Joints 0 and 3 steer (the front, +x); joints 0
/// and 1 are on the +z side, whose spin is negative forward.
const WHEELS: [(u32, u32, u32); 4] = [(0, 44, 45), (1, 70, 71), (2, 96, 97), (3, 122, 123)];
/// Drive speed, m/s, and the recording's 2 rad/s on its 0.45 m wheels.
const SPEED: Real = 8.0;
const WHEEL_R: Real = 0.45;
const WHEELBASE: Real = 2.0;
/// The lane keeper's natural frequency, rad/s, and its steering limit, rad.
const LANE_W: Real = 0.5;
const STEER_MAX: Real = 0.35;
/// The seams the lap crosses, as lap angles.
const SEAMS: [Real; 4] = [0.25 * PI, 0.75 * PI, 1.25 * PI, 1.75 * PI];

fn hub(w: &World, k: usize) -> Vec3 {
    let (_, a, b) = WHEELS[k];
    (w.pos[a as usize] + w.pos[b as usize]) * 0.5
}

/// The lap angle of `d` from `s0` about `n`, in `(−π, π]`.
fn angle(s0: Vec3, n: Vec3, d: Vec3) -> Real {
    let d = unit(d);
    s0.cross(d).dot(n).atan2(s0.dot(d))
}

#[derive(Debug, Default)]
struct RutCheck {
    min_depth: Real,
    mean_depth: Real,
    seam_step: Real,
    samples: usize,
}

/// How far behind the rear wheel its rut is read, in steps (2 m at [`SPEED`]): past the wheel, and
/// still on the patch, which reaches only about 6 m behind the rover where its cells are smallest.
const RUT_LAG: usize = 15;

/// The rut's depth below the face grid at `d` (from the centre), as the patch has it now.
fn rut_depth(g: &PlanetGround, d: Vec3) -> Real {
    g.base_at(d).0 - g.height_along(d)
}

/// The ground's height step across the seam between `a` and `b` (from the centre, on two faces):
/// bisected to the face change, then read on both sides.
fn seam_step(g: &PlanetGround, a: Vec3, b: Vec3) -> Real {
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..80 {
        let mid = 0.5 * (lo + hi);
        if face_of(a + (b - a) * mid) == face_of(a) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    (g.height_along(a + (b - a) * lo) - g.height_along(a + (b - a) * hi)).abs()
}

/// The rut along the rear wheel's track within 5 m of one seam: its depths, read [`RUT_LAG`]
/// steps behind the wheel, and the height step where the track crosses the seam.
fn rut_at_seam(depths: &[Real], seam_step: Real) -> RutCheck {
    let min_depth = depths.iter().cloned().fold(Real::INFINITY, Real::min);
    let mean_depth = depths.iter().sum::<Real>() / depths.len() as Real;
    RutCheck { min_depth, mean_depth, seam_step, samples: depths.len() }
}

struct Lap {
    closest: Real,
    /// The most any re-anchor made the rut behind the rear wheel shallower, m.
    carry_loss: Real,
    steps: u64,
    moves: u32,
    reanchors: u32,
    ruts: Vec<RutCheck>,
    max_lateral: Real,
    hash: u64,
    parks: usize,
}

/// Drives the rover round: settles, drives at [`SPEED`] in the x–y plane, keeping the lane and the
/// patch, until `until` radians of lap (or a full lap and the closest approach to the start).
fn drive(until: Real) -> Lap {
    let (mut w, n, l) = scene(UNIT, true, false);
    // Settle 240 steps with the recording's step-1 commands (steering held straight).
    let p0 = com(&w, n).1;
    let mut follower = Follower::start(&mut w, p0);
    for k in 1..=240 {
        if let Some(list) = l.get(k) {
            apply(&mut w, list);
        }
        step(&mut w);
        w.events.clear();
    }
    let c = centre();
    let (_, start, _) = com(&w, n);
    let up0 = unit(start - c);
    let front0 = (hub(&w, 0) + hub(&w, 3)) * 0.5;
    let rear0 = (hub(&w, 1) + hub(&w, 2)) * 0.5;
    let f0 = unit(front0 - rear0);
    assert!(f0.x > 0.99, "the rover faces +x: {f0:?}");
    let nrm = unit(up0.cross(f0));
    let s0 = up0;
    let spin = SPEED / WHEEL_R;
    let mut drive_cmds = Vec::new();
    for (j, _, _) in WHEELS {
        let sign = if j < 2 { -1.0 } else { 1.0 };
        drive_cmds.push(cmd(CMD_SET_UNIT_SPIN, j, 0, &[sign * spin, 400.0]));
    }
    apply(&mut w, &drive_cmds);

    let mut lap = 0.0;
    let mut last = 0.0;
    let mut closest = Real::INFINITY;
    // The rear wheel's track (lap angle, place), and the rut read behind it near the seam ahead.
    let mut track: std::collections::VecDeque<(Real, Vec3)> = std::collections::VecDeque::new();
    let mut near: Vec<Real> = Vec::new();
    let mut step_at = Real::NAN;
    let mut carry_loss: Real = 0.0;
    let mut seam = 0;
    let mut ruts = Vec::new();
    let mut max_lateral: Real = 0.0;
    let mut parks = 0;
    let window = 20.0 / R;
    let mut steps = 0;
    while steps < 30_000 {
        let (_, p, v) = com(&w, n);
        let d = p - c;
        let a = angle(s0, nrm, d);
        let mut da = a - last;
        if da > PI {
            da -= 2.0 * PI;
        } else if da < -PI {
            da += 2.0 * PI;
        }
        lap += da;
        last = a;
        if (lap - 2.0 * PI).abs() < window {
            closest = closest.min((p - start).length());
        }
        if lap > until || lap > 2.0 * PI + window {
            break;
        }
        // Lane keeping: steer to bring the plane distance and its rate to zero.
        let up = unit(d);
        let fwd = unit((hub(&w, 0) + hub(&w, 3)) * 0.5 - (hub(&w, 1) + hub(&w, 2)) * 0.5);
        let left = up.cross(fwd);
        let e = d.dot(nrm);
        let edot = v.dot(nrm);
        max_lateral = max_lateral.max(e.abs());
        let speed = v.length().max(1.0);
        let want = -(LANE_W * LANE_W * e + 2.0 * LANE_W * edot);
        let delta = (left.dot(nrm) * want * WHEELBASE / (speed * speed)).clamp(-STEER_MAX, STEER_MAX);
        apply(&mut w, &[cmd(CMD_SET_JOINT_TARGET, 0, 1, &[delta, 1.5, 3000.0]), cmd(CMD_SET_JOINT_TARGET, 3, 1, &[delta, 1.5, 3000.0])]);
        // The rut not yet read, before and after any re-anchor: the carry may never make it shallower.
        let ra0 = follower.reanchors;
        let before: Vec<Real> = track.iter().map(|(_, q)| rut_depth(ground(&w), *q - c)).collect();
        follower.follow(&mut w, p);
        if follower.reanchors != ra0 {
            for ((_, q), b) in track.iter().zip(&before) {
                carry_loss = carry_loss.max(b - rut_depth(ground(&w), *q - c));
            }
        }
        step(&mut w);
        steps += 1;
        parks += w.events.iter().filter(|e| e.kind == EVENT_PARK).count();
        w.events.clear();
        // The rear wheel's lap angle: the rover's, plus the wheel's offset from it (wrapped).
        let r = hub(&w, 1);
        let mut off = angle(s0, nrm, r - c) - a;
        if off > PI {
            off -= 2.0 * PI;
        } else if off < -PI {
            off += 2.0 * PI;
        }
        track.push_back((lap + off, r));
        if track.len() <= RUT_LAG {
            continue;
        }
        let (ra, rp) = track.pop_front().unwrap();
        let Some(&(_, next)) = track.front() else { continue };
        if seam >= SEAMS.len() {
            continue;
        }
        let g = ground(&w);
        if (ra - SEAMS[seam]).abs() <= 5.0 / R {
            near.push(rut_depth(g, rp - c));
            if face_of(rp - c) != face_of(next - c) {
                step_at = seam_step(g, rp - c, next - c);
            }
        }
        if ra > SEAMS[seam] + 5.0 / R {
            ruts.push(rut_at_seam(&near, step_at));
            near.clear();
            step_at = Real::NAN;
            seam += 1;
        }
    }
    tape::save(&mut w, if until.is_finite() { "drive-seam-250" } else { "drive-lap-250" });
    Lap { closest, steps, carry_loss, moves: follower.moves, reanchors: follower.reanchors, ruts, max_lateral, hash: state_hash(&w), parks }
}

#[test]
fn r7_the_rover_drives_round_the_planet_and_back() {
    let lap = drive(Real::INFINITY);
    println!(
        "lap: {} steps ({:.1} s), back within {:.3} m of the start, lane error up to {:.3} m, patch moves {}, re-anchors {} (rut lost {:.1e} m), parks {}",
        lap.steps,
        lap.steps as Real * DT,
        lap.closest,
        lap.max_lateral,
        lap.moves,
        lap.reanchors,
        lap.carry_loss,
        lap.parks
    );
    for (k, r) in lap.ruts.iter().enumerate() {
        println!(
            "seam {k}: rut over {} samples, depth {:.4} m mean, {:.4} m least, step at the seam {:.3e} m",
            r.samples, r.mean_depth, r.min_depth, r.seam_step
        );
    }
    assert!(lap.closest <= 5.0, "the rover ended {} m from its start", lap.closest);
    assert_eq!(lap.parks, 0, "the rover parked while driving");
    assert_eq!(lap.ruts.len(), 4, "the lap crossed {} seams", lap.ruts.len());
    assert!(lap.reanchors >= 4, "the patch was re-anchored {} times", lap.reanchors);
    assert!(lap.carry_loss <= 1e-12, "a re-anchor made the rut {} m shallower", lap.carry_loss);
    for (k, r) in lap.ruts.iter().enumerate() {
        assert!(r.samples > 20, "seam {k}: {} samples", r.samples);
        assert!(r.mean_depth > 0.002, "seam {k}: no rut ({} m)", r.mean_depth);
        assert!(r.min_depth > 0.001, "seam {k}: the rut has a gap ({} m least of {} m)", r.min_depth, r.mean_depth);
        assert!(r.seam_step <= 1e-9, "seam {k}: the rut steps {} m at the seam", r.seam_step);
    }
}

#[test]
fn the_drive_over_the_first_seam_gives_one_hash_on_two_runs() {
    let until = SEAMS[0] + 12.0 / R;
    let a = drive(until);
    let b = drive(until);
    println!("drive to {:.1}°: {} steps, hash {:016x}, re-anchors {}", until * 180.0 / PI, a.steps, a.hash, a.reanchors);
    assert!(a.reanchors >= 1);
    assert_eq!(a.steps, b.steps);
    assert_eq!(a.hash, b.hash);
}

/// Plan 038: the carry alone, without a rover. Narrow dents cross a seam at 40 offsets between the
/// two grids; no place inside both patches may end up shallower. The two grids cut the round ground
/// into different flats, up to 0.1 mm apart with no dent at all, so each place is judged against the
/// same two patches undented.
#[test]
fn a_narrow_dent_keeps_its_depth_across_a_seam() {
    const DEPTH: Real = 0.1;
    let (mut w, _, _) = scene(UNIT, true, false);
    let g = w.planet_ground.as_mut().unwrap();
    let n = PATCH_N;
    let dents: [(&str, fn(usize, usize) -> bool); 3] = [
        ("one vertex", |i, j| i % 7 == 3 && j % 7 == 3),
        ("a rut two vertices wide", |i, _| i % 16 < 2),
        ("a rut four vertices wide", |i, _| i % 16 < 4),
    ];
    for (name, hit) in dents {
        let mut total = 0;
        for trial in 0..40 {
            let k = trial as Real;
            let d = unit(Vec3::new(1.0, 0.98 + 0.00048 * k, 0.1 + 0.0031 * k));
            let (from, to) = (0, 2);
            assert_eq!(face_of(d), from);
            let place = |f: usize| {
                let (u, v) = face_uv(f, d).unwrap();
                (Follower::corner(u.clamp(-1.0, 1.0)), Follower::corner(v.clamp(-1.0, 1.0)))
            };
            let ((u, v), (u2, v2)) = (place(from), place(to));
            assert!(g.patch_ok(from as u32, u, v, DU) && g.patch_ok(to as u32, u2, v2, DU));
            // Every quarter spacing of the old patch that the new one covers too.
            let places: Vec<Vec3> = (0..16 * (n - 1) * (n - 1))
                .map(|q| unit(face_w(from, u + (q % (4 * (n - 1))) as Real * 0.25 * DU, v + (q / (4 * (n - 1))) as Real * 0.25 * DU)) * R)
                .filter(|&q| {
                    let inside = |x: Real, x0: Real| (1.0..=(n - 2) as Real).contains(&((x - x0) / DU));
                    face_uv(to, q).is_some_and(|(a, b)| inside(a, u2) && inside(b, v2))
                })
                .collect();
            let mut read = |dented: bool| {
                g.set_patch(from as u32, u, v, DU);
                if dented {
                    let p = g.patch.as_mut().unwrap();
                    for q in 0..n * n {
                        if hit(q % n, q / n) {
                            p.heights[q] -= DEPTH;
                        }
                    }
                }
                let before: Vec<Real> = places.iter().map(|&q| g.height_along(q)).collect();
                g.reanchor_patch(to as u32, u2, v2, DU, false);
                let after: Vec<Real> = places.iter().map(|&q| g.height_along(q)).collect();
                (before, after)
            };
            let (flat, dented) = (read(false), read(true));
            for q in 0..places.len() {
                let (was, now) = (flat.0[q] - dented.0[q], flat.1[q] - dented.1[q]);
                assert!(now >= was - 1e-12, "{name}, offset {trial}: a dent of {was} m became {now} m");
                total += (was > 0.01) as usize;
            }
        }
        assert!(total > 10_000, "{name}: only {total} dented places");
    }
}

// ---- The hop -----------------------------------------------------------------------------------

/// The hopper's engine (thruster 0, tail 57, head 58), its pod's top ring and tip.
const ENGINE_TAIL: usize = 57;
const TIP: usize = 48;
const RING: [u32; 4] = [40, 42, 44, 46];
/// The leg sliders: (joint, a0, b0, a1); travel `−0.35 … 0` along `a0 → a1`.
const SLIDERS: [(u32, usize, usize, usize); 4] = [(1, 73, 75, 74), (3, 96, 98, 97), (5, 119, 121, 120), (7, 142, 144, 143)];
const STROKE: Real = 0.35;
/// Attitude thrusters' force each, N, and the pilot's gains (N·m per rad, N·m per rad/s).
const RCS: Real = 12_000.0;
const KP: Real = 1.5e5;
const KD: Real = 1.2e5;
/// Launch: lift to this clearance, then boost along this flight path angle; aim the vacuum
/// landing this far round.
const LIFT_TO: Real = 25.0;
const CLIMB: Real = 15.0 * PI / 180.0;
const AIM: Real = 182.0 * PI / 180.0;
/// The air of the air hop: a thin air for a 250 m world (at sea-level density the drag caps a
/// ballistic hop near 90° round), and its scale height.
const AIR_RHO: Real = 0.1;
const AIR_H: Real = 8500.0;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Phase {
    Settle,
    Lift,
    Boost,
    Coast,
    Land,
    Down,
}

struct Hop {
    landed_at: Real,
    flight_steps: u64,
    max_alt: Real,
    touchdown_speed: Real,
    min_stroke: Real,
    breaks: usize,
    slept_in_flight: bool,
    parked_after: bool,
    hash: u64,
}

/// Where a vacuum orbit through `r`, `v` (from the centre) meets radius `rl` on the way down, as a
/// unit direction; none when it never comes down to `rl`.
fn vacuum_landing(r: Vec3, v: Vec3, rl: Real) -> Option<Vec3> {
    let mu = G0 * R * R;
    let h = r.cross(v);
    let e = v.cross(h) * (1.0 / mu) - unit(r);
    let p = h.length_squared() / mu;
    let el = e.length();
    if el < 1e-9 {
        return None;
    }
    let cosn = (p / rl - 1.0) / el;
    if !(-1.0..=1.0).contains(&cosn) {
        return None;
    }
    let sinn = -(1.0 - cosn * cosn).sqrt();
    let pp = e * (1.0 / el);
    let qq = unit(h).cross(pp);
    Some(pp * cosn + qq * sinn)
}

/// Where a point mass from `r`, `v` (from the centre) comes down to radius `rl`, as a unit
/// direction, with inverse-square gravity and drag `kd ρ(h)/ρ0 |v| v` (density falling with
/// scale height `AIR_H`): stepped at 0.05 s for at most 900 s. None when it never comes down.
fn drag_landing(mut r: Vec3, mut v: Vec3, rl: Real, kd: Real) -> Option<Vec3> {
    let mu = G0 * R * R;
    let dt = 0.05;
    for _ in 0..18_000 {
        let rr = r.length();
        let rho = (-(rr - R) / AIR_H).exp();
        let a = r * (-mu / (rr * rr * rr)) - v * (kd * rho * v.length());
        v = v + a * dt;
        let next = r + v * dt;
        if next.length() < rl && v.dot(next) < 0.0 {
            return Some(unit(next));
        }
        r = next;
    }
    None
}

fn stroke(w: &World, s0: &[Real; 4]) -> [Real; 4] {
    let mut out = [0.0; 4];
    for (k, (_, a0, b0, a1)) in SLIDERS.iter().enumerate() {
        let axis = unit(w.pos[*a1] - w.pos[*a0]);
        out[k] = (w.pos[*b0] - w.pos[*a0]).dot(axis) - s0[k];
    }
    out
}

fn hop(air: bool) -> Hop {
    let (mut w, n, l) = scene(LEGS, false, air);
    let c = centre();
    // Attitude thrusters on the top ring: +x, −x, +z, −z.
    let [p40, p42, p44, p46] = RING;
    let ids = apply(
        &mut w,
        &[
            cmd(CMD_ADD_THRUSTER, p44, p40, &[RCS]),
            cmd(CMD_ADD_THRUSTER, p40, p44, &[RCS]),
            cmd(CMD_ADD_THRUSTER, p46, p42, &[RCS]),
            cmd(CMD_ADD_THRUSTER, p42, p46, &[RCS]),
        ],
    );
    let engine_max = 80_000.0;
    let s0 = {
        let mut s = [0.0; 4];
        for (k, (_, a0, b0, a1)) in SLIDERS.iter().enumerate() {
            s[k] = (w.pos[*b0] - w.pos[*a0]).dot(unit(w.pos[*a1] - w.pos[*a0]));
        }
        s
    };
    let throttle = |w: &mut World, k: u32, t: Real| {
        apply(w, &[cmd(CMD_SET_THROTTLE, k, 0, &[t.clamp(0.0, 1.0)])]);
    };
    let mut phase = Phase::Settle;
    let mut k: u64 = 0;
    let (mut s_dir, mut fwd, mut rest_h) = (Vec3::ZERO, Vec3::ZERO, 0.0);
    let (mut max_alt, mut touchdown_speed, mut min_stroke) = (0.0 as Real, 0.0, 0.0 as Real);
    let (mut breaks, mut slept, mut flight_steps) = (0, false, 0u64);
    let mut down_at = 0;
    let parked_after;
    // The drag the pilot measures in the boost (air only): the last step's velocity, force and
    // gravity, and the running sum of `kd` samples.
    let mut last: Option<(Vec3, Vec3, Vec3)> = None;
    let (mut kd_sum, mut kd_n) = (0.0 as Real, 0u32);
    loop {
        k += 1;
        assert!(k < 20_000, "the hop never ended (phase {phase:?})");
        // The recording's own script (its legs swing out and back from step 301) is not this
        // flight's: only its settling steps are replayed.
        if phase == Phase::Settle {
            if let Some(list) = l.get(k as usize) {
                apply(&mut w, list);
            }
        }
        let (m, p, v) = com(&w, n);
        let d = p - c;
        let up = unit(d);
        let g = G0 * R * R / d.length_squared();
        let clear = d.length() - R - ground(&w).height_along(d) - rest_h;
        let axis = unit(w.pos[TIP] - w.pos[ENGINE_TAIL]);
        let a_max = engine_max / m;
        if let Some((v0, f0, g0v)) = last.take() {
            let speed = v0.length();
            if air && phase == Phase::Boost && speed > 10.0 {
                let drag = (v - v0) * (1.0 / DT) - g0v - f0 * (1.0 / m);
                let rho = (-(d.length() - R) / AIR_H).exp();
                kd_sum += -drag.dot(unit(v0)) / (speed * speed * rho);
                kd_n += 1;
            }
        }
        // What the engine should do this step: a wanted acceleration, or none.
        let mut want: Option<Vec3> = None;
        match phase {
            Phase::Settle => {
                if k == 300 {
                    rest_h = d.length() - R - ground(&w).height_along(d);
                    s_dir = up;
                    // Forward: +x across the pole, the great circle of the lap.
                    fwd = unit(Vec3::new(1.0, 0.0, 0.0) - up * up.x);
                    phase = Phase::Lift;
                }
            }
            Phase::Lift => {
                want = Some((up * 10.0 - v) * 1.0 + up * g);
                if clear > LIFT_TO {
                    phase = Phase::Boost;
                }
            }
            Phase::Boost => {
                let dir = fwd * CLIMB.cos() + up * CLIMB.sin();
                let goal = dir * (v.length() + 10.0);
                want = Some((goal - v) * 1.0 + up * g);
                // The predicted landing; "never comes down" counts as past the aim.
                let at = if !air {
                    Some(vacuum_landing(d, v, R + rest_h))
                } else if kd_n >= 30 {
                    Some(drag_landing(d, v, R + rest_h, kd_sum / kd_n as Real))
                } else {
                    None
                };
                if let Some(None) = at {
                    phase = Phase::Coast;
                }
                if let Some(Some(at)) = at {
                    let nrm = unit(s_dir.cross(fwd));
                    let mut ang = angle(s_dir, nrm, at);
                    if ang < -0.5 {
                        ang += 2.0 * PI;
                    }
                    if ang >= AIM {
                        phase = Phase::Coast;
                    }
                }
            }
            Phase::Coast | Phase::Land => {
                // Constant deceleration that stops the fall at the ground, the descent rate squared
                // over twice the clearance, with the sideways speed gone in half the time left;
                // in the last metres, upright and slow, with a gentle sideways trim.
                let vup = v.dot(up);
                let vh = v - up * vup;
                let h = (clear - 1.0).max(0.2);
                let a = if clear < 3.0 || vup > -0.5 {
                    let side = vh * -2.0;
                    let cap = 0.15 * g;
                    let side = if side.length() > cap { side * (cap / side.length()) } else { side };
                    up * ((-1.0 - vup) * 2.0 + g) + side
                } else {
                    let t_left = 2.0 * h / -vup;
                    up * (vup * vup / (2.0 * h) + g) - vh * (2.0 / t_left.max(0.5))
                };
                if phase == Phase::Coast && vup < -0.5 && clear > 3.0 && a.length() >= 0.8 * a_max {
                    phase = Phase::Land;
                }
                if phase == Phase::Land {
                    want = Some(a);
                    if clear < 0.3 {
                        touchdown_speed = v.length();
                        phase = Phase::Down;
                        down_at = k;
                    }
                } else {
                    // Coasting: hold the landing burn's direction, engine off.
                    want = Some(a * 1e-9);
                }
            }
            Phase::Down => {}
        }
        // The pilot: point the axis along the wanted acceleration (local up once down), gate the
        // engine on alignment.
        let target = match (phase, want) {
            (Phase::Settle, _) => None,
            (Phase::Down, _) => if k < down_at + 120 { Some(up) } else { None },
            // The attitude thrusters push the craft as well as turn it, so it coasts untouched
            // on the way up and turns for the landing burn only once it falls.
            (Phase::Coast, _) if v.dot(up) > 0.0 => None,
            (_, Some(a)) => Some(unit(a)),
            _ => Some(up),
        };
        let mut rcs = [0.0; 4];
        if let Some(t) = target {
            let e = axis.cross(t);
            let adot = (w.vel[TIP] - w.vel[ENGINE_TAIL]) * (1.0 / (w.pos[TIP] - w.pos[ENGINE_TAIL]).length());
            let omega = axis.cross(adot);
            let tau = e * KP - omega * KD;
            let lever = ((w.pos[p40 as usize] + w.pos[p44 as usize]) * 0.5 - p).dot(axis).max(0.5);
            let f = tau.cross(axis) * (1.0 / lever);
            let ex = unit(w.pos[p40 as usize] - w.pos[p44 as usize]);
            let ez = unit(w.pos[p42 as usize] - w.pos[p46 as usize]);
            let (fx, fz) = (f.dot(ex), f.dot(ez));
            rcs = [fx.max(0.0) / RCS, (-fx).max(0.0) / RCS, fz.max(0.0) / RCS, (-fz).max(0.0) / RCS];
        }
        for (j, id) in ids.iter().enumerate() {
            throttle(&mut w, *id, rcs[j]);
        }
        let engine = match (phase, want) {
            (Phase::Lift | Phase::Boost | Phase::Land, Some(a)) => {
                let align = axis.dot(unit(a));
                let gate = ((align - 0.90) / 0.08).clamp(0.0, 1.0);
                (a.length() / a_max).min(1.0) * gate
            }
            _ => 0.0,
        };
        throttle(&mut w, 0, engine);
        if air {
            let mut f = axis * (engine * engine_max);
            let pairs = [(p44, p40), (p40, p44), (p46, p42), (p42, p46)];
            for (j, (tail, head)) in pairs.iter().enumerate() {
                f = f + unit(w.pos[*head as usize] - w.pos[*tail as usize]) * (rcs[j].clamp(0.0, 1.0) * RCS);
            }
            last = Some((v, f, up * -g));
        }
        step(&mut w);
        let airborne = matches!(phase, Phase::Boost | Phase::Coast | Phase::Land) && clear > 0.5;
        if airborne {
            flight_steps += 1;
            max_alt = max_alt.max(clear);
            if sleeping(&w, n) || w.events.iter().any(|e| e.kind == EVENT_PARK || e.kind == EVENT_SLEEP) {
                slept = true;
            }
        }
        breaks += w.events.iter().filter(|e| e.kind == EVENT_BREAK || e.kind == EVENT_JOINT_BROKEN).count();
        w.events.clear();
        let s = stroke(&w, &s0);
        for x in s {
            min_stroke = min_stroke.min(x);
        }
        if phase == Phase::Down && k > down_at + 1200 {
            parked_after = (0..n as usize).any(|i| w.node_flags[i] & NODE_PARKED != 0);
            break;
        }
    }
    let (_, p, _) = com(&w, n);
    let nrm = unit(s_dir.cross(fwd));
    let mut landed_at = angle(s_dir, nrm, p - c);
    if landed_at < 0.0 {
        landed_at += 2.0 * PI;
    }
    tape::save(&mut w, if air { "hop-air-250" } else { "hop-vacuum-250" });
    Hop { landed_at, flight_steps, max_alt, touchdown_speed, min_stroke, breaks, slept_in_flight: slept, parked_after, hash: state_hash(&w) }
}

fn check_hop(name: &str, h: &Hop) {
    println!(
        "hop {name}: landed {:.1}° round, {} steps ({:.1} s) in flight, up to {:.1} m, touchdown {:.2} m/s, least stroke {:.3} m of {STROKE}, breaks {}, slept in flight {}, parked after {}, hash {:016x}",
        h.landed_at * 180.0 / PI,
        h.flight_steps,
        h.flight_steps as Real * DT,
        h.max_alt,
        h.touchdown_speed,
        h.min_stroke,
        h.breaks,
        h.slept_in_flight,
        h.parked_after,
        h.hash
    );
    assert!(h.landed_at > 150.0 * PI / 180.0 && h.landed_at < 210.0 * PI / 180.0, "{name}: landed {}° round", h.landed_at * 180.0 / PI);
    assert!(!h.slept_in_flight, "{name}: slept in flight");
    assert_eq!(h.breaks, 0, "{name}: something broke");
    assert!(h.min_stroke > -STROKE + 0.01, "{name}: the legs bottomed out ({} m)", h.min_stroke);
}

#[test]
fn the_hopper_hops_to_the_far_side_in_vacuum_and_lands() {
    let a = hop(false);
    check_hop("in vacuum", &a);
    let b = hop(false);
    assert_eq!(a.hash, b.hash, "two runs of the hop differ");
}

#[test]
fn the_hopper_hops_to_the_far_side_through_air_and_lands() {
    check_hop("through air", &hop(true));
}
