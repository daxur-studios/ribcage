//! Game hooks (plan 024, phase 24.1): the crash, splash and contact-ended events a consuming game
//! builds sound, effects and damage on. Everything here reads the step and writes events and two
//! side tables; nothing is read back by the simulation, and nothing here is in the state hash.
//!
//! **Impacts** ([`EVENT_IMPACT`]). Per island, in the merge's island order, each contact of the
//! step (a node or beam midpoint or wheel on the ground, or a craft contact pair) whose closing
//! speed at the step's start is at least [`Hooks::impact_speed`] adds its normal impulse over the
//! step (the solver's `*_jn`, without the part that only drained old overlap) to one row per side
//! pair: `(vessel, GROUND)` for the ground and `(lower vessel, higher vessel)` for craft contacts
//! (a self pair has the same vessel twice). A row whose summed impulse is at least
//! [`Hooks::impact_impulse`] becomes one [`Impact`] and one event, rows in ascending key order
//! within an island. A resting contact closes at about `g Δt` (0.16 m/s), so it never counts.
//! Vessel ids are the ones the step started with (the contact search made them current).
//!
//! **Splashes** ([`EVENT_SPLASH`]). With water switched on, each live node with mass is dry or
//! wet; a node whose state flipped this step, moving through the surface faster than
//! [`Hooks::splash_speed`] relative to the water, adds to one row per `(vessel, direction)`. A node
//! seen for the first time only records its state. The surface test is cheap outside the band the
//! waves can reach (`level ± Σ amplitude`); inside it, the water is sampled as buoyancy does.
//!
//! **The cap.** After the merge, at most [`MAX_IMPACTS`] impacts and [`MAX_SPLASHES`] splashes a
//! step are kept, the largest by size (ties: the earlier row), still sent in row order; the rest
//! are counted in [`Hooks::overflow`]. All of it runs on one thread after the islands are merged
//! in island order, so the events are the same on any thread count.

use crate::event::{Event, EVENT_IMPACT, EVENT_SPLASH};
use crate::island::{Island, NO_NODE};
use crate::planet::{altitude, up_at};
use crate::real::{Real, Vec3};
use crate::water::round_depth;
use crate::world::World;

/// The other side of an impact with the ground, in [`Impact::vessel_b`].
pub const GROUND: u32 = u32::MAX - 1;
/// [`Impact::material`] of a craft contact (no ground material).
pub const NO_MATERIAL: u32 = u32::MAX;
/// Impacts kept a step.
pub const MAX_IMPACTS: usize = 256;
/// Splashes kept a step.
pub const MAX_SPLASHES: usize = 256;
/// Default closing speed a contact needs to count toward an impact, m/s.
pub const DEFAULT_IMPACT_SPEED: Real = 1.0;
/// Default summed impulse a row needs to become an impact, N·s.
pub const DEFAULT_IMPACT_IMPULSE: Real = 0.0;
/// Default speed through the surface a node needs to count toward a splash, m/s.
pub const DEFAULT_SPLASH_SPEED: Real = 1.0;

/// One impact (64 bytes): `rc_impacts_ptr` reads them, the event's `index` is the row.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Impact {
    /// The lower vessel (the only one for the ground).
    pub vessel_a: u32,
    /// The higher vessel, or [`GROUND`].
    pub vessel_b: u32,
    /// The node on side A that took the most impulse (the nearer end of a beam or a capsule).
    pub node_a: u32,
    /// The same on side B, or [`NO_NODE`] for the ground.
    pub node_b: u32,
    /// The ground material under the contact that took the most, or [`NO_MATERIAL`].
    pub material: u32,
    /// Contacts summed into the row.
    pub contacts: u32,
    /// Summed normal impulse, N·s (also the event's `value`).
    pub impulse: Real,
    /// The fastest closing speed among them at the step's start, m/s.
    pub speed: Real,
    /// Impulse-weighted mean place of the contacts, as the step ended.
    pub point: Vec3,
}

/// One splash (48 bytes): `rc_splashes_ptr` reads them, the event's `index` is the row.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Splash {
    pub vessel: u32,
    /// The node that crossed fastest.
    pub node: u32,
    /// Nodes that crossed.
    pub nodes: u32,
    /// 1 entering the water, 0 leaving it.
    pub entering: u32,
    /// The fastest crossing's speed down through the surface relative to the water, m/s:
    /// positive entering, negative leaving (also the event's `value`).
    pub speed: Real,
    /// Mean place of the crossing nodes, as the step ended.
    pub point: Vec3,
}

const _: () = assert!(std::mem::size_of::<Impact>() == 64);
const _: () = assert!(std::mem::size_of::<Splash>() == 48);

/// The hooks' settings and outputs. In no hash; the settings change events only.
#[derive(Clone, Debug)]
pub struct Hooks {
    pub impact_speed: Real,
    pub impact_impulse: Real,
    pub splash_speed: Real,
    /// The last step's tables.
    pub impacts: Vec<Impact>,
    pub splashes: Vec<Splash>,
    /// Impacts and splashes the last step dropped past the caps.
    pub overflow: u32,
    /// Per node slot: 0 not seen yet, 1 dry, 2 wet, at the end of the last step with water.
    pub wet: Vec<u8>,
}

impl Default for Hooks {
    fn default() -> Hooks {
        Hooks {
            impact_speed: DEFAULT_IMPACT_SPEED,
            impact_impulse: DEFAULT_IMPACT_IMPULSE,
            splash_speed: DEFAULT_SPLASH_SPEED,
            impacts: Vec::new(),
            splashes: Vec::new(),
            overflow: 0,
            wet: Vec::new(),
        }
    }
}

/// A row being summed: its key, then the [`Impact`] fields, plus the impulse each end node took
/// so far (the largest names the row's node).
struct Row {
    imp: Impact,
    best_a: Real,
    best_b: Real,
    weighted: Vec3,
}

/// One island's contact closing speeds at the step's start, read from the world's velocities
/// before the island is copied back: node contacts, beam contacts, wheel contacts, craft contacts.
pub struct Closing {
    pub(crate) node: Vec<Real>,
    pub(crate) beam: Vec<Real>,
    pub(crate) wheel: Vec<Real>,
    pub(crate) craft: Vec<Real>,
}

/// The velocity of craft side `(n0, n1, t)` (packed nodes) from the world's velocities.
fn side_vel(world: &World, isl: &Island, side: (u32, u32, Real)) -> Vec3 {
    let (n0, n1, t) = side;
    let v0 = world.vel[isl.node_world[n0 as usize] as usize];
    if n1 == NO_NODE {
        v0
    } else {
        v0 * (1.0 - t) + world.vel[isl.node_world[n1 as usize] as usize] * t
    }
}

/// Before copy-back: every contact's closing speed at the step's start (positive closing).
pub fn closing_speeds(world: &World, isl: &Island) -> Closing {
    let vel = |p: u32| world.vel[isl.node_world[p as usize] as usize];
    let node = (0..isl.contact_node.len()).map(|c| -vel(isl.contact_node[c]).dot(isl.contact_normal[c])).collect();
    let beam = (0..isl.beam_contact.len())
        .map(|c| {
            let (a, b) = isl.beam_ends(isl.beam_contact[c] as usize);
            -isl.ground_point(c, vel(a), vel(b)).dot(isl.beam_contact_normal[c])
        })
        .collect();
    let wheel = (0..isl.wheel_contact.len())
        .map(|c| {
            let [a, b] = isl.wheel_ends[isl.wheel_contact[c] as usize];
            -((vel(a) + vel(b)) * 0.5).dot(isl.wheel_normal[c])
        })
        .collect();
    let craft = (0..isl.craft_a.len())
        .map(|c| (side_vel(world, isl, isl.craft_a[c]) - side_vel(world, isl, isl.craft_b[c])).dot(isl.craft_normal[c]))
        .collect();
    Closing { node, beam, wheel, craft }
}

impl Row {
    fn new(a: u32, b: u32) -> Row {
        Row {
            imp: Impact {
                vessel_a: a,
                vessel_b: b,
                node_a: NO_NODE,
                node_b: NO_NODE,
                material: NO_MATERIAL,
                contacts: 0,
                impulse: 0.0,
                speed: 0.0,
                point: Vec3::ZERO,
            },
            best_a: -1.0,
            best_b: -1.0,
            weighted: Vec3::ZERO,
        }
    }
}

fn row<'a>(rows: &'a mut Vec<Row>, a: u32, b: u32) -> &'a mut Row {
    let k = match rows.iter().position(|r| r.imp.vessel_a == a && r.imp.vessel_b == b) {
        Some(k) => k,
        None => {
            rows.push(Row::new(a, b));
            rows.len() - 1
        }
    };
    &mut rows[k]
}

/// After copy-back: the island's impact rows (world positions are the step's end), appended to
/// `out` in ascending key order.
pub fn island_impacts(world: &World, isl: &Island, closing: &Closing, out: &mut Vec<Impact>) {
    let floor = world.hooks.impact_speed;
    let mut rows: Vec<Row> = Vec::new();
    let w = |p: u32| isl.node_world[p as usize];
    let ground = |rows: &mut Vec<Row>, node: u32, at: Vec3, jn: Real, speed: Real, material: u8| {
        if !(speed >= floor) || !(jn > 0.0) {
            return;
        }
        let r = row(rows, world.node_vessel(node), GROUND);
        r.imp.contacts += 1;
        r.imp.impulse += jn;
        r.weighted = r.weighted + at * jn;
        if speed > r.imp.speed {
            r.imp.speed = speed;
        }
        if jn > r.best_a {
            r.best_a = jn;
            r.imp.node_a = node;
            r.imp.material = material as u32;
        }
    };
    for c in 0..isl.contact_node.len() {
        let i = w(isl.contact_node[c]);
        ground(&mut rows, i, world.pos[i as usize], isl.contact_jn[c], closing.node[c], isl.contact_material[c]);
    }
    for c in 0..isl.beam_contact.len() {
        let (a, b) = isl.beam_ends(isl.beam_contact[c] as usize);
        let (ia, ib) = (w(a), w(b));
        let at = isl.ground_point(c, world.pos[ia as usize], world.pos[ib as usize]);
        ground(&mut rows, ia.min(ib), at, isl.beam_contact_jn[c], closing.beam[c], isl.beam_contact_material[c]);
    }
    for c in 0..isl.wheel_contact.len() {
        let [a, b] = isl.wheel_ends[isl.wheel_contact[c] as usize];
        let (ia, ib) = (w(a), w(b));
        let at = (world.pos[ia as usize] + world.pos[ib as usize]) * 0.5;
        ground(&mut rows, ia.min(ib), at, isl.wheel_jn[c], closing.wheel[c], isl.wheel_material[c]);
    }
    for c in 0..isl.craft_a.len() {
        let (jn, speed) = (isl.craft_jn.get(c).copied().unwrap_or(0.0), closing.craft[c]);
        if !(speed >= floor) || !(jn > 0.0) {
            continue;
        }
        let near = |side: (u32, u32, Real)| if side.1 == NO_NODE || side.2 < 0.5 { w(side.0) } else { w(side.1) };
        let at_of = |side: (u32, u32, Real)| {
            let p0 = world.pos[w(side.0) as usize];
            if side.1 == NO_NODE { p0 } else { p0 * (1.0 - side.2) + world.pos[w(side.1) as usize] * side.2 }
        };
        let (na, nb) = (near(isl.craft_a[c]), near(isl.craft_b[c]));
        let (va, vb) = (world.node_vessel(na), world.node_vessel(nb));
        let swap = vb < va;
        let (lo, hi, nlo, nhi) = if swap { (vb, va, nb, na) } else { (va, vb, na, nb) };
        let at = (at_of(isl.craft_a[c]) + at_of(isl.craft_b[c])) * 0.5;
        let r = row(&mut rows, lo, hi);
        r.imp.contacts += 1;
        r.imp.impulse += jn;
        r.weighted = r.weighted + at * jn;
        if speed > r.imp.speed {
            r.imp.speed = speed;
        }
        if jn > r.best_a {
            r.best_a = jn;
            r.imp.node_a = nlo;
        }
        if jn > r.best_b {
            r.best_b = jn;
            r.imp.node_b = nhi;
        }
    }
    rows.sort_unstable_by_key(|r| (r.imp.vessel_a, r.imp.vessel_b));
    for mut r in rows {
        if r.imp.impulse >= world.hooks.impact_impulse {
            r.imp.point = r.weighted / r.imp.impulse;
            out.push(r.imp);
        }
    }
}

/// The largest `max` of `sizes` (ties: the earlier), as a keep flag per entry.
fn keep_largest(sizes: &[Real], max: usize) -> Vec<bool> {
    let mut keep = vec![true; sizes.len()];
    if sizes.len() > max {
        let mut order: Vec<usize> = (0..sizes.len()).collect();
        order.sort_by(|&a, &b| sizes[b].partial_cmp(&sizes[a]).unwrap_or(std::cmp::Ordering::Equal).then(a.cmp(&b)));
        for &k in &order[max..] {
            keep[k] = false;
        }
    }
    keep
}

/// After the merge: the cap, then one [`EVENT_IMPACT`] per kept row, in row order.
pub fn send_impacts(world: &mut World, found: Vec<Impact>, step: u64) {
    let sizes: Vec<Real> = found.iter().map(|r| r.impulse).collect();
    let keep = keep_largest(&sizes, MAX_IMPACTS);
    world.hooks.impacts.clear();
    for (r, k) in found.into_iter().zip(keep) {
        if !k {
            world.hooks.overflow += 1;
            continue;
        }
        let index = world.hooks.impacts.len() as u32;
        world.events.push(Event { kind: EVENT_IMPACT, index, step, value: r.impulse });
        world.hooks.impacts.push(r);
    }
}

/// The amplitude band the waves can reach: no surface lies further than this from the level.
fn wave_band(world: &World) -> Real {
    let mut s = 0.0;
    for k in 0..world.water.count as usize {
        s += world.water.waves[k].amp.abs();
    }
    s
}

/// After the merge: each live node's wet state, and the splash rows of the nodes that crossed.
/// No-op without water.
pub fn splash_pass(world: &mut World, step: u64) {
    world.hooks.splashes.clear();
    let on = world.water.ever && world.water.density > 0.0;
    let sea = match world.planet {
        Some(pl) => pl.sea_radius > 0.0,
        None => true,
    };
    if !on || !sea {
        return;
    }
    let n = world.pos.len();
    let mut wet = std::mem::take(&mut world.hooks.wet);
    wet.resize(n, 0);
    let band = wave_band(world);
    let level = world.water.level;
    let floor = world.hooks.splash_speed;
    // Water time: the positions are the step's end, so the surface one step after the one
    // buoyancy sampled at the step's start.
    let t = world.step_count + 1;
    // Rows: (vessel, entering) -> (fastest node, count, speed, place sum).
    let mut rows: Vec<Splash> = Vec::new();
    let mut sums: Vec<Vec3> = Vec::new();
    for i in 0..n {
        let u = i as u32;
        if !world.node_alive(u) || world.inv_mass[i] == 0.0 {
            wet[i] = 0;
            continue;
        }
        let p = world.pos[i];
        // Depth below the surface (positive under water) and the water's velocity there.
        let cylinder = world.cylinder_sea.map(|sea| sea.sample(p));
        let (depth, flow) = match round_depth(&world.planet, p) {
            None if cylinder.is_some() => {
                let (d, _, v) = cylinder.unwrap();
                (d, v)
            }
            Some(d) => (d, Vec3::ZERO),
            None => {
                let y = altitude(&world.planet, p);
                if y > level + band {
                    (level - y, Vec3::ZERO)
                } else if y < level - band {
                    (level - y, Vec3::ZERO)
                } else {
                    let s = world.water.sample(p.x, p.z, 0.0, t);
                    (s.height - y, s.velocity)
                }
            }
        };
        let now = if depth > 0.0 { 2u8 } else { 1u8 };
        let was = wet[i];
        wet[i] = now;
        if was == 0 || was == now {
            continue;
        }
        let up = cylinder.map_or_else(|| up_at(&world.planet, p), |s| s.1);
        let down_speed = -(world.vel[i] - flow).dot(up);
        let entering = now == 2;
        // Through the surface in the direction it crossed; a node pushed across by a wave
        // while moving the other way is no splash.
        let through = if entering { down_speed } else { -down_speed };
        if !(through >= floor) {
            continue;
        }
        let v = world.node_vessel(u);
        let k = match rows.iter().position(|r| r.vessel == v && (r.entering == 1) == entering) {
            Some(k) => k,
            None => {
                rows.push(Splash { vessel: v, node: u, nodes: 0, entering: entering as u32, speed: 0.0, point: Vec3::ZERO });
                sums.push(Vec3::ZERO);
                rows.len() - 1
            }
        };
        let r = &mut rows[k];
        r.nodes += 1;
        sums[k] = sums[k] + p;
        if through > r.speed.abs() {
            r.speed = if entering { through } else { -through };
            r.node = u;
        }
    }
    world.hooks.wet = wet;
    for (r, s) in rows.iter_mut().zip(&sums) {
        r.point = *s / r.nodes as Real;
    }
    let mut order: Vec<usize> = (0..rows.len()).collect();
    order.sort_by_key(|&k| (rows[k].vessel, 1 - rows[k].entering));
    let rows: Vec<Splash> = order.into_iter().map(|k| rows[k]).collect();
    let sizes: Vec<Real> = rows.iter().map(|r| r.speed.abs()).collect();
    let keep = keep_largest(&sizes, MAX_SPLASHES);
    for (r, k) in rows.into_iter().zip(keep) {
        if !k {
            world.hooks.overflow += 1;
            continue;
        }
        let index = world.hooks.splashes.len() as u32;
        world.events.push(Event { kind: EVENT_SPLASH, index, step, value: r.speed });
        world.hooks.splashes.push(r);
    }
}
