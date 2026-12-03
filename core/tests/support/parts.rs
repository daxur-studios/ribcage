//! Test-side scene building from part command bytes (`test/fixtures/*.cmds`): copies a part's
//! records into a scene, renumbered after what the scene already holds and turned about +y. The
//! same placing as `tests/dock.rs` (phase 8.7) and `test/dock.test.ts`; joints and drive targets (the
//! rover's) are renumbered too. Shared by `tests/stack.rs`.

#![allow(dead_code)]

use beam_core::command::{apply_commands, Command, COMMAND_BYTES, REJECTED};
use beam_core::real::{Real, Vec3};
use beam_core::world::World;

pub const TANK: &[u8] = include_bytes!("../../../test/fixtures/tank.cmds");
pub const POD: &[u8] = include_bytes!("../../../test/fixtures/pod.cmds");
pub const ROVER: &[u8] = include_bytes!("../../../test/fixtures/rover.cmds");
pub const RAFT: &[u8] = include_bytes!("../../../test/fixtures/raft.cmds");
const NONE: u32 = u32::MAX;
pub const UPRIGHT: (Real, Real) = (1.0, 0.0);

pub fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}

pub fn records(bytes: &[u8]) -> Vec<Command> {
    let w = std::mem::size_of::<Real>();
    (0..bytes.len() / COMMAND_BYTES)
        .map(|i| {
            let b = &bytes[i * COMMAND_BYTES..];
            let mut f = [0.0; 6];
            for (k, x) in f.iter_mut().enumerate() {
                *x = Real::from_le_bytes(b[16 + k * w..16 + (k + 1) * w].try_into().unwrap());
            }
            Command { kind: u32_at(b, 0), a: u32_at(b, 4), b: u32_at(b, 8), reserved: u32_at(b, 12), f }
        })
        .collect()
}

pub fn cmd(kind: u32, a: u32, b: u32, f: &[Real]) -> Command {
    let mut ff = [0.0; 6];
    ff[..f.len()].copy_from_slice(f);
    Command { kind, a, b, reserved: 0, f: ff }
}

/// What a scene holds so far, for numbering the next part's commands.
#[derive(Default, Clone, Copy)]
pub struct Counts {
    pub nodes: u32,
    pub beams: u32,
    pub segments: u32,
    pub compartments: u32,
    pub parts: u32,
    pub joints: u32,
    pub groups: u32,
}

/// A part's commands placed in a scene: turned about +y by the angle whose cosine and sine are
/// `turn` (no trigonometry runs here) and moved by `at`, its indices after `before`. Returns the
/// part's node indices.
pub fn place(out: &mut Vec<Command>, bytes: &[u8], before: &mut Counts, turn: (Real, Real), at: Vec3) -> Vec<u32> {
    let (c, s) = turn;
    place_by(out, bytes, before, [[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]], at)
}

/// [`place`] with any rotation `m` (rows; a proper rotation, so hull windings stay outward).
pub fn place_by(out: &mut Vec<Command>, bytes: &[u8], before: &mut Counts, m: [[Real; 3]; 3], at: Vec3) -> Vec<u32> {
    let c0 = *before;
    let node = |i: u32| i + c0.nodes;
    let seg = |i: u32| if i == NONE { NONE } else { i + c0.segments };
    let mut nodes = Vec::new();
    for mut c in records(bytes) {
        match c.kind {
            1 => {
                let p = [c.f[0], c.f[1], c.f[2]];
                let row = |r: [Real; 3]| r[0] * p[0] + r[1] * p[1] + r[2] * p[2];
                c.f[0] = row(m[0]) + at.x;
                c.f[1] = row(m[1]) + at.y;
                c.f[2] = row(m[2]) + at.z;
                nodes.push(before.nodes);
                before.nodes += 1;
            }
            2 => {
                c.a = node(c.a);
                c.b = node(c.b);
                before.beams += 1;
            }
            11 => {
                c.a = seg(c.a);
                before.segments += 1;
            }
            12 => {
                c.a = node(c.a);
                c.b = seg(c.b);
            }
            13 => {
                c.a = seg(c.a);
                c.b = seg(c.b);
            }
            30 => {
                c.a = node(c.a);
                c.b = node(c.b);
                c.f[0] = node(c.f[0] as u32) as Real;
                if c.f[1] >= 0.0 {
                    c.f[1] += c0.compartments as Real;
                }
                for e in &mut c.f[2..5] {
                    if *e > 0.0 {
                        *e += c0.beams as Real;
                    }
                }
            }
            15 => {
                c.a = node(c.a);
                c.b = node(c.b);
                for v in &mut c.f[0..4] {
                    *v = node(*v as u32) as Real;
                }
                before.joints += 1;
            }
            16 => c.a += c0.joints,
            31 => before.compartments += 1,
            32 => c.b += if c.a == 0 { c0.nodes } else { c0.beams },
            33 => {
                c.a = node(c.a);
                c.b = node(c.b);
                c.f[1] += c0.parts as Real;
            }
            36 => c.a = node(c.a), // structural damping (13.4): the node range moves with the part
            37 => before.groups += 1, // break groups (13.5b): numbered after the scene's earlier groups
            38 => {
                c.a += c0.groups;
                for v in &mut c.f[0..c.b as usize] {
                    *v += c0.beams as Real;
                }
            }
            49 => c.a = node(c.a), // part tag (16.1): the node moves with the part
            50 => {} // self-collision mode (16.3): no index
            other => panic!("the part has a command kind {other} this scene does not copy"),
        }
        out.push(c);
    }
    before.parts += 1;
    nodes
}

/// `CMD_SET_COLLIDE` records flagging slots `start..start + count` of nodes or beams, 144 to a
/// record (the bytes `CommandBatch.allCollide` writes, from any first slot).
pub fn collide_flags(beams: bool, start: u32, count: u32) -> Vec<Command> {
    (0..count)
        .step_by(144)
        .map(|k| {
            let mut f = [0.0; 6];
            for i in k..count.min(k + 144) {
                f[((i - k) / 24) as usize] += (2.0 as Real).powi(((i - k) % 24) as i32);
            }
            Command { kind: 32, a: beams as u32, b: start + k, reserved: 0, f }
        })
        .collect()
}

/// Flat rock, 65 × 65 cells of 0.5 m from −16 m, friction 0.8.
pub fn rock() -> Vec<Command> {
    vec![cmd(7, 65, 65, &[-16.0, -16.0, 0.5, 0.8])]
}

/// Centre of mass, its velocity and the mass of `nodes`.
pub fn com(w: &World, nodes: &[u32]) -> (Vec3, Vec3, Real) {
    let (mut m, mut x, mut v) = (0.0, Vec3::ZERO, Vec3::ZERO);
    for &i in nodes {
        let mi = 1.0 / w.inv_mass[i as usize];
        m += mi;
        x = x + w.pos[i as usize] * mi;
        v = v + w.vel[i as usize] * mi;
    }
    (x * (1.0 / m), v * (1.0 / m), m)
}

pub fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut res = Vec::new();
    apply_commands(w, cmds, &mut res);
    assert!(res.iter().all(|&r| r != REJECTED), "a command was rejected");
    res
}

pub fn world_of(cmds: &[Command]) -> World {
    let mut w = World::new();
    apply(&mut w, cmds);
    w
}

