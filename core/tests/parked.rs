//! Round planets, phase 20.3 (plan 020): parked craft on an exact sphere.
//!
//! Six craft (two hoppers on legs, the wheel-unit rover, the catch tower holding its booster, a
//! stack of two tanks and a lone tank) are built at the north pole from their recordings, then
//! moved by the staged transform (brief D10), pivot the planet centre, to the six places: both
//! poles and four points on the equator. The ground is the planet's exact sphere and sleeping is
//! mode 2 (parking on).
//!
//! - R5, on planets of 100 m, 250 m and 1,000 km: every craft parks within 1.2 times the steps the
//!   same craft takes to park alone on flat rock (counted from its last command); it moved under
//!   1 mm in the 60 steps before it parked; nothing wakes in the 60 s after, and no node moves a
//!   single bit; a knock on one craft wakes that craft alone, and it parks again.
//! - R6: the first legs hopper alone at the north pole of the 1,000 km planet parks within 5% of
//!   the steps it takes on flat rock, rests within 1 mm of where it rests there, and sags no more.
//! - A craft asleep where it is parked is hurt by its first hit as a live one is (plan 038, 38.11).
//! - A parked craft woken by a throttle passes the milestone 5 switch test (the sleep scene of
//!   `tests/sleep.rs` on a 100 m planet's sphere).
//!
//! The crafts' recordings are renumbered the way `src/scale-merge.ts` merges scenes. The world
//! commands in them (terrain, air, sleeping, surfaces, the deform grid) are left out; the catch's
//! craft contact settings are set once for every scene here, flat references included. The parts
//! library has no crate, so the "stack of two crates" is the 8.7 stack of two tanks.

#[path = "support/parts.rs"]
mod parts;
#[path = "support/planet_hills.rs"]
mod planet_hills;
#[path = "support/tape.rs"]
mod tape;

use std::collections::VecDeque;
use std::sync::OnceLock;

use beam_core::body::NO_BODY;
use beam_core::command::*;
use beam_core::event::{EVENT_PARK, EVENT_UNPARK};
use beam_core::park::NODE_PARKED;
use beam_core::real::{Real, Vec3};
use beam_core::sim::step;
use beam_core::sleep::{SwitchCheck, WAKE_THRUST};
use beam_core::world::{World, NODE_ALIVE};
use parts::{cmd, records, rock, TANK};

const NONE: u32 = u32::MAX;
const G0: Real = 9.81;
const PI: Real = std::f64::consts::PI;

// ---- Recordings ------------------------------------------------------------------------------

const LEGS: &[u8] = include_bytes!("../../test/fixtures/mech-legs.rcrd");
const UNIT: &[u8] = include_bytes!("../../test/fixtures/mech-unit.rcrd");
const CATCH: &[u8] = include_bytes!("../../test/fixtures/mech-catch.rcrd");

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
    assert_eq!(o, bytes.len());
    out
}

/// World commands a craft's recording carries that the scenes here set themselves.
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

/// What a scene holds so far, for numbering the next craft's commands (`src/scale-merge.ts`).
#[derive(Default, Clone, Copy, Debug)]
struct Counts {
    nodes: u32,
    beams: u32,
    segments: u32,
    compartments: u32,
    parts: u32,
    joints: u32,
    groups: u32,
    elements: u32,
}

/// One command renumbered after `base`; `n` counts what it adds. A port of `Merger.add`.
fn renumber(mut c: Command, base: &Counts, n: &mut Counts, max_part: &mut i64) -> Command {
    let node = |i: u32| i + base.nodes;
    let nodef = |v: Real| (v as u32 + base.nodes) as Real;
    let seg = |i: u32| if i == NONE { NONE } else { i + base.segments };
    match c.kind {
        1 => n.nodes += 1,
        2 => {
            c.a = node(c.a);
            c.b = node(c.b);
            n.beams += 1;
        }
        5 | 6 | 36 | 49 => c.a = node(c.a),
        9 | 34 => {
            c.a = node(c.a);
            c.b = node(c.b);
        }
        11 => {
            c.a = seg(c.a);
            n.segments += 1;
        }
        12 => {
            c.a = node(c.a);
            c.b = seg(c.b);
        }
        13 => {
            c.a = seg(c.a);
            c.b = seg(c.b);
        }
        14 => c.a = seg(c.a),
        15 | 40 | 43 => {
            c.a = node(c.a);
            c.b = node(c.b);
            for v in &mut c.f[0..4] {
                *v = nodef(*v);
            }
            n.joints += 1;
        }
        16 | 39 | 41 | 44 | 45 => c.a += base.joints,
        42 => {
            c.a = node(c.a);
            c.b = node(c.b);
        }
        18 => c.a += base.beams,
        20 => n.elements += 1,
        21 => {
            c.a += base.elements;
            c.b = node(c.b);
        }
        22 => {
            c.a += base.elements;
            c.b = node(c.b);
            for v in &mut c.f[0..3] {
                *v = nodef(*v);
            }
        }
        23 => c.a += base.elements,
        30 => {
            c.a = node(c.a);
            c.b = node(c.b);
            c.f[0] = nodef(c.f[0]);
            if c.f[1] >= 0.0 && c.f[1] < 1e9 {
                c.f[1] += base.compartments as Real;
            }
            for e in &mut c.f[2..5] {
                if *e > 0.0 {
                    *e += base.beams as Real;
                }
            }
        }
        31 => n.compartments += 1,
        32 => c.b += if c.a == 0 { base.nodes } else { base.beams },
        33 => {
            c.a = node(c.a);
            c.b = node(c.b);
            *max_part = (*max_part).max(c.f[1] as i64);
            c.f[1] += base.parts as Real;
        }
        37 => n.groups += 1,
        38 => {
            c.a += base.groups;
            for v in &mut c.f[0..c.b as usize] {
                *v += base.beams as Real;
            }
        }
        50 => {}
        other => panic!("a craft command of kind {other} this scene does not copy"),
    }
    c
}

/// A craft in its own numbering: its setup and the commands sent before step `k`.
struct Craft {
    name: &'static str,
    setup: Vec<Command>,
    timeline: Vec<(u64, Vec<Command>)>,
}

impl Craft {
    /// Its last command's step: settling is counted from it.
    fn last_command(&self) -> u64 {
        self.timeline.iter().filter(|(_, l)| !l.is_empty()).map(|(k, _)| *k).max().unwrap_or(0)
    }
}

fn from_recording(name: &'static str, bytes: &[u8], last: usize) -> Craft {
    let l = lists(bytes);
    let keep = |v: &Vec<Command>| v.iter().filter(|c| !WORLD_KINDS.contains(&c.kind)).copied().collect::<Vec<_>>();
    Craft {
        name,
        setup: keep(&l[0]),
        timeline: (1..=last).map(|k| (k as u64, keep(&l[k]))).filter(|(_, v)| !v.is_empty()).collect(),
    }
}

/// Tank parts stacked ring on ring from the ground (`tests/stack.rs`): the bottom rings just over
/// their 0.215 m spheres, a stacked pair 5 mm apart.
fn tanks(levels: usize) -> Craft {
    const LIFT: Real = 0.22;
    const TANK_H: Real = 1.8;
    const RING_GAP: Real = 2.0 * 0.215 + 0.005;
    let mut setup = Vec::new();
    let mut n = Counts::default();
    for k in 0..levels {
        let base = n;
        let mut max_part = -1;
        for mut c in records(TANK) {
            if c.kind == 1 {
                c.f[1] += LIFT + k as Real * (TANK_H + RING_GAP);
            }
            setup.push(renumber(c, &base, &mut n, &mut max_part));
        }
        n.parts += (max_part + 1) as u32;
    }
    Craft { name: if levels == 1 { "tank" } else { "stack" }, setup, timeline: Vec::new() }
}

/// The six craft, in the order they take the six places.
fn crafts() -> Vec<Craft> {
    vec![
        from_recording("legs A", LEGS, 1),
        from_recording("legs B", LEGS, 1),
        from_recording("rover", UNIT, 1),
        // The catch replays until it holds the booster: arms closed, locked, booster released.
        from_recording("catch", CATCH, 300),
        tanks(2),
        tanks(1),
    ]
}

/// A craft added to a scene: its node range, and its timeline in scene numbering.
struct Placed {
    name: &'static str,
    nodes: std::ops::Range<u32>,
    last_command: u64,
}

/// Adds `craft` after `n`; `place` is the rotation vector that takes the north pole to its place
/// (pivot `centre`), or none to stay where it was built. Returns its range; its timeline goes into
/// `timeline` (indexed by step).
fn add(scene: &mut Vec<Command>, timeline: &mut Vec<Vec<Command>>, n: &mut Counts, craft: &Craft, place: Option<(Vec3, Vec3)>) -> Placed {
    let base = *n;
    let mut max_part = -1;
    for &c in &craft.setup {
        scene.push(renumber(c, &base, n, &mut max_part));
    }
    n.parts += (max_part + 1) as u32;
    for (k, list) in &craft.timeline {
        let k = *k as usize;
        if timeline.len() <= k {
            timeline.resize(k + 1, Vec::new());
        }
        let mut scratch = base;
        let mut mp = -1;
        for &c in list {
            timeline[k].push(renumber(c, &base, &mut scratch, &mut mp));
        }
    }
    // Every craft stands centred on its place: its nodes' mean across the ground moves to the
    // place's top (the origin when it has none), so it rests on the local top of the sphere, not
    // on the 8° slope its own layout's 14 m offset is from the pole of the 100 m planet.
    let (mut o, mut count) = (Vec3::ZERO, 0.0);
    for c in craft.setup.iter().filter(|c| c.kind == CMD_ADD_NODE) {
        o = o + Vec3::new(c.f[0], 0.0, c.f[2]);
        count += 1.0;
    }
    let o = o * (1.0 / count);
    let (rot, centre) = place.unwrap_or((Vec3::ZERO, Vec3::ZERO));
    // `x' = R (x − pivot) + pivot + shift`, pivot the centre plus `o` and shift `−o`.
    let pivot = centre + o;
    scene.push(cmd(CMD_SET_MOVE, 0, 0, &[-o.x, -o.y, -o.z, rot.x, rot.y, rot.z]));
    // One move per node: a vessel already moved under this transform refuses (result 0).
    for i in base.nodes..n.nodes {
        scene.push(cmd(CMD_MOVE_VESSEL, i, 1, &[pivot.x, pivot.y, pivot.z]));
    }
    Placed { name: craft.name, nodes: base.nodes..n.nodes, last_command: craft.last_command() }
}

/// Settings every scene here shares: the catch's craft contact (friction 0.5, recovery cap 2 m/s).
fn shared() -> Vec<Command> {
    vec![cmd(CMD_SET_CONTACT, 0, 0, &[0.5, 2.0])]
}

fn planet_ground(r: Real) -> Vec<Command> {
    vec![
        cmd(CMD_SET_PLANET, 0, 0, &[0.0, -r, 0.0, r, G0, 0.0]),
        cmd(CMD_SET_PLANET_GROUND, 0, 0, &[0.8]),
    ]
}

/// Applies `cmds`; asserts none was rejected. Moves may give 0 (the vessel already moved).
fn apply(w: &mut World, cmds: &[Command]) -> Vec<u32> {
    let mut res = Vec::new();
    apply_commands(w, cmds, &mut res);
    for (c, r) in cmds.iter().zip(&res) {
        assert!(*r != REJECTED, "a command of kind {} was rejected", c.kind);
    }
    res
}

/// A built scene: the world, the crafts' places and the merged timeline.
struct Scene {
    w: World,
    crafts: Vec<Placed>,
    timeline: Vec<Vec<Command>>,
}

fn build(ground: Vec<Command>, crafts: &[(&Craft, Option<(Vec3, Vec3)>)]) -> Scene {
    let mut cmds = ground;
    cmds.extend(shared());
    let mut timeline = Vec::new();
    let mut n = Counts::default();
    let mut placed = Vec::new();
    for (c, place) in crafts {
        let p = add(&mut cmds, &mut timeline, &mut n, c, *place);
        placed.push(p);
    }
    cmds.push(cmd(CMD_SET_SLEEPING, 2, 0, &[]));
    let mut w = World::new();
    tape::on(&mut w);
    let res = apply(&mut w, &cmds);
    // Every placed craft moved: at least one move of its range accepted.
    let moved = cmds.iter().zip(&res).filter(|(c, r)| c.kind == CMD_MOVE_VESSEL && **r == 1).count();
    let wanted = crafts.iter().filter(|(_, p)| p.is_some()).count();
    assert!(moved >= wanted, "{moved} vessel moves for {wanted} placed craft");
    Scene { w, crafts: placed, timeline }
}

/// The six places of a planet of radius `r` centred at `(0, −r, 0)`: rotation vectors taking the
/// north pole (the origin) to each, pivot the centre. The first craft stays at the north pole.
fn places(r: Real) -> [Option<(Vec3, Vec3)>; 6] {
    let c = Vec3::new(0.0, -r, 0.0);
    let h = 0.5 * PI;
    [
        None,
        Some((Vec3::new(PI, 0.0, 0.0), c)),   // south pole
        Some((Vec3::new(0.0, 0.0, -h), c)),   // equator, +x
        Some((Vec3::new(0.0, 0.0, h), c)),    // equator, −x
        Some((Vec3::new(h, 0.0, 0.0), c)),    // equator, +z
        Some((Vec3::new(-h, 0.0, 0.0), c)),   // equator, −z
    ]
}

// ---- Measuring -------------------------------------------------------------------------------

fn movable(w: &World, i: usize) -> bool {
    w.node_flags[i] & NODE_ALIVE != 0 && (w.node_body[i] != NO_BODY || w.inv_mass[i] != 0.0)
}

fn all_parked(w: &World, nodes: &std::ops::Range<u32>) -> bool {
    let mut any = false;
    for i in nodes.clone() {
        let i = i as usize;
        if movable(w, i) {
            any = true;
            if w.node_flags[i] & NODE_PARKED == 0 {
                return false;
            }
        }
    }
    any
}

fn craft_of(scene: &Scene, node: u32) -> usize {
    scene.crafts.iter().position(|c| c.nodes.contains(&node)).expect("an event on a craft")
}

/// One craft's settling: the step it parked for good, its steps from its last command, and how far
/// any of its nodes moved in the 60 steps before.
#[derive(Clone, Copy, Debug, Default)]
struct Settle {
    parked_at: u64,
    steps: u64,
    drift: Real,
}

const HISTORY: usize = 61;
const SETTLE_MAX: u64 = 6_000;

/// Steps `scene` until every craft is parked after its last command (at most [`SETTLE_MAX`]).
fn settle(scene: &mut Scene) -> Vec<Option<Settle>> {
    let n = scene.crafts.len();
    let mut out: Vec<Option<Settle>> = vec![None; n];
    let mut history: VecDeque<Vec<Vec3>> = VecDeque::new();
    let last = scene.crafts.iter().map(|c| c.last_command).max().unwrap_or(0);
    for k in 1..=SETTLE_MAX {
        if let Some(list) = scene.timeline.get(k as usize) {
            let list = list.clone();
            apply(&mut scene.w, &list);
        }
        history.push_back(scene.w.pos.clone());
        if history.len() > HISTORY + 1 {
            history.pop_front();
        }
        step(&mut scene.w);
        for (c, craft) in scene.crafts.iter().enumerate() {
            let parked = all_parked(&scene.w, &craft.nodes);
            if !parked || k <= craft.last_command {
                out[c] = None;
            } else if out[c].is_none() {
                // Parked at the start of step k: positions are those at the end of step k − 1
                // (the last history entry); the drift is over the 60 steps before.
                let now = history.back().unwrap();
                let then = &history[history.len().saturating_sub(HISTORY)];
                let drift = craft.nodes.clone().map(|i| (now[i as usize] - then[i as usize]).length()).fold(0.0, Real::max);
                out[c] = Some(Settle { parked_at: k, steps: k - craft.last_command, drift });
            }
        }
        if k > last && out.iter().all(|s| s.is_some()) {
            break;
        }
    }
    out
}

/// One craft alone on flat rock: its steps to park from its last command.
fn flat_settle(craft: &Craft) -> Settle {
    let mut scene = build(rock(), &[(craft, None)]);
    let s = settle(&mut scene)[0];
    s.unwrap_or_else(|| panic!("{} never parks on flat rock", craft.name))
}

fn flat_reference() -> &'static Vec<Settle> {
    static FLAT: OnceLock<Vec<Settle>> = OnceLock::new();
    FLAT.get_or_init(|| {
        crafts()
            .iter()
            .map(|c| {
                let s = flat_settle(c);
                println!("flat rock: {:7} parks {} steps after its last command, drift {:.3e} m", c.name, s.steps, s.drift);
                s
            })
            .collect()
    })
}

/// R5 on a planet of radius `r`.
fn r5(r: Real) {
    r5_on(r, planet_ground(r), places(r), &format!("parked-sphere-{r}"));
}

/// R5 on a planet of radius `r` with ground `ground`, the six craft at `pl`.
fn r5_on(r: Real, ground: Vec<Command>, pl: [Option<(Vec3, Vec3)>; 6], tape_name: &str) {
    let flat = flat_reference();
    let all = crafts();
    let list: Vec<_> = all.iter().zip(pl).collect();
    let mut scene = build(ground, &list);
    let settled = settle(&mut scene);
    for (c, s) in settled.iter().enumerate() {
        let name = scene.crafts[c].name;
        let s = s.unwrap_or_else(|| panic!("R={r}: {name} never parks"));
        let limit = (1.2 * flat[c].steps as Real).ceil() as u64;
        println!(
            "R5 R={r}: {name:7} parks at step {}, {} steps after its last command (flat {}, limit {limit}), drift {:.3e} m",
            s.parked_at,
            s.steps, flat[c].steps, s.drift
        );
        assert!(s.steps <= limit, "R={r}: {name} took {} steps to park, flat {}", s.steps, flat[c].steps);
        assert!(s.drift < 1e-3, "R={r}: {name} drifted {} m in the 60 steps before parking", s.drift);
    }

    // 60 s parked: no wake, not one bit of movement.
    let before = scene.w.pos.clone();
    let mut unparks = 0;
    for _ in 0..3_600 {
        step(&mut scene.w);
        unparks += scene.w.events.iter().filter(|e| e.kind == EVENT_UNPARK).count();
    }
    let moved = (0..before.len()).filter(|&i| scene.w.pos[i] != before[i]).count();
    println!("R5 R={r}: 60 s parked: {unparks} wakes, {moved} nodes moved");
    assert_eq!(unparks, 0, "R={r}: a parked craft woke in 60 s");
    assert_eq!(moved, 0, "R={r}: a parked node moved");

    // A knock on each craft in turn wakes it alone, and it parks again.
    let centre = Vec3::new(0.0, -r, 0.0);
    for c in 0..scene.crafts.len() {
        let range = scene.crafts[c].nodes.clone();
        let name = scene.crafts[c].name;
        let i = range.clone().find(|&i| movable(&scene.w, i as usize)).unwrap();
        let up = scene.w.pos[i as usize] - centre;
        let up = up * (1.0 / up.length());
        apply(&mut scene.w, &[cmd(CMD_ADD_FORCE, i, 0, &[up.x * 200.0, up.y * 200.0, up.z * 200.0])]);
        let mut woke = vec![0usize; scene.crafts.len()];
        let mut again = None;
        for k in 1..=1_200u64 {
            step(&mut scene.w);
            for e in scene.w.events.iter().filter(|e| e.kind == EVENT_UNPARK) {
                woke[craft_of(&scene, e.index)] += 1;
            }
            for (o, other) in scene.crafts.iter().enumerate() {
                if o != c {
                    assert!(all_parked(&scene.w, &other.nodes), "R={r}: the knock on {name} woke {}", other.name);
                }
            }
            if k > 1 && all_parked(&scene.w, &range) {
                again = Some(k);
                break;
            }
        }
        println!("R5 R={r}: knock on {name:7}: wakes per craft {woke:?}, parked again after {again:?} steps");
        assert!(woke[c] >= 1, "R={r}: the knock did not wake {name}");
        assert_eq!(woke.iter().sum::<usize>(), woke[c], "R={r}: the knock on {name} woke another craft");
        assert!(again.is_some(), "R={r}: {name} did not park again within 20 s");
    }
    tape::save(&mut scene.w, tape_name);
}

#[test]
fn r5_six_craft_park_on_a_100_m_planet() {
    r5(100.0);
}

#[test]
fn r5_six_craft_park_on_a_250_m_planet() {
    r5(250.0);
}

#[test]
fn r5_six_craft_park_on_a_1000_km_planet() {
    r5(1.0e6);
}

/// R6: the first legs hopper alone at the north pole of the 1,000 km planet against flat rock.
#[test]
fn r6_a_hopper_on_a_1000_km_planet_parks_like_on_flat_rock() {
    let r = 1.0e6;
    let all = crafts();
    let legs = &all[0];
    let mut flat = build(rock(), &[(legs, None)]);
    let fs = settle(&mut flat)[0].expect("the hopper parks on flat rock");
    let mut round = build(planet_ground(r), &[(legs, None)]);
    let rs = settle(&mut round)[0].expect("the hopper parks on the planet");
    let off = (rs.steps as Real - fs.steps as Real).abs() / fs.steps as Real;
    let nodes = round.crafts[0].nodes.clone();
    let centre = Vec3::new(0.0, -r, 0.0);
    let (mut worst, mut sag): (Real, Real) = (0.0, 0.0);
    for i in nodes.clone() {
        let (p, q) = (round.w.pos[i as usize], flat.w.pos[i as usize]);
        worst = worst.max((p - q).length());
        // Sag: how much lower the node sits above its ground than on flat rock.
        sag = sag.max(q.y - ((p - centre).length() - r));
    }
    println!(
        "R6: parks after {} steps on the planet, {} on flat rock ({:.2}% off); rest positions within {:.3e} m; sag {:.3e} m",
        rs.steps,
        fs.steps,
        100.0 * off,
        worst,
        sag
    );
    assert!(off <= 0.05, "R6: park step {} vs {} on flat rock", rs.steps, fs.steps);
    assert!(worst <= 1e-3, "R6: rest positions differ by {worst} m");
    assert!(sag <= 1e-3, "R6: the hopper sags {sag} m more on the planet");
}

// ---- Phase 20.4: the same on ground with height ----------------------------------------------

/// Grid size of the planet ground in the 20.4 checks: the largest, 128 cells a face edge.
const GRID: u32 = 129;

/// Rotation vector `v` as a quaternion `(w, x, y, z)` (test arithmetic: the core never sees it).
fn quat(v: Vec3) -> [Real; 4] {
    let a = v.length();
    if a == 0.0 {
        return [1.0, 0.0, 0.0, 0.0];
    }
    let s = (0.5 * a).sin() / a;
    [(0.5 * a).cos(), v.x * s, v.y * s, v.z * s]
}

fn quat_mul(p: [Real; 4], q: [Real; 4]) -> [Real; 4] {
    [
        p[0] * q[0] - p[1] * q[1] - p[2] * q[2] - p[3] * q[3],
        p[0] * q[1] + p[1] * q[0] + p[2] * q[3] - p[3] * q[2],
        p[0] * q[2] - p[1] * q[3] + p[2] * q[0] + p[3] * q[1],
        p[0] * q[3] + p[1] * q[2] - p[2] * q[1] + p[3] * q[0],
    ]
}

fn quat_rotvec(q: [Real; 4]) -> Vec3 {
    let q = if q[0] < 0.0 { [-q[0], -q[1], -q[2], -q[3]] } else { q };
    let l = (q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
    if l == 0.0 {
        return Vec3::ZERO;
    }
    let a = 2.0 * l.atan2(q[0]);
    Vec3::new(q[1] * a / l, q[2] * a / l, q[3] * a / l)
}

fn rotate(q: [Real; 4], v: Vec3) -> Vec3 {
    let p = quat_mul(quat_mul(q, [0.0, v.x, v.y, v.z]), [q[0], -q[1], -q[2], -q[3]]);
    Vec3::new(p[1], p[2], p[3])
}

/// The six places moved on from their face centres (grid vertices on a 129 grid) to the centre of
/// the cell beside, half a cell along both face axes: no vertex under any craft's middle.
fn cell_centre_places(r: Real) -> [Option<(Vec3, Vec3)>; 6] {
    let c = Vec3::new(0.0, -r, 0.0);
    let half = 1.0 / (GRID - 1) as Real;
    places(r).map(|place| {
        let rot = place.map(|p| p.0).unwrap_or(Vec3::ZERO);
        let q = quat(rot);
        let from = rotate(q, Vec3::new(0.0, 1.0, 0.0));
        let f = beam_core::planet_ground::face_of(from);
        let t = beam_core::planet_ground::face_w(f, half, half);
        let t = t * (1.0 / t.length());
        let axis = from.cross(t);
        let off = axis * (axis.length().atan2(from.dot(t)) / axis.length());
        Some((quat_rotvec(quat_mul(quat(off), q)), c))
    })
}

fn hilly_ground(r: Real) -> Vec<Command> {
    let n = GRID as usize;
    planet_hills::planet_with(r, G0, GRID, &planet_hills::hills(n, r, planet_hills::SEED), 0.8)
}

fn zero_grid_ground(r: Real) -> Vec<Command> {
    vec![cmd(CMD_SET_PLANET, 0, 0, &[0.0, -r, 0.0, r, G0, 0.0]), cmd(CMD_SET_PLANET_GROUND, 0, GRID, &[0.8])]
}

/// R5 on the hills of the 250 m planet (phase 20.4), the six craft on their flat landing zones
/// with a grid vertex under each one's middle.
#[test]
fn r5_six_craft_park_on_hilly_ground_at_cell_corners() {
    r5_on(250.0, hilly_ground(250.0), places(250.0), "parked-hills-corners-250");
}

/// R5 on the hills of the 250 m planet, each craft's middle over a cell centre.
#[test]
fn r5_six_craft_park_on_hilly_ground_at_cell_centres() {
    r5_on(250.0, hilly_ground(250.0), cell_centre_places(250.0), "parked-hills-centres-250");
}

/// R6's sag check on ground with height (phase 20.4): the legs hopper over a cell centre of a
/// 129 grid of zero heights parks and rests as on the exact sphere at the same place. Flat
/// triangles between the vertices would sit `L² / 8R` low there (6 mm at 100 m, 0.6 m at 10 km,
/// 61 m at 1,000 km); the curved surface must not.
fn r6_grid(r: Real) {
    let all = crafts();
    let legs = &all[0];
    let place = cell_centre_places(r)[0];
    let mut sphere = build(planet_ground(r), &[(legs, place)]);
    let ss = settle(&mut sphere)[0].expect("the hopper parks on the sphere");
    let mut grid = build(zero_grid_ground(r), &[(legs, place)]);
    let gs = settle(&mut grid)[0].expect("the hopper parks on the grid");
    tape::save(&mut grid.w, &format!("grid-hopper-{r}"));
    let off = (gs.steps as Real - ss.steps as Real).abs() / ss.steps as Real;
    let centre = Vec3::new(0.0, -r, 0.0);
    let (mut worst, mut sag): (Real, Real) = (0.0, 0.0);
    for i in grid.crafts[0].nodes.clone() {
        let (p, q) = (grid.w.pos[i as usize], sphere.w.pos[i as usize]);
        worst = worst.max((p - q).length());
        sag = sag.max((q - centre).length() - (p - centre).length());
    }
    println!(
        "R6 grid R={r}: parks after {} steps on the grid, {} on the sphere ({:.2}% off); rest within {:.3e} m; sag {:.3e} m",
        gs.steps,
        ss.steps,
        100.0 * off,
        worst,
        sag
    );
    assert!(off <= 0.05, "R6 grid R={r}: park step {} vs {} on the sphere", gs.steps, ss.steps);
    assert!(worst <= 1e-3, "R6 grid R={r}: rest positions differ by {worst} m");
    assert!(sag <= 1e-3, "R6 grid R={r}: the hopper sags {sag} m between vertices");
}

#[test]
fn r6_grid_sag_on_a_100_m_planet() {
    r6_grid(100.0);
}

#[test]
fn r6_grid_sag_on_a_10_km_planet() {
    r6_grid(1.0e4);
}

#[test]
fn r6_grid_sag_on_a_1000_km_planet() {
    r6_grid(1.0e6);
}

// ---- A parked craft woken passes the milestone 5 switch test ---------------------------------

/// The sleep scene of `tests/sleep.rs` resting on the sphere at the north pole of a 100 m planet,
/// sleeping mode 2 (as `tests/planet.rs` R3, with the sphere for ground).
fn switch_scene() -> Vec<Command> {
    let beam = |a, b, rest: Real| cmd(CMD_ADD_BEAM, a, b, &[rest, 1e-5, 20.0, 5.0, 10.0]);
    let mut cmds = planet_ground(100.0);
    let lower = 49.4;
    for k in 0..8u32 {
        let x = if k & 1 != 0 { 0.5 } else { -0.5 };
        let y = if k & 2 != 0 { 50.5 } else { 49.5 };
        let z = if k & 4 != 0 { 0.5 } else { -0.5 };
        cmds.push(cmd(CMD_ADD_NODE, 0, 0, &[x, y - lower, z, 0.1, 0.1]));
    }
    for [x, y, z] in [[2.0, 50.0, 0.0], [3.0, 50.0, 0.0], [2.5, 50.0, 0.8660254037844386], [2.5, 50.816496580927726, 0.28867513459481287]] {
        cmds.push(cmd(CMD_ADD_NODE, 0, 0, &[x, y - lower, z, 0.2, 0.1]));
    }
    for i in 0..8u32 {
        for bit in [1u32, 2, 4] {
            if i & bit == 0 {
                cmds.push(beam(i, i | bit, 1.0));
            }
        }
    }
    for (a, b) in [(8, 9), (8, 10), (8, 11), (9, 10), (9, 11), (10, 11)] {
        cmds.push(beam(a, b, 1.0));
    }
    cmds.push(beam(1, 8, 1.5));
    cmds.push(cmd(CMD_ADD_SEGMENT, u32::MAX, 0, &[]));
    cmds.push(cmd(CMD_ADD_SEGMENT, 0, 0, &[0.01, 1e-5]));
    for n in 0..12u32 {
        cmds.push(cmd(CMD_SET_NODE_SEGMENT, n, if n < 8 { 0 } else { 1 }, &[]));
    }
    cmds.push(cmd(CMD_ADD_THRUSTER, 0, 1, &[300.0]));
    cmds.push(cmd(CMD_SET_SLEEPING, 2, 0, &[]));
    cmds
}

fn close(what: &str, a: Vec3, b: Vec3, tol: Real) {
    let d = (a - b).length();
    assert!(d <= tol, "{what}: {a:?} vs {b:?}, off by {d:e} (allowed {tol:e})");
}

/// The checks of `tests/sleep.rs`, same scales.
fn check_switch(c: &SwitchCheck, step: u64) {
    let (p_scale, l_scale, e_scale) = (100.0 * 100.0, 100.0 * 100.0 * 60.0, 0.5 * 100.0 * 100.0 * 100.0);
    close(&format!("step {step}: momentum"), c.momentum_before, c.momentum_after, 1e-12 * p_scale);
    close(&format!("step {step}: spin"), c.spin_before, c.spin_after, 1e-12 * l_scale);
    let de = c.energy_after - c.energy_before;
    if c.kind == 2.0 {
        assert!(de <= 1e-12 * e_scale, "step {step}: a sleep added {de:e} J");
    } else {
        assert!(de.abs() <= 1e-12 * e_scale, "step {step}: a wake changed the energy by {de:e} J");
    }
}

#[test]
fn a_parked_craft_woken_by_a_throttle_passes_the_switch_test() {
    let mut w = World::new();
    apply(&mut w, &switch_scene());
    let (mut sleeps, mut wakes) = (0, 0);
    let (mut parked_at, mut throttle_at, mut unpark) = (None, None, None);
    for s in 1..=600u64 {
        if parked_at.is_some_and(|p| s == p + 30) {
            apply(&mut w, &[cmd(CMD_SET_THROTTLE, 0, 0, &[1.0])]);
            throttle_at = Some(s);
        }
        step(&mut w);
        for c in &w.sleep.checks {
            check_switch(c, s);
            if c.kind == 2.0 {
                sleeps += 1;
            } else {
                wakes += 1;
            }
        }
        for e in &w.events {
            if e.kind == EVENT_PARK && parked_at.is_none() {
                parked_at = Some(s);
                assert_eq!(e.value, 12.0, "the whole craft parks as one island");
            }
            if e.kind == EVENT_UNPARK {
                unpark = Some((s, e.value));
            }
        }
        if throttle_at.is_some_and(|t| s > t + 30) {
            break;
        }
    }
    println!("switch: parked at step {parked_at:?}, throttle at {throttle_at:?}, unpark {unpark:?}; {sleeps} sleep passes, {wakes} wake passes");
    assert!(parked_at.is_some(), "the craft parks on the sphere");
    let (ws, why) = unpark.expect("the throttle wakes the parked craft");
    assert_eq!(Some(ws), throttle_at, "it wakes on the throttle's step");
    assert_eq!(why, WAKE_THRUST as Real);
    assert!(sleeps >= 1 && wakes >= 1, "the craft slept rigid and woke through the sleep pass");
    assert_eq!(w.body_count(), 0, "awake after the throttle step");
}


// ---- The first hit (plan 038, phase 38.11) ---------------------------------------------------

/// What a craft at rest takes from a 160 kg crate thrown at its side at `v`: beams bent or broken,
/// beams broken, and whether it was asleep and parked when the crate left. `rest` off switches
/// sleeping off just before the throw, so the craft is live: that is the expected damage. Its beams
/// are made five times weaker first, once it rests, so that these speeds hurt it.
fn first_hit(craft: &Craft, v: Real, rest: bool) -> (usize, usize, bool) {
    let mut scene = build(rock(), &[(craft, None)]);
    settle(&mut scene)[0].expect("it parks");
    let w = &mut scene.w;
    for _ in 0..60 {
        step(w);
    }
    let (n, beams) = (w.pos.len(), w.rest.len());
    let mut own: Vec<Command> = (0..n as u32).flat_map(|i| parts::collide_flags(false, i, 1)).collect();
    own.extend((0..beams as u32).flat_map(|k| parts::collide_flags(true, k, 1)));
    let mut res = Vec::new();
    apply_commands(w, &own, &mut res);
    // The flags are commands, which wake what they name: it rests again.
    for _ in 0..1_200 {
        step(w);
    }
    let slept = all_parked(w, &scene.crafts[0].nodes) && w.sleep.asleep.iter().all(|&a| a != 0);
    for k in 0..beams {
        w.yield_strain[k] *= 0.2;
        w.break_strain[k] *= 0.2;
    }
    if !rest {
        apply(w, &[cmd(CMD_SET_SLEEPING, 0, 0, &[])]);
        step(w);
    }
    let (mut lo, mut hi) = (w.pos[0], w.pos[0]);
    for i in 0..n {
        if movable(w, i) {
            let p = w.pos[i];
            lo = Vec3::new(lo.x.min(p.x), lo.y.min(p.y), lo.z.min(p.z));
            hi = Vec3::new(hi.x.max(p.x), hi.y.max(p.y), hi.z.max(p.z));
        }
    }
    let was = w.rest.clone();
    let mid = (lo + hi) * 0.5;
    let base = Vec3::new(hi.x + 0.9, (lo.y + 0.1).max(mid.y - 0.4), mid.z);
    let ps: Vec<Vec3> = (0..8).map(|k| base + Vec3::new(if k & 1 != 0 { 0.4 } else { -0.4 }, if k & 2 != 0 { 0.8 } else { 0.0 }, if k & 4 != 0 { 0.4 } else { -0.4 })).collect();
    let ns = apply(w, &ps.iter().map(|p| cmd(CMD_ADD_NODE, 0, 0, &[p.x, p.y, p.z, 0.05, 0.05])).collect::<Vec<_>>());
    let mut bs = Vec::new();
    for i in 0..8 {
        for j in i + 1..8 {
            bs.push(cmd(CMD_ADD_BEAM, ns[i], ns[j], &[(ps[j] - ps[i]).length(), 1e-7, 0.0, 0.0, 2.0]));
        }
    }
    let ks = apply(w, &bs);
    let mut set: Vec<Command> = ns.iter().flat_map(|&i| parts::collide_flags(false, i, 1)).collect();
    set.extend(ks.iter().flat_map(|&k| parts::collide_flags(true, k, 1)));
    set.extend(ns.iter().map(|&i| cmd(CMD_ADD_FORCE, i, 0, &[-v * 1200.0, 0.0, 0.0])));
    apply(w, &set);
    for _ in 0..90 {
        step(w);
    }
    let broken = (0..beams).filter(|&k| w.beam_flags[k] & beam_core::world::BEAM_BROKEN != 0).count();
    let hurt = (0..beams).filter(|&k| w.beam_flags[k] & beam_core::world::BEAM_BROKEN != 0 || w.rest[k] != was[k]).count();
    (hurt, broken, slept)
}

/// A parked craft may be asleep, one rigid body. A hit must still find its beams.
#[test]
fn a_craft_asleep_where_it_is_parked_takes_its_first_hit_as_a_live_one_does() {
    let six = crafts();
    std::thread::scope(|s| {
        for (craft, v) in [(&six[5], 4.0), (&six[5], 10.0), (&six[5], 20.0), (&six[4], 8.0), (&six[4], 15.0)] {
            s.spawn(move || {
                let live = first_hit(craft, v, false);
                let resting = first_hit(craft, v, true);
                println!("{} at {v} m/s: bent or broken, broken: live {live:?}, resting {resting:?}", craft.name);
                assert!(resting.2, "{} rests asleep and parked", craft.name);
                assert_eq!(live.0 > 0, v > 5.0, "the strengths span the damage");
                assert_eq!(live, resting, "{} at {v} m/s", craft.name);
            });
        }
    });
}
