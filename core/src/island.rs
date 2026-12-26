//! The packed island buffer (layout rule 5): live nodes and live beams copied in ascending
//! index order, beam endpoints rewritten as positions in the packed arrays. The solver
//! ([`crate::solver`]) is a pure function of this buffer. Islands are connected components of
//! movable nodes and rigid bodies ([`build_islands`]). A body is packed with the island of the
//! live nodes it touches, with its riders and its own pose (phase 5.3).

use crate::body::{SpinForm, NO_BODY};
use crate::collide::{
    capsule_radius, closest_on_segment, closest_segments, PAIR_SPHERE_CAPSULE, PAIR_SPHERE_SPHERE,
};
use crate::joint::JointSpec;
use crate::maths::{Quat, Sym3};
use crate::real::{Real, Vec3};
use crate::terrain::MAX_MATERIALS;
use crate::solid_contact::{Side, SolidContact, ON_BODY};
use crate::task::Pool;
use crate::world::{World, NODE_ALIVE};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

#[derive(Debug, PartialEq)]
pub struct Pressure {
    pub faces: Vec<[u32; 3]>,
    pub inside: Real,
    pub outside: Real,
    /// Zero for an open compartment where the host integrates the blowdown.
    pub volume: Real,
    /// Incompressible liquid inside that volume, in m³.
    pub liquid: Real,
}

#[derive(Default, Debug, PartialEq)]
pub struct Island {
    /// Lowest movable or riding node's world index (`u32::MAX` for the island of pinned-only
    /// beams).
    pub root: u32,
    /// Set by the step when the island holds a frozen node and was not solved (not copied back).
    pub skipped: bool,
    // Per packed node, ascending world index.
    pub node_world: Vec<u32>,
    pub pos: Vec<Vec3>,
    pub vel: Vec<Vec3>,
    pub inv_mass: Vec<Real>,
    pub force: Vec<Vec3>,
    /// Loaded faces whose corners move together in this solve.
    pub pressure: Vec<Pressure>,
    /// Contact sphere radius (ground contact, plan 003).
    pub radius: Vec<Real>,
    /// Packed body the node rides, or [`NO_BODY`]. A rider's `inv_mass` here is zero: the
    /// solve moves it only through its body.
    pub node_body: Vec<u32>,
    /// A rider's offset from its body's centre, body frame (zero for a loose node).
    pub offset: Vec<Vec3>,
    // Per packed beam, ascending world index. Endpoints are packed node positions.
    pub beam_world: Vec<u32>,
    pub beam_a: Vec<u32>,
    pub beam_b: Vec<u32>,
    pub rest: Vec<Real>,
    pub rest0: Vec<Real>,
    pub compliance: Vec<Real>,
    pub damping: Vec<Real>,
    pub yield_strain: Vec<Real>,
    pub break_strain: Vec<Real>,
    pub beam_flags: Vec<u32>,
    pub last_lambda: Vec<Real>,
    // Ground contacts for this step ([`crate::contact::find_contacts`]), ascending packed node
    // order. Each holds the plane `normal · p = offset` under its node for the whole step.
    pub contact_node: Vec<u32>,
    pub contact_normal: Vec<Vec3>,
    pub contact_offset: Vec<Real>,
    /// The material under each node contact at the step's start (plan 007, phase 7.1).
    pub contact_material: Vec<u8>,
    /// Tick-integrated ground surface velocity at each node contact (m/s). Empty when no ground
    /// wave is active so the zero-wave path keeps every existing bit unchanged.
    pub contact_vel: Vec<Vec3>,
    /// Normal impulse each node contact gave over the step, N·s (phase 7.2, output only: the
    /// stamp reads it; nothing in the solve does). Sized by the solve.
    pub contact_jn: Vec<Real>,
    // Beam-midpoint ground contacts (phase 3.3): packed beam index in ascending order, and the
    // plane under the beam's midpoint at the step's start.
    pub beam_contact: Vec<u32>,
    /// Contact fractions along the beams on a mesh. Empty means all midpoints.
    pub beam_t: Vec<Real>,
    /// Under a planet (phase 20.3), the beams inside a body as packed node pairs, ascending world
    /// beam order: never solved, they only meet the ground at their midpoints, so a body keeps the
    /// support its live beams had on a curve (a crate's cross beams under the rim's sag). Beam
    /// contact index `k` past `beam_a.len()` names entry `k - beam_a.len()` here.
    pub inner_a: Vec<u32>,
    pub inner_b: Vec<u32>,
    pub beam_contact_normal: Vec<Vec3>,
    pub beam_contact_offset: Vec<Real>,
    pub beam_contact_material: Vec<u8>,
    /// Tick-integrated ground surface velocity at each beam-midpoint contact (m/s). Empty when no
    /// ground wave is active.
    pub beam_contact_vel: Vec<Vec3>,
    /// The same for beam-midpoint contacts.
    pub beam_contact_jn: Vec<Real>,
    /// The surface table this step's contacts read, by material id (phase 7.1): `k_p` (zero for a
    /// hard row: rock, or a row never written), `c_p`, and the friction coefficient `μ` (the
    /// terrain's own on a hard row).
    pub mat_stiffness: [Real; MAX_MATERIALS],
    pub mat_damping: [Real; MAX_MATERIALS],
    pub mat_friction: [Real; MAX_MATERIALS],
    // Per packed body (phase 5.3), ascending slot. Velocities world frame, inertia body frame.
    pub body_world: Vec<u32>,
    pub body_centre: Vec<Vec3>,
    pub body_rot: Vec<Quat>,
    pub body_vel: Vec<Vec3>,
    pub body_omega: Vec<Vec3>,
    pub body_mass: Vec<Real>,
    /// `1 / M`.
    pub body_inv_mass: Vec<Real>,
    pub body_inertia: Vec<Sym3>,
    pub body_inv_inertia: Vec<Sym3>,
    /// The step's external force and torque (about the centre at the step's start), summed
    /// over the riders in ascending node order.
    pub body_force: Vec<Vec3>,
    pub body_torque: Vec<Vec3>,
    /// The pose the last prediction left, which the body's velocity is derived against.
    pub body_pred_centre: Vec<Vec3>,
    pub body_pred_rot: Vec<Quat>,
    /// The world's spin integrator and angular speed limit, for the bodies' prediction.
    pub spin_form: SpinForm,
    pub max_angular_speed: Real,
    /// The world's planet (plan 020, phase 20.1), so the solve on any worker reads one gravity.
    pub planet: Option<crate::planet::Planet>,
    /// Parking is on (sleeping mode 2, phase 20.3): ground friction holds a body's corners still
    /// ([`crate::solver`]'s extra friction passes). Off, the solve is the recorded one, bit for bit.
    pub hold: bool,
    // Per packed joint (phase 5.5), ascending world index. Ends are packed node positions in the
    // order `[a0, a1, ra, b0, b1, rb]`. The solve writes the angle at the step's end, the last
    // substep's drive torque, the step's peak drive torque and whether the angle moved.
    pub joint_world: Vec<u32>,
    pub joint_ends: Vec<[u32; 6]>,
    pub joint_spec: Vec<JointSpec>,
    pub joint_angle: Vec<Real>,
    pub joint_torque: Vec<Real>,
    pub joint_peak: Vec<Real>,
    pub joint_moved: Vec<bool>,
    /// The joint's lock reached its break torque in this step (phase 14.1).
    pub joint_broke: Vec<bool>,
    /// The joint's pin passed its threshold in this step (plan 028, phase 28.4).
    pub joint_torn: Vec<bool>,
    /// The joint was hurt in this step (plan 028, phase 28.5).
    pub joint_hurt_now: Vec<bool>,
    // Per packed wheel (plan 014, phase 14.3), ascending world index. Ends are the two packed hub
    // nodes.
    pub wheel_world: Vec<u32>,
    pub wheel_ends: Vec<[u32; 2]>,
    pub wheel_spec: Vec<crate::wheel::WheelSpec>,
    // Wheel ground contacts for this step ([`crate::wheel::find_wheel_contacts`]): packed wheel
    // index in ascending order, and the plane and material under the wheel's lowest point.
    pub wheel_contact: Vec<u32>,
    pub wheel_normal: Vec<Vec3>,
    pub wheel_offset: Vec<Real>,
    pub wheel_material: Vec<u8>,
    /// Tick-integrated ground surface velocity at each wheel contact (m/s). Empty when no ground
    /// wave is active so the zero-wave path keeps every existing bit unchanged.
    pub wheel_vel: Vec<Vec3>,
    /// Normal impulse each wheel contact gave over the step, N s (output only, for the stamp).
    pub wheel_jn: Vec<Real>,
    // Characters (plan 028, phase 28.0), ascending world index. `chars` carry packed node numbers
    // (the torso, the first foot) and the state the solve writes back; `char_work` is the joules
    // the assists added this step (output only).
    pub char_world: Vec<u32>,
    pub chars: Vec<crate::character::CharSpec>,
    pub char_work: Real,
    /// Per packed node, the step's summed contact impulse (normal and friction, without the part
    /// that only drained old overlap), in N·s. Sized by the caller to ask for it (the stress
    /// estimate, phase 5.7); left empty, the solver records nothing. Never read by the solve.
    pub contact_impulse: Vec<Vec3>,
    /// Per packed node, the velocity change the structural damping pass made this step, m/s
    /// (plan 013, phase 13.6b). Sized with `contact_impulse` for the estimate; left empty, nothing
    /// is recorded. Never read by the solve.
    pub damp_dv: Vec<Vec3>,
    /// Per packed beam, the spring force (`last_lambda`'s units and sign) averaged over the step's
    /// substeps (plan 013, phase 13.6b): the stress estimate's reference, a step average like the
    /// estimate. Sized by the caller with `contact_impulse`; left empty, nothing is recorded.
    pub mean_lambda: Vec<Real>,
    // Craft contacts (plan 008, phase 8.5), in the search's `(kind, a, b)` order. Each side is
    // `(n0, n1, t)` in packed nodes: a sphere is `(node, NO_NODE, 0)`, a capsule the beam's two
    // ends and the parameter of its nearest point at the step's start. `craft_radius` is the two
    // radii summed; `craft_normal` the unit direction from side A to side B at the step's start,
    // used only when a substep starts with the two points on top of each other.
    pub craft_a: Vec<(u32, u32, Real)>,
    pub craft_b: Vec<(u32, u32, Real)>,
    pub craft_radius: Vec<Real>,
    pub craft_normal: Vec<Vec3>,
    /// Per craft contact, whether both sides are in one vessel (a self pair, plan 016); read off
    /// only, for the self-contact impulse readout.
    pub craft_self: Vec<bool>,
    /// Per craft contact, its normal impulse over the step, N·s, without the part that only drained
    /// old overlap (plan 024, phase 24.1; output only, for the impact events). Sized by the solve.
    pub craft_jn: Vec<Real>,
    /// Friction coefficient and recovery cap (m/s) of every craft contact.
    pub craft_mu: Real,
    pub craft_recovery: Real,
    /// What its solids touch (plan 031), sides in packed nodes and bodies, from the bottom of the pile
    /// up.
    pub solid: Vec<SolidContact>,
    /// Each one's place in the world's list.
    pub solid_world: Vec<u32>,
    /// Structural damping (phase 13.4), all empty while no node has a rate. Per packed node: its
    /// beam-connected piece ([`NO_PIECE`] for a pinned node). Per packed body: its piece. Per
    /// piece: the mass-weighted rate α (1/s) and whether a beam ties it to a pinned node.
    pub node_piece: Vec<u32>,
    pub body_piece: Vec<u32>,
    pub piece_rate: Vec<Real>,
    pub piece_anchored: Vec<bool>,
    /// Plan 040, phase 40.2: largest `w / compliance` of internal beams inside bodies resting in
    /// air (`CMD_SET_SLEEPING` mode 4), so [`crate::solver::substep_count_with`] keeps the awake
    /// substep count while skipping the beam solve. Zero in modes 0..=3 and in vacuum.
    pub min_omega2: Real,
}

/// A packed node in no damped piece (a pinned node).
pub const NO_PIECE: u32 = u32::MAX;

/// The second node of a craft contact side that is a sphere.
pub const NO_NODE: u32 = u32::MAX;

impl Island {
    /// Packed node `i` rides a body.
    #[inline(always)]
    pub fn rides(&self, i: usize) -> bool {
        self.node_body.get(i).is_some_and(|&b| b != NO_BODY)
    }

    /// The two packed nodes of beam contact index `k`: a packed beam, or past them a body's inner
    /// beam ([`Island::inner_a`]).
    #[inline(always)]
    pub fn beam_ends(&self, k: usize) -> (u32, u32) {
        let n = self.beam_a.len();
        if k < n { (self.beam_a[k], self.beam_b[k]) } else { (self.inner_a[k - n], self.inner_b[k - n]) }
    }

    /// Fraction along a beam where this ground constraint acts.
    #[inline]
    pub(crate) fn ground_fraction(&self, c: usize) -> Real {
        self.beam_t.get(c).copied().unwrap_or(0.5)
    }

    #[inline]
    pub(crate) fn ground_point(&self, c: usize, a: Vec3, b: Vec3) -> Vec3 {
        let t = self.ground_fraction(c);
        if t == 0.5 { (a + b) * 0.5 } else { a + (b - a) * t }
    }

    /// How many beams meet the ground at their midpoints: the packed ones, then the inner ones.
    #[inline(always)]
    pub fn contact_beams(&self) -> usize {
        self.beam_a.len() + self.inner_a.len()
    }
}

/// A node of a group parked whole that the step leaves out of the build (plan 038, phase 38.2):
/// it, its beams and its pairs join no island. False outside the build.
fn left_out(world: &World, i: usize) -> bool {
    world.park.left_out.get(i).is_some_and(|&g| g != u32::MAX)
}

/// The union-find behind [`build_islands_on`]: one parent per node slot, joined by riders of one
/// body, live beams, live joints and the last search's craft pairs, the smaller index always the
/// root. Resolve a node's island root with [`find_root`]. Read-only; the debug view (plan 026)
/// reads islands from it without building them.
pub fn components(world: &World) -> Vec<u32> {
    let mut parent = joined(world).0;
    parent.truncate(world.node_count() as usize);
    parent
}

/// [`components`], followed by one element per body slot, for the solids no movable node rides; and
/// each slot's element: its lowest movable rider, or that one.
fn joined(world: &World) -> (Vec<u32>, Vec<u32>) {
    let n = world.node_count() as usize;
    // Worked out once per node: the beam, joint and pair passes read it many times (phase 38.2).
    let mov: Vec<bool> = (0..n)
        .map(|i| {
            world.node_flags[i] & NODE_ALIVE != 0
                && (world.node_body[i] != NO_BODY || world.inv_mass[i] != 0.0)
                && !left_out(world, i)
        })
        .collect();
    let movable = |i: usize| mov[i];
    let inside = |a: usize, c: usize| {
        world.node_body[a] != NO_BODY && world.node_body[a] == world.node_body[c]
    };
    let slots = if world.shapes.is_empty() { 0 } else { world.body_slot_count() as usize };
    let mut parent: Vec<u32> = (0..(n + slots) as u32).collect();
    fn union(parent: &mut [u32], a: u32, c: u32) {
        let (ra, rc) = (find_root(parent, a), find_root(parent, c));
        if ra != rc {
            parent[ra.max(rc) as usize] = ra.min(rc);
        }
    }
    // Every rider of a body with the body's lowest rider, in node order.
    let mut first_rider = vec![u32::MAX; world.body_slot_count() as usize];
    for i in 0..n {
        let s = world.node_body[i];
        if s != NO_BODY && movable(i) {
            if first_rider[s as usize] == u32::MAX {
                first_rider[s as usize] = i as u32;
            } else {
                union(&mut parent, first_rider[s as usize], i as u32);
            }
        }
    }
    for b in 0..world.beam_count() {
        if !world.beam_alive(b) {
            continue;
        }
        let (a, c) = (
            world.beam_a[b as usize] as usize,
            world.beam_b[b as usize] as usize,
        );
        if movable(a) && movable(c) && !inside(a, c) {
            union(&mut parent, a as u32, c as u32);
        }
    }
    // Joints, ascending: which take part, and their movable nodes in one island.
    let joint_on = |j: usize| {
        let ns = world.joint_nodes[j];
        world.joint_nodes_live(j)
            && !world.joint_dead[j]
            && ns.iter().any(|&i| movable(i as usize))
            && !ns.iter().all(|&i| inside(ns[0] as usize, i as usize))
    };
    for j in 0..world.joint_count() as usize {
        if joint_on(j) {
            let ns = world.joint_nodes[j];
            let first = *ns.iter().find(|&&i| movable(i as usize)).unwrap();
            for &i in &ns {
                if movable(i as usize) {
                    union(&mut parent, first, i);
                }
            }
        }
    }
    // Craft pairs (phase 8.6), in the search's order: the movable nodes of both features in one
    // island, so touching craft solve together. Pinned nodes join nothing.
    for pair in &world.collide.pairs {
        let ns = pair_nodes(world, pair.kind, pair.a, pair.b);
        if let Some(&first) = ns.iter().find(|&&i| i != NO_NODE && movable(i as usize)) {
            for &i in &ns {
                if i != NO_NODE && movable(i as usize) {
                    union(&mut parent, first, i);
                }
            }
        }
    }
    // Solids and all they touch. The world and pinned nodes join nothing. A body's own element never
    // outranks a node, so an island with a movable node is still named by its lowest one.
    let element: Vec<u32> = (0..slots).map(|s| if first_rider[s] == u32::MAX { (n + s) as u32 } else { first_rider[s] }).collect();
    for c in &world.solids.contacts {
        let mut first = None;
        for i in contact_elements(c, &element, &movable) {
            match first {
                None => first = Some(i),
                Some(f) => union(&mut parent, f, i),
            }
        }
    }
    (parent, element)
}

/// The union-find elements of a solid contact's two sides, those that can move.
fn contact_elements<'a>(c: &SolidContact, element: &'a [u32], movable: &'a dyn Fn(usize) -> bool) -> impl Iterator<Item = u32> + 'a {
    let of = move |s: &Side| match s.n1 {
        ON_BODY => [element[s.n0 as usize], NO_NODE],
        _ => s.nodes().map(|i| if i != NO_NODE && movable(i as usize) { i } else { NO_NODE }),
    };
    let ([a, b], [c, d]) = (of(&c.high), of(&c.low));
    [a, b, c, d].into_iter().filter(|&i| i != NO_NODE)
}

/// The root of `x` in a [`components`] parent array, compressing the path as it goes.
pub fn find_root(parent: &mut [u32], mut x: u32) -> u32 {
    while parent[x as usize] != x {
        let up = parent[parent[x as usize] as usize];
        parent[x as usize] = up;
        x = up;
    }
    x
}

/// The island split: connected components of movable nodes and rigid bodies.
///
/// - Two movable nodes are in one island when a live beam joins them, directly or through other
///   movable nodes. A pinned node (inverse mass zero) never joins islands: it is copied into
///   every island that has a beam to it and is never moved.
/// - A node riding a rigid body (phase 5.3) joins as a movable node does, and every rider of
///   one body is in one island, so a body is in the island of the live nodes its riders have
///   beams to. A beam with both ends on one body is not packed at all: the body is rigid.
/// - Islands are ordered by their lowest movable or riding node index (`root`). Inside an
///   island, nodes and beams are in ascending world index order (pinned nodes among them), and
///   bodies in ascending slot order.
/// - A movable node with no beams is an island of its own; so is a body with no beam out.
/// - Live beams whose two ends are both pinned belong to no component. If there are any they
///   form one extra island after all the others (`root` is `u32::MAX`, no movable node).
///
/// - A live joint (phase 5.5) joins all its movable nodes, as a beam does; its pinned nodes are
///   copied in. A joint with no movable node, or with all six nodes on one body, is not packed.
///
/// - A solid contact (plan 031) joins what can move on its two sides. Solids of shapes alone that
///   touch no movable node are in islands after all of those, by slot (`root` is `u32::MAX`).
///
/// Union-find with the smaller index as root, so the root is the lowest joining index of the
/// component and no hashing or iteration order enters. Rebuilt every step.
pub fn build_islands(world: &World) -> Vec<Island> {
    build_islands_on(world, &Pool::new(), 1)
}

/// [`build_islands`], with the packing of the islands shared out over `workers` threads of `pool`
/// (the B3 follow-up of phase 8.13). Finding the islands stays on the calling thread; each island
/// is then packed from the world alone, so which thread packs it changes no bit.
pub fn build_islands_on(world: &World, pool: &Pool, workers: usize) -> Vec<Island> {
    let n = world.node_count() as usize;
    // A node riding a rigid body joins as a movable node does; the solve moves it through its
    // body. Two ends on one body: a beam inside the body, never packed.
    // Worked out once per node: the beam, joint and pair passes read it many times (phase 38.2).
    let mov: Vec<bool> = (0..n)
        .map(|i| {
            world.node_flags[i] & NODE_ALIVE != 0
                && (world.node_body[i] != NO_BODY || world.inv_mass[i] != 0.0)
                && !left_out(world, i)
        })
        .collect();
    let movable = |i: usize| mov[i];
    let inside = |a: usize, c: usize| {
        world.node_body[a] != NO_BODY && world.node_body[a] == world.node_body[c]
    };
    let (mut parent, element) = joined(world);
    let find = find_root;
    let joint_on = |j: usize| {
        let ns = world.joint_nodes[j];
        world.joint_nodes_live(j)
            && !world.joint_dead[j]
            && ns.iter().any(|&i| movable(i as usize))
            && !ns.iter().all(|&i| inside(ns[0] as usize, i as usize))
    };
    let wheel_on = |w: usize| {
        let [a, b] = world.wheel_nodes[w];
        world.wheel_live(w) && movable(a as usize) && inside(a as usize, b as usize)
    };
    // Island ids in ascending root order; roots are visited in ascending index.
    let mut island_of_root = vec![u32::MAX; n];
    let mut count = 0u32;
    for i in 0..n {
        if movable(i) && find(&mut parent, i as u32) == i as u32 {
            island_of_root[i] = count;
            count += 1;
        }
    }
    let mut nodes: Vec<Vec<u32>> = vec![Vec::new(); count as usize];
    let mut beams: Vec<Vec<u32>> = vec![Vec::new(); count as usize];
    let mut fixed_beams: Vec<u32> = Vec::new();
    let mut fixed_nodes: Vec<u32> = Vec::new();
    let mut inner: Vec<Vec<u32>> = vec![Vec::new(); count as usize];
    let mut air_omega2: Vec<Real> = vec![0.0; count as usize];
    for i in 0..n {
        if movable(i) {
            let r = find(&mut parent, i as u32);
            nodes[island_of_root[r as usize] as usize].push(i as u32);
        }
    }
    // Parked whole (plan 038, phase 38.2): every movable node parked. `park_islands` skips such an
    // island before any task reads it, so it is packed as its node list alone, not copied into a
    // solve buffer.
    let parked_whole: Vec<bool> = nodes
        .iter()
        .map(|ns| {
            world.park.ever
                && ns.iter().all(|&i| {
                    let i = i as usize;
                    world.node_flags[i] & crate::park::NODE_PARKED != 0
                })
        })
        .collect();
    for b in 0..world.beam_count() {
        if !world.beam_alive(b) {
            continue;
        }
        let (a, c) = (world.beam_a[b as usize], world.beam_b[b as usize]);
        // A beam of a group left out (phase 38.2) belongs to no island, even to a pinned node.
        if left_out(world, a as usize) || left_out(world, c as usize) {
            continue;
        }
        if inside(a as usize, c as usize) {
            // The body is rigid: a beam inside it carries nothing. Under a planet it still meets
            // the ground (phase 20.3); with none the island is the recorded one, bit for bit.
            if world.planet.is_some() && movable(a as usize) {
                let r = find(&mut parent, a);
                inner[island_of_root[r as usize] as usize].push(b);
            }
            // Plan 040, phase 40.2: when resting in air (mode 4), preserve the awake substep floor
            // from the body's internal beams so air integration keeps the same substep size.
            if world.sleep.on && world.sleep.air_rest && movable(a as usize) {
                let sa = world.node_segment[a as usize];
                let sb = world.node_segment[c as usize];
                let air_rest = |s: u32| {
                    s != crate::segment::NO_SEGMENT
                        && world.sleep.asleep.get(s as usize).copied().unwrap_or(0) != 0
                        && world.sleep.air.get(s as usize).copied().unwrap_or(0) != 0
                };
                if air_rest(sa) || air_rest(sb) {
                    let w = world.inv_mass[a as usize] + world.inv_mass[c as usize];
                    if w > 0.0 {
                        let comp = world.compliance[b as usize];
                        let o2 = if comp == 0.0 { Real::INFINITY } else { w / comp };
                        let r = find(&mut parent, a);
                        let id = island_of_root[r as usize] as usize;
                        if o2 > air_omega2[id] {
                            air_omega2[id] = o2;
                        }
                    }
                }
            }
            continue;
        }
        let home = if movable(a as usize) {
            Some(a)
        } else if movable(c as usize) {
            Some(c)
        } else {
            None
        };
        match home {
            Some(m) => {
                let r = find(&mut parent, m);
                let id = island_of_root[r as usize] as usize;
                beams[id].push(b);
                for e in [a, c] {
                    if !movable(e as usize) {
                        nodes[id].push(e);
                    }
                }
            }
            None => {
                fixed_beams.push(b);
                fixed_nodes.push(a);
                fixed_nodes.push(c);
            }
        }
    }
    let mut joints: Vec<Vec<u32>> = vec![Vec::new(); count as usize];
    // Characters (phase 28.0): to the island of their torso body.
    let mut chars: Vec<Vec<u32>> = vec![Vec::new(); count as usize];
    for c in 0..world.chars.len() {
        if world.character_live(c) && world.chars[c].seat_state != crate::character::SEAT_SEATED && movable(world.chars[c].node as usize) {
            let id = island_of_root[find(&mut parent, world.chars[c].node) as usize] as usize;
            // Legs on other bodies (phase 28.2): every foot must be in the torso's island, or the
            // character sits out (a leg torn off by a dead joint is no longer part of it).
            let (f0, fc) = (world.chars[c].foot_first, world.chars[c].foot_count);
            let mut together = true;
            for i in f0..f0 + fc {
                if !movable(i as usize) || island_of_root[find(&mut parent, i) as usize] as usize != id {
                    together = false;
                    break;
                }
            }
            if together {
                chars[id].push(c as u32);
            }
        }
    }
    // Wheels (phase 14.3): to the island of their hub nodes, which one body already joined.
    let mut wheels: Vec<Vec<u32>> = vec![Vec::new(); count as usize];
    for w in 0..world.wheel_count() as usize {
        if wheel_on(w) {
            let id = island_of_root[find(&mut parent, world.wheel_nodes[w][0]) as usize] as usize;
            wheels[id].push(w as u32);
        }
    }
    for j in 0..world.joint_count() as usize {
        if joint_on(j) {
            let ns = world.joint_nodes[j];
            let first = *ns.iter().find(|&&i| movable(i as usize)).unwrap();
            let id = island_of_root[find(&mut parent, first) as usize] as usize;
            joints[id].push(j as u32);
            for &i in &ns {
                if !movable(i as usize) {
                    nodes[id].push(i);
                }
            }
        }
    }
    // Craft pairs, in the search's order, to the island their movable nodes were joined into;
    // a pinned node of a pair comes along as a pinned beam end does.
    let mut crafts: Vec<Vec<usize>> = vec![Vec::new(); count as usize];
    for (p, pair) in world.collide.pairs.iter().enumerate() {
        let ns = pair_nodes(world, pair.kind, pair.a, pair.b);
        if let Some(&first) = ns.iter().find(|&&i| i != NO_NODE && movable(i as usize)) {
            let id = island_of_root[find(&mut parent, first) as usize] as usize;
            crafts[id].push(p);
            for &i in &ns {
                if i != NO_NODE && !movable(i as usize) {
                    nodes[id].push(i);
                }
            }
        }
    }
    // Bodies of shapes alone (plan 031): with the nodes they are joined to, or in islands of their
    // own after all the others, by lowest slot. A parked one is in none.
    let by_body = if world.shapes.is_empty() { Vec::new() } else { world.shapes_by_body() };
    let mut bare: Vec<u32> = by_body.iter().filter(|e| !world.shapes[e.1 as usize].parked).map(|e| e.0).collect();
    bare.dedup();
    if !bare.is_empty() {
        let mut ridden = vec![false; world.body_slot_count() as usize];
        for i in 0..n {
            if world.node_body[i] != NO_BODY && world.node_flags[i] & NODE_ALIVE != 0 {
                ridden[world.node_body[i] as usize] = true;
            }
        }
        bare.retain(|&s| !ridden[s as usize]);
    }
    let mut extra: Vec<Vec<u32>> = vec![Vec::new(); count as usize];
    let mut held: Vec<Vec<u32>> = vec![Vec::new(); count as usize];
    let mut solids: Vec<SolidIsland> = Vec::new();
    let mut solid_of = vec![u32::MAX; element.len()];
    for &s in &bare {
        let r = find(&mut parent, n as u32 + s) as usize;
        if r < n {
            extra[island_of_root[r] as usize].push(s);
            continue;
        }
        if solid_of[r - n] == u32::MAX {
            solid_of[r - n] = solids.len() as u32;
            solids.push(SolidIsland::default());
        }
        solids[solid_of[r - n] as usize].slots.push(s);
    }
    for (k, c) in world.solids.contacts.iter().enumerate() {
        let Some(i) = contact_elements(c, &element, &movable).next() else { continue };
        let r = find(&mut parent, i) as usize;
        let (list, ns) = if r < n {
            let id = island_of_root[r] as usize;
            (&mut held[id], &mut nodes[id])
        } else {
            let s = &mut solids[solid_of[r - n] as usize];
            (&mut s.held, &mut s.nodes)
        };
        list.push(k as u32);
        ns.extend(c.high.nodes().into_iter().chain(c.low.nodes()).filter(|&i| i != NO_NODE && !movable(i as usize)));
    }
    for s in &mut solids {
        s.nodes.sort_unstable();
        s.nodes.dedup();
    }
    let mut roots = Vec::with_capacity(count as usize);
    for (id, ns) in nodes.iter_mut().enumerate() {
        ns.sort_unstable();
        ns.dedup();
        let root = *ns
            .iter()
            .find(|&&i| movable(i as usize))
            .expect("island has a movable node");
        debug_assert_eq!(island_of_root[root as usize] as usize, id);
        roots.push(root);
    }
    fixed_nodes.sort_unstable();
    fixed_nodes.dedup();
    let with_nodes = count as usize + usize::from(!fixed_beams.is_empty());
    let total = with_nodes + solids.len();
    // Each island is packed from the world and its own lists alone.
    let pack_one = |id: usize| -> Island {
        if id < count as usize && parked_whole[id] {
            Island {
                root: roots[id],
                spin_form: world.spin_form,
                max_angular_speed: world.max_angular_speed,
                planet: world.planet,
                hold: world.park.on,
                node_world: nodes[id].clone(),
                ..Island::default()
            }
        } else if id < count as usize {
            let ns = &nodes[id];
            let mut isl = pack(world, ns, &beams[id], roots[id], &extra[id]);
            pack_shape_loads(world, &mut isl, &by_body);
            pack_solid(world, &mut isl, &held[id], ns);
            pack_joints(world, &mut isl, &joints[id], ns);
            pack_wheels(world, &mut isl, &wheels[id], ns);
            pack_chars(world, &mut isl, &chars[id], ns);
            // A character that levels with the ground stands on slopes: its paws, two points on a
            // rigid shin, take parking's extra friction passes (`HOLD_PASSES`) or creep downhill.
            isl.hold = isl.hold || isl.chars.iter().any(|c| c.level_ground != 0);
            pack_crafts(world, &mut isl, &crafts[id], ns);
            for &b in &inner[id] {
                isl.inner_a.push(local(ns, world.beam_a[b as usize]));
                isl.inner_b.push(local(ns, world.beam_b[b as usize]));
            }
            isl.min_omega2 = air_omega2[id];
            isl
        } else if id < with_nodes {
            pack(world, &fixed_nodes, &fixed_beams, u32::MAX, &[])
        } else {
            let s = &solids[id - with_nodes];
            let mut isl = pack(world, &s.nodes, &[], u32::MAX, &s.slots);
            pack_shape_loads(world, &mut isl, &by_body);
            pack_solid(world, &mut isl, &s.held, &s.nodes);
            pack_crafts(world, &mut isl, &[], &[]);
            isl
        }
    };
    let workers = workers.min(total);
    if workers <= 1 {
        return (0..total).map(pack_one).collect();
    }
    // Largest first (nodes plus beams), so the last island packed is a small one. Stored by id.
    let size = |id: usize| {
        if id < count as usize {
            nodes[id].len() + beams[id].len()
        } else if id < with_nodes {
            fixed_beams.len()
        } else {
            solids[id - with_nodes].slots.len()
        }
    };
    let mut order: Vec<usize> = (0..total).collect();
    order.sort_by_key(|&id| std::cmp::Reverse(size(id)));
    let slots: Vec<Mutex<Option<Island>>> = (0..total).map(|_| Mutex::new(None)).collect();
    let next = AtomicUsize::new(0);
    pool.run(workers, &|| loop {
        let k = next.fetch_add(1, Ordering::Relaxed);
        let Some(&id) = order.get(k) else { break };
        let isl = pack_one(id);
        *slots[id].lock().expect("packing an island panicked") = Some(isl);
    });
    slots
        .into_iter()
        .map(|m| m.into_inner().expect("packing an island panicked").expect("every island is packed"))
        .collect()
}

/// An island with no movable node: its body slots, contacts and pinned nodes, each ascending.
#[derive(Default)]
struct SolidIsland {
    slots: Vec<u32>,
    held: Vec<u32>,
    nodes: Vec<u32>,
}

/// A world node's place in an island whose nodes are `nodes` (ascending), or `u32::MAX` if it is
/// not there.
fn local(nodes: &[u32], i: u32) -> u32 {
    nodes.binary_search(&i).map_or(u32::MAX, |p| p as u32)
}

/// Attach a moving pressure boundary only to a single deformable solve. A
/// rigid or disconnected assembly retains the tick-start force and torque.
pub(crate) fn pack_pressure(world: &World, islands: &mut [Island]) {
    let h = &world.hull;
    'chamber: for &(index, inside, outside, liquid) in &world.pressure {
        if inside == outside && liquid == 0.0 { continue; }
        let Some(first) = h.compartment.iter().position(|&c| c == index) else { continue };
        let Some(isl) = islands.iter_mut().find(|i| i.node_world.binary_search(&h.a[first]).is_ok()) else { continue };
        let mut faces = Vec::new();
        let mut sealed = true;
        for t in first..h.a.len() {
            if h.compartment[t] != index { continue; }
            if !world.hull_tri_live(t) { continue 'chamber; }
            if world.hull_tri_breached(t) {
                sealed = false;
                continue;
            }
            let ids = [h.a[t], h.b[t], h.c[t]].map(|n| local(&isl.node_world, n));
            if ids.iter().any(|&n| n == u32::MAX || isl.rides(n as usize)) { continue 'chamber; }
            faces.push(ids);
        }
        let volume = if sealed { world.compartment_volume(index) } else { 0.0 };
        isl.pressure.push(Pressure { faces, inside, outside, volume, liquid });
    }
}

// Loose fragments generally arrive as one contiguous run of riders per body.
// Check the topology every tick. Even one joining constraint, a free node,
// or a repeated out-of-order body needs the ordinary component builder.
pub(crate) fn pack_loose_bodies(world: &World, scratch: &mut Vec<Island>) -> Option<Vec<Island>> {
    if world.beam_count() != 0 || world.joint_count() != 0 || world.wheel_count() != 0
        || !world.shapes.is_empty() || !world.chars.is_empty() || !world.collide.pairs.is_empty() || world.struct_damp_on
        || world.node_flags.iter().any(|f| f & NODE_ALIVE == 0)
        || world.node_body.contains(&NO_BODY) || !world.node_body.is_sorted()
    {
        return None;
    }
    let mut islands = std::mem::take(scratch);
    let mut first = 0u32;
    let mut count = 0;
    for group in world.node_body.chunk_by(|a, b| a == b) {
        if count == islands.len() {
            islands.push(Island::default());
        }
        let isl = &mut islands[count];
        // Transfer only empty allocations. The previous solve can have had
        // a completely different topology, materials, contacts and forces.
        macro_rules! recycle {
            ($($field:ident),*) => {
                *isl = Island {
                    root: first,
                    spin_form: world.spin_form,
                    max_angular_speed: world.max_angular_speed,
                    planet: world.planet,
                    hold: world.park.on,
                    $($field: {
                        isl.$field.clear();
                        std::mem::take(&mut isl.$field)
                    },)*
                    ..Island::default()
                };
            };
        }
        recycle!(
            node_world, pos, vel, force, radius, inv_mass, node_body, offset,
            body_world, body_centre, body_rot, body_vel, body_omega, body_mass,
            body_inv_mass, body_inertia, body_inv_inertia, body_force, body_torque,
            body_pred_centre, body_pred_rot, contact_node, contact_normal,
            contact_offset, contact_material, contact_jn
        );
        let end = first + group.len() as u32;
        pack_nodes(world, isl, first..end, &group[..1]);
        pack_crafts(world, isl, &[], &[]);
        first = end;
        count += 1;
    }
    islands.truncate(count);
    Some(islands)
}

#[test]
fn loose_body_scratch_matches_normal_packing_across_releases() {
    let mut w = World::new();
    let mut scratch = Vec::new();
    for x in [0.0, 4.0] {
        let segment = w.add_segment(u32::MAX, 0, 0.01, 1e-5).unwrap();
        for k in 0..8 {
            let p = Vec3::new(x + (k & 1) as Real, (k & 2) as Real, (k & 4) as Real);
            let n = w.add_node(p, 1.0, 0.1).index;
            assert!(w.assign_node_segment(n, segment));
        }
        w.make_rigid(&[segment]).unwrap();
        w.force[1] = Vec3::new(2.0, x, -1.0);
        scratch = pack_loose_bodies(&w, &mut scratch).unwrap();
        assert_eq!(scratch, build_islands(&w));
        scratch[0].contact_node.push(3);
        scratch[0].contact_jn.push(7.0);
        scratch[0].skipped = true;
    }
    w.add_node(Vec3::ZERO, 1.0, 0.1);
    assert!(pack_loose_bodies(&w, &mut scratch).is_none());
}

fn pack_nodes(world: &World, island: &mut Island, nodes: impl Iterator<Item = u32>, slots: &[u32]) {
    for &s in slots {
        let u = s as usize;
        island.body_world.push(s);
        island.body_centre.push(world.body_centre[u]);
        island.body_rot.push(world.body_rot[u]);
        island.body_vel.push(world.body_vel[u]);
        island.body_omega.push(world.body_omega[u]);
        island.body_mass.push(world.body_mass[u]);
        island.body_inv_mass.push(1.0 / world.body_mass[u]);
        island.body_inertia.push(world.body_inertia[u]);
        island.body_inv_inertia.push(world.body_inv_inertia[u]);
        island.body_force.push(Vec3::ZERO);
        island.body_torque.push(Vec3::ZERO);
        island.body_pred_centre.push(world.body_prev_centre[u]);
        island.body_pred_rot.push(world.body_prev_rot[u]);
    }
    for i in nodes {
        let u = i as usize;
        island.node_world.push(i);
        island.pos.push(world.pos[u]);
        island.vel.push(world.vel[u]);
        island.force.push(world.force[u]);
        island.radius.push(world.radius[u]);
        let s = world.node_body[u];
        if s == NO_BODY {
            island.inv_mass.push(world.inv_mass[u]);
            island.node_body.push(NO_BODY);
            island.offset.push(Vec3::ZERO);
        } else {
            // A rider: its mass is in its body, which takes its force and the force's torque.
            // On a planet the rider's own weight `m g(p)` joins it, so a body spanning a curved
            // field feels the summed pull and its torque (brief D3); with no planet the body's
            // gravity is added once at its centre in `predict_body`, as before.
            let b = slots.binary_search(&s).expect("a rider's body is packed");
            let f = match &world.planet {
                Some(p) if world.inv_mass[u] != 0.0 => world.force[u] + p.gravity(world.pos[u]) * (1.0 / world.inv_mass[u]),
                _ => world.force[u],
            };
            island.inv_mass.push(0.0);
            island.node_body.push(b as u32);
            island.offset.push(world.node_offset[u]);
            island.body_force[b] = island.body_force[b] + f;
            island.body_torque[b] =
                island.body_torque[b] + (world.pos[u] - island.body_centre[b]).cross(f);
        }
    }
}

/// What pulls and pushes on the shapes of the packed bodies from outside
/// ([`World::shape_load`]), each at its own place, as [`pack_nodes`] adds a rider's.
fn pack_shape_loads(world: &World, island: &mut Island, by_body: &[(u32, u32)]) {
    if by_body.is_empty() || (world.planet.is_none() && world.solids.force.is_empty() && world.solids.blast.is_empty() && !world.water.ever) {
        return;
    }
    for b in 0..island.body_world.len() {
        let slot = island.body_world[b];
        for &(_, k) in by_body[by_body.partition_point(|e| e.0 < slot)..].iter().take_while(|e| e.0 == slot) {
            let k = k as usize;
            let loads = world.shape_load(k);
            for (f, at) in loads {
                island.body_force[b] = island.body_force[b] + f;
                island.body_torque[b] = island.body_torque[b] + (at - island.body_centre[b]).cross(f);
            }
            if let Some(&(f, turn)) = world.solids.blast.get(k) {
                island.body_force[b] = island.body_force[b] + f;
                island.body_torque[b] = island.body_torque[b] + (loads[0].1 - island.body_centre[b]).cross(f) + turn;
            }
            if loads[1].0 != Vec3::ZERO {
                island.body_torque[b] = island.body_torque[b] + world.shape_water_spin(k);
            }
        }
    }
}

/// Adds the listed solid contacts, from the bottom of the pile up: a push found low then carries
/// what stands on it in the same pass.
fn pack_solid(world: &World, island: &mut Island, held: &[u32], nodes: &[u32]) {
    if held.is_empty() {
        return;
    }
    let mut pull = Vec3::ZERO;
    for b in 0..island.body_world.len() {
        pull = pull + island.body_force[b];
        if world.planet.is_none() {
            pull = pull + crate::planet::FLAT_GRAVITY * island.body_mass[b];
        }
    }
    let height = |s: &Side| -> Option<Real> {
        match (s.n0, s.n1) {
            (NO_NODE, _) => None,
            (b, ON_BODY) => {
                let b = b as usize;
                Some(world.body_centre[b] + world.body_rot[b].rotate(s.at))
            }
            (i, _) => Some(world.pos[i as usize]),
        }
        .map(|p| -pull.dot(p))
    };
    let mut order: Vec<(Real, u32)> = held
        .iter()
        .map(|&k| {
            let c = &world.solids.contacts[k as usize];
            (height(&c.high).or(height(&c.low)).unwrap_or(0.0), k)
        })
        .collect();
    order.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
    let here = |mut s: Side| {
        if s.n1 == ON_BODY {
            s.n0 = island.body_world.binary_search(&s.n0).expect("a contact's body is packed") as u32;
        } else {
            [s.n0, s.n1] = [s.n0, s.n1].map(|i| if i == NO_NODE { NO_NODE } else { local(nodes, i) });
        }
        s
    };
    island.solid = order
        .iter()
        .map(|&(_, k)| {
            let c = world.solids.contacts[k as usize];
            SolidContact { high: here(c.high), low: here(c.low), ..c }
        })
        .collect();
    island.solid_world = order.iter().map(|e| e.1).collect();
    if let Some(ground) = world.ground() {
        (island.mat_stiffness, island.mat_damping, island.mat_friction) = ground.materials();
    }
}

/// Copies the listed nodes and beams (both ascending), and the bodies the nodes ride
/// and the `bare` ones (ascending slot), into one packed island.
fn pack(world: &World, nodes: &[u32], beams: &[u32], root: u32, bare: &[u32]) -> Island {
    let mut island = Island {
        root,
        spin_form: world.spin_form,
        max_angular_speed: world.max_angular_speed,
        planet: world.planet,
        hold: world.park.on,
        ..Island::default()
    };
    let mut slots: Vec<u32> = nodes
        .iter()
        .map(|&i| world.node_body[i as usize])
        .filter(|&s| s != NO_BODY)
        .chain(bare.iter().copied())
        .collect();
    slots.sort_unstable();
    slots.dedup();
    pack_nodes(world, &mut island, nodes.iter().copied(), &slots);
    let boost = world.sleep.on && world.sleep.boosting();
    for &b in beams {
        let u = b as usize;
        island.beam_world.push(b);
        island.beam_a.push(local(nodes, world.beam_a[u]));
        island.beam_b.push(local(nodes, world.beam_b[u]));
        island.rest.push(world.rest[u]);
        island.rest0.push(world.rest0[u]);
        island.compliance.push(world.compliance[u]);
        // A just-woken segment's beams solve with extra damping (phase 5.8); untouched otherwise.
        island.damping.push(if boost {
            let (sa, sb) = (world.node_segment[world.beam_a[u] as usize], world.node_segment[world.beam_b[u] as usize]);
            world.damping[u] * world.sleep.damp_scale(sa, sb)
        } else {
            world.damping[u]
        });
        island.yield_strain.push(world.hot_yield(u));
        island.break_strain.push(world.hot_break(u));
        island.beam_flags.push(world.beam_flags[u]);
        island.last_lambda.push(world.last_lambda[u]);
    }
    if world.struct_damp_on {
        let mut sw = crate::clock::Stopwatch::start();
        pack_pieces(world, &mut island);
        crate::clock::add_damp(sw.lap());
    }
    island
}

/// Finds a packed island's beam-connected pieces for structural damping (phase 13.4): movable
/// nodes (loose or riding) joined by packed beams whose ends both move, and every rider of one
/// body together. Joints and craft contacts never join pieces. A piece is anchored when a beam
/// ties it to a pinned node. Pieces are numbered by their lowest packed node, so the order is the
/// packed node order. Each piece's rate is its nodes' rates weighted by their mass.
fn pack_pieces(world: &World, island: &mut Island) {
    let n = island.node_world.len();
    let moves = |i: usize| island.node_body[i] != NO_BODY || island.inv_mass[i] != 0.0;
    let mut parent: Vec<u32> = (0..n as u32).collect();
    fn find(parent: &mut [u32], mut x: u32) -> u32 {
        while parent[x as usize] != x {
            let up = parent[parent[x as usize] as usize];
            parent[x as usize] = up;
            x = up;
        }
        x
    }
    fn union(parent: &mut [u32], a: u32, c: u32) {
        let (ra, rc) = (find(parent, a), find(parent, c));
        if ra != rc {
            parent[ra.max(rc) as usize] = ra.min(rc);
        }
    }
    let mut first_rider = vec![u32::MAX; island.body_world.len()];
    for i in 0..n {
        let b = island.node_body[i];
        if b != NO_BODY {
            if first_rider[b as usize] == u32::MAX {
                first_rider[b as usize] = i as u32;
            } else {
                union(&mut parent, first_rider[b as usize], i as u32);
            }
        }
    }
    for k in 0..island.beam_a.len() {
        let (a, c) = (island.beam_a[k], island.beam_b[k]);
        if moves(a as usize) && moves(c as usize) {
            union(&mut parent, a, c);
        }
    }
    let mut piece_of_root = vec![NO_PIECE; n];
    let mut node_piece = vec![NO_PIECE; n];
    let mut count = 0u32;
    for i in 0..n {
        if !moves(i) {
            continue;
        }
        let r = find(&mut parent, i as u32) as usize;
        if piece_of_root[r] == NO_PIECE {
            piece_of_root[r] = count;
            count += 1;
        }
        node_piece[i] = piece_of_root[r];
    }
    let mut anchored = vec![false; count as usize];
    for k in 0..island.beam_a.len() {
        let (a, c) = (island.beam_a[k] as usize, island.beam_b[k] as usize);
        if moves(a) != moves(c) {
            anchored[node_piece[if moves(a) { a } else { c }] as usize] = true;
        }
    }
    let mut mass = vec![0.0 as Real; count as usize];
    let mut weighted = vec![0.0 as Real; count as usize];
    for i in 0..n {
        let p = node_piece[i];
        let w = island.node_world[i] as usize;
        let im = world.inv_mass[w];
        if p == NO_PIECE || im == 0.0 {
            continue;
        }
        let m = 1.0 / im;
        mass[p as usize] += m;
        weighted[p as usize] += m * world.struct_damp[w];
    }
    island.piece_rate = (0..count as usize)
        .map(|p| if mass[p] > 0.0 { weighted[p] / mass[p] } else { 0.0 })
        .collect();
    island.body_piece = first_rider.iter().map(|&i| node_piece.get(i as usize).copied().unwrap_or(NO_PIECE)).collect();
    island.node_piece = node_piece;
    island.piece_anchored = anchored;
}

/// Adds the listed joints (ascending) to a packed island, after its nodes.
fn pack_joints(world: &World, island: &mut Island, joints: &[u32], nodes: &[u32]) {
    for &j in joints {
        let u = j as usize;
        island.joint_world.push(j);
        island
            .joint_ends
            .push(world.joint_nodes[u].map(|i| local(nodes, i)));
        island.joint_spec.push(world.joint_spec(u));
        island.joint_angle.push(world.joint_angle[u]);
        island.joint_torque.push(0.0);
        island.joint_peak.push(0.0);
        island.joint_moved.push(false);
        island.joint_broke.push(false);
        island.joint_torn.push(false);
        island.joint_hurt_now.push(false);
    }
}

/// Adds the listed characters (ascending) to a packed island. The feet are consecutive world
/// nodes on the torso's body, so in one island they are consecutive packed nodes too.
fn pack_chars(world: &World, island: &mut Island, chars: &[u32], nodes: &[u32]) {
    for &c in chars {
        let mut s = world.chars[c as usize];
        s.node = local(nodes, s.node);
        s.foot_first = local(nodes, s.foot_first);
        // The legs' joints, as packed numbers (a leg whose joint is not in this island sits out).
        for k in 0..s.leg_count as usize {
            for j in [&mut s.leg_hip[k], &mut s.leg_knee[k], &mut s.leg_ankle[k]] {
                *j = match island.joint_world.binary_search(j) {
                    Ok(p) => p as u32,
                    Err(_) => crate::character::NO_LEG,
                };
            }
        }
        island.char_world.push(c);
        island.chars.push(s);
    }
}

/// Adds the listed wheels (ascending) to a packed island, after its joints.
fn pack_wheels(world: &World, island: &mut Island, wheels: &[u32], nodes: &[u32]) {
    for &w in wheels {
        let u = w as usize;
        island.wheel_world.push(w);
        island.wheel_ends.push(world.wheel_nodes[u].map(|i| local(nodes, i)));
        island.wheel_spec.push(world.wheel_spec(u));
    }
}

/// The nodes of a craft pair's two features: `[a0, a1, b0, b1]`, a sphere's second [`NO_NODE`].
pub(crate) fn pair_nodes(world: &World, kind: u32, a: u32, b: u32) -> [u32; 4] {
    let ends = |k: u32| (world.beam_a[k as usize], world.beam_b[k as usize]);
    match kind {
        PAIR_SPHERE_SPHERE => [a, NO_NODE, b, NO_NODE],
        PAIR_SPHERE_CAPSULE => {
            let (b0, b1) = ends(b);
            [a, NO_NODE, b0, b1]
        }
        _ => {
            let (a0, a1) = ends(a);
            let (b0, b1) = ends(b);
            [a0, a1, b0, b1]
        }
    }
}

/// Adds the listed craft pairs (indices into the search's list, ascending) to a packed island,
/// after its nodes, with its sides' parameters and the direction between its nearest points
/// measured at the step's start, as the search measured them. Islands are joined on contact
/// (8.6), so every listed pair's nodes are here; the check stays as a guard.
fn pack_crafts(world: &World, island: &mut Island, pairs: &[usize], nodes: &[u32]) {
    let (mu, recovery) = world.collide.contact_settings();
    island.craft_mu = mu;
    island.craft_recovery = recovery;
    let here = |i: u32| i == NO_NODE || nodes.binary_search(&i).is_ok();
    let pk = |i: u32| if i == NO_NODE { NO_NODE } else { local(nodes, i) };
    for &p in pairs {
        let pair = world.collide.pairs[p];
        let ns = pair_nodes(world, pair.kind, pair.a, pair.b);
        if !ns.iter().all(|&i| here(i)) {
            continue;
        }
        let pos = |i: u32| world.pos[i as usize];
        let lerp = |a: Vec3, b: Vec3, t: Real| a + (b - a) * t;
        let (s, t, ra, rb) = match pair.kind {
            PAIR_SPHERE_SPHERE => (0.0, 0.0, world.radius[pair.a as usize], world.radius[pair.b as usize]),
            PAIR_SPHERE_CAPSULE => {
                let t = closest_on_segment(pos(ns[0]), pos(ns[2]), pos(ns[3]));
                (0.0, t, world.radius[pair.a as usize], capsule_radius(world, pair.b))
            }
            _ => {
                let (s, t) = closest_segments(pos(ns[0]), pos(ns[1]), pos(ns[2]), pos(ns[3]));
                (s, t, capsule_radius(world, pair.a), capsule_radius(world, pair.b))
            }
        };
        let side = |n0: u32, n1: u32, u: Real| if n1 == NO_NODE { pos(n0) } else { lerp(pos(n0), pos(n1), u) };
        let d = side(ns[2], ns[3], t) - side(ns[0], ns[1], s);
        let len = d.length();
        island.craft_a.push((pk(ns[0]), pk(ns[1]), s));
        island.craft_b.push((pk(ns[2]), pk(ns[3]), t));
        // Pushed only on overlap beyond the pair's rest margin (16.2): may go below zero.
        island.craft_radius.push(ra + rb - pair.rest);
        // A self pair that has crossed pushes along the side it came from (16.4).
        let is_self = world.node_vessel(ns[0]) == world.node_vessel(ns[2]);
        let normal = if is_self && pair.side.length() > 0.0 {
            pair.side
        } else if len > 0.0 {
            d / len
        } else {
            Vec3::new(0.0, 1.0, 0.0)
        };
        island.craft_normal.push(normal);
        island.craft_self.push(is_self);
    }
}

/// Copies solved state back to the world arrays.
pub fn copy_back(world: &mut World, island: &Island) {
    for (p, &c) in island.char_world.iter().enumerate() {
        let (c, s) = (c as usize, &island.chars[p]);
        world.chars[c].state = s.state;
        world.chars[c].cap_steps = s.cap_steps;
        world.chars[c].timer = s.timer;
        world.chars[c].phase = s.phase;
        world.chars[c].stuck_t = s.stuck_t;
        world.chars[c].stuck_x = s.stuck_x;
        world.chars[c].stuck_on = s.stuck_on;
        world.chars[c].fall_peak = s.fall_peak;
        world.chars[c].landing_hold = s.landing_hold;
    }
    world.assist_work += island.char_work;
    for (p, &w) in island.node_world.iter().enumerate() {
        world.pos[w as usize] = island.pos[p];
        world.vel[w as usize] = island.vel[p];
    }
    for (p, &w) in island.beam_world.iter().enumerate() {
        world.rest[w as usize] = island.rest[p];
        world.beam_flags[w as usize] = island.beam_flags[p];
        world.last_lambda[w as usize] = island.last_lambda[p];
    }
    for (p, &s) in island.body_world.iter().enumerate() {
        let s = s as usize;
        world.body_centre[s] = island.body_centre[p];
        world.body_rot[s] = island.body_rot[p];
        world.body_vel[s] = island.body_vel[p];
        world.body_omega[s] = island.body_omega[p];
        world.body_prev_centre[s] = island.body_pred_centre[p];
        world.body_prev_rot[s] = island.body_pred_rot[p];
    }
    for (c, &k) in island.solid.iter().zip(&island.solid_world) {
        let to = &mut world.solids.contacts[k as usize];
        (to.push, to.rub) = (c.push, c.rub);
    }
    for (p, &j) in island.joint_world.iter().enumerate() {
        let j = j as usize;
        world.joint_angle[j] = island.joint_angle[p];
        world.joint_torque[j] = island.joint_torque[p];
        world.joint_peak[j] = island.joint_peak[p];
        if island.joint_moved[p] {
            world.joint_moved(j);
        }
        if island.joint_broke[p] {
            world.joint_lock_broke(j);
        }
        if island.joint_hurt_now[p] {
            world.joint_hurt_now(j);
        }
        if island.joint_torn[p] {
            world.joint_pin_broke(j);
        }
    }
}
