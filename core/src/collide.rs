//! Collision surface flags and coarse shapes (plan 008, phase 8.3), and the contact search over
//! them (phase 8.4).
//!
//! **Data (8.3).** Which nodes and beams are on the outside of a part (`CMD_SET_COLLIDE`), and one
//! coarse capsule per part (`CMD_ADD_COARSE_SHAPE`) that holds every surface sphere of the part. In
//! the state hash only once a command has run, so a world that never sent either hashes as before.
//!
//! **The search (8.4).** Each step, before islands are built, in a world with collide data: the
//! vessel id guarantee (every live node has a current vessel id; a spawn is checked like a split),
//! then three levels, every one conservative, so the result is exactly the pairs a brute-force
//! all-pairs test keeps:
//!
//! 1. *Vessel boxes.* A surface feature (a flagged node's sphere, a flagged beam's capsule) gets
//!    its box grown by its radius, its fastest point's travel in one step, half the skin and
//!    [`BROAD_SLACK`]. A vessel's box is its surface points' box grown by its largest radius and
//!    speed, so it holds its features' boxes without making them. Boxes are sorted by
//!    `(min x, id)` and swept on x; overlapping pairs of vessels go on, and only their vessels'
//!    features are made.
//! 2. *Coarse capsules.* A coarse shape counts for a vessel when both its nodes are alive and in
//!    it. A feature inside such a shape (every point within its radius) can only touch something
//!    the shape itself comes within reach of. A shape is *hot* when, for some vessel pair, some
//!    feature of the other vessel is not shown out of reach (by lying in one of that vessel's
//!    shapes that is out of reach, or by a direct distance). A feature inside a shape that is not
//!    hot is dropped.
//! 3. *Sorted cell keys.* After a fast craft splits, the pieces often travel together. In that
//!    case grow the grid boxes by speeds relative to a shared velocity (see [`grid_speeds`]).
//!    Each feature left adds `(key, feature)` for every cell its box touches;
//!    the list is sorted, and features sharing a key from different vessels whose boxes overlap
//!    are candidates. A feature over more than [`MAX_CELLS_PER_FEATURE`] cells is tried against
//!    every kept feature instead.
//!
//! Candidates are measured exactly ([`measure_pair`]) in their canonical form and kept when
//! `gap < margin`, `margin = |Δv| · Δt + CONTACT_SKIN`, after the rules in [`pair_allowed`]. The
//! list is sorted by `(kind, a, b)`. Nothing of the search is in the state hash: it is a pure
//! function of the hashed state.
//!
//! **The solve (8.5).** Each pair whose features are all packed in one island becomes a craft
//! contact of that island ([`crate::island::build_islands`]), solved after the ground contacts in
//! every substep ([`crate::solver::push_craft_contact`]). The friction coefficient and the
//! recovery cap are [`Collide::contact`] (`CMD_SET_CONTACT`), hashed only once sent.
//!
//! **Spawned overlap (8.7).** Two vessels whose first listed pairs already overlap deeper than
//! one step's recovery are *ghosted*: their pairs are dropped, and each step the two are moved
//! apart as wholes by the recovery cap times the step, positions only, until no pair of theirs
//! overlaps. Local contacts cannot do it: crossed hollow walls lock, and pushing them squeezes the
//! wall between features on both sides until beams yield (ER 008 phase 8.7).

use crate::contact::CONTACT_SKIN;
use crate::event::{Event, EVENT_CONTACT_BEGAN, EVENT_CONTACT_ENDED};
use crate::real::{Real, Vec3};
use crate::vessel::NO_VESSEL;
use crate::world::{World, NODE_PINNED};
use crate::STEP_SECONDS;

/// Slots one `CMD_SET_COLLIDE` number carries: 24 bits, exact in any float.
pub const COLLIDE_BITS_PER_NUMBER: u32 = 24;
/// Slots one `CMD_SET_COLLIDE` record carries (six numbers).
pub const COLLIDE_SLOTS_PER_RECORD: u32 = 6 * COLLIDE_BITS_PER_NUMBER;

/// A surface node's sphere against another's. `a < b`, both node indices.
pub const PAIR_SPHERE_SPHERE: u32 = 0;
/// A surface node's sphere against a surface beam's capsule. `a` is the node, `b` the beam.
pub const PAIR_SPHERE_CAPSULE: u32 = 1;
/// Two surface beams' capsules. `a < b`, both beam indices.
pub const PAIR_CAPSULE_CAPSULE: u32 = 2;

/// Cell size of the surface grid, metres, when none is set and parts are of ordinary size (0.5, 1 and 2 m give the same pairs;
/// 1 m and 2 m tied fastest on B3's layout, 0.5 m was slower; ER 008 phase 8.4).
pub const DEFAULT_CELL_SIZE: Real = 1.0;

/// Added to every broad-phase reach, metres, so rounding in a box, a containment test or a coarse
/// distance can never drop a pair the exact test keeps. Only costs candidates.
pub const BROAD_SLACK: Real = 1.0e-4;

/// A feature whose grown box covers more cells than this skips the grid and is tried against
/// every kept feature (a very fast or very long one), so one box never floods the key list.
pub const MAX_CELLS_PER_FEATURE: u64 = 512;

/// Cell coordinates are clamped to ±(2^20 − 1) before packing 21 bits each into a key. Clamping
/// keeps order, so two boxes that share a cell still share one after it.
const CELL_LIMIT: i64 = (1 << 20) - 1;

/// Marks a feature over more than [`MAX_CELLS_PER_FEATURE`] cells in the key list. No cell key
/// reaches it: they use 63 bits.
const BIG_KEY: u64 = u64::MAX;

/// Craft-against-craft friction coefficient when `CMD_SET_CONTACT` was never sent (phase 8.5): a
/// middling metal-on-metal value.
pub const DEFAULT_CRAFT_FRICTION: Real = 0.5;

/// The fastest a craft contact drains overlap it started a substep with, m/s, when
/// `CMD_SET_CONTACT` was never sent: the ground's [`crate::solver::RECOVERY_SPEED`].
pub const DEFAULT_CRAFT_RECOVERY: Real = 2.0;

#[derive(Default)]
pub struct Collide {
    /// Set by the first `CMD_SET_COLLIDE` or `CMD_ADD_COARSE_SHAPE`.
    pub ever: bool,
    /// One bit per node slot and per beam slot, 64 to a word. A slot past the end is unflagged.
    pub node: Vec<u64>,
    pub beam: Vec<u64>,
    /// Per coarse shape: the two nodes carrying the capsule axis, its radius and the part id.
    pub shape_a: Vec<u32>,
    pub shape_b: Vec<u32>,
    pub shape_radius: Vec<Real>,
    pub shape_vessel: Vec<u32>,
    /// Not hashed. Grid cell size, metres; 0 fits it to the features ([`fitting_cell_size`]). Any size gives the same
    /// pairs; only the time changes.
    pub cell_size: Real,
    /// Not hashed. Nodes or beams were added, or flags set, since the last vessel check: the next
    /// search checks vessel ids first (the vessel id guarantee).
    pub ids_stale: bool,
    /// Not hashed. The last search's pairs, sorted by `(kind, a, b)`.
    pub pairs: Vec<CraftPair>,
    /// Not hashed. The last search's counters.
    pub stats: SearchStats,
    /// Craft contact friction coefficient and recovery cap in m/s, once `CMD_SET_CONTACT` has
    /// run (phase 8.5); hashed only then. `None` means [`DEFAULT_CRAFT_FRICTION`] and
    /// [`DEFAULT_CRAFT_RECOVERY`].
    pub contact: Option<(Real, Real)>,
    /// Not hashed (it decides events only). The vessel pairs `(lower, higher)` that had at least
    /// one listed pair at the last search, ascending (phase 8.6): a pair missing from it is a
    /// new touch, for [`crate::event::EVENT_CONTACT_BEGAN`] and the craft contact wake.
    pub touching: Vec<(u32, u32)>,
    /// Ghosted vessel pairs (phase 8.7), each as its two vessels' lowest live nodes when it began,
    /// ascending; hashed while non-empty. See [`World::ghost_pass`].
    pub ghosts: Vec<(u32, u32)>,
    /// Per node slot, its part tag (plan 016, phase 16.1; `CMD_SET_PART`): the assembler's tree
    /// entry that owns the node. [`NO_PART`] for an untagged node or a slot past the end. Hashed
    /// only once `CMD_SET_SELF_COLLIDE` has run, so a host that always sends tags moves no older
    /// recording's hash.
    pub part: Vec<u32>,
    /// The self-collision mode once `CMD_SET_SELF_COLLIDE` has run (hashed only then):
    /// [`SELF_OFF`] or [`SELF_FORCED`]. `None` is off.
    pub self_mode: Option<u32>,
    /// The rest-overlap table (plan 016, phase 16.2; [`crate::rest`]): per entry, a pair in
    /// canonical form sorted by `(kind, a, b)`, its margin `m0` in metres and the joint it was
    /// sampled for ([`crate::rest::REST_NO_JOINT`] for none). Hashed while `self_mode` is set.
    pub rest_kind: Vec<u32>,
    pub rest_a: Vec<u32>,
    pub rest_b: Vec<u32>,
    pub rest_m0: Vec<Real>,
    pub rest_joint: Vec<u32>,
    /// One bit per node slot: tagged or activated since the last self-on search, whose rest
    /// overlaps that search captures. Hashed while `self_mode` is set.
    pub rest_new: Vec<u64>,
    /// Not hashed, saved. Vessel pairs `(lower, higher)` that parted at a hot beam in the last split
    /// check; the next search captures what they overlap ([`crate::rest`], plan 035).
    pub torn: Vec<(u32, u32)>,
    /// Activation (phase 16.3; [`crate::activate`]), hashed while the mode is [`SELF_ON`]: one bit
    /// per node slot of an active part, the nodes whose parts activate at the next pass, and the
    /// fold table (per entry, three frame nodes per side, the two frames' rest rotation, and the
    /// locked joint of a joint-only boundary or [`crate::activate::FOLD_NO_JOINT`]).
    pub active: Vec<u64>,
    pub act_pending: Vec<u32>,
    pub fold_nodes: Vec<[u32; 6]>,
    pub fold_rest: Vec<[Real; 9]>,
    pub fold_joint: Vec<u32>,
    /// One bit per node slot of a part a moving joint drives this step: recomputed each pass from
    /// hashed state, so not hashed.
    pub driven: Vec<u64>,
    /// The smallest fold cosine measured at the last pass (1 with no entry): a debugging reading.
    pub fold_min_cos: Real,
    /// Whether the rest table has a cross-vessel entry, and whether that is known (cleared when
    /// the vessel ids or the table change): a cache, not hashed.
    pub rest_cross_known: bool,
    pub rest_cross_any: bool,
    /// The wrong-side guard (plan 016, 16.4): per self pair listed at the last search, in sorted
    /// `(kind, a, b)` order, the unit direction from side A to side B at that search, kept while
    /// the pair stays listed. A pair whose direction now points the other way has crossed the
    /// other's centre line and is pushed back along the kept direction. Hashed while non-empty.
    pub side: Vec<(u32, u32, u32, Vec3)>,
    /// What the last search read and listed, for the vessels that lie still (plan 038, phase 38.1).
    /// Derived: neither hashed nor saved.
    pub(crate) memo: SearchMemo,
}

/// The last search's inputs and pairs, kept once parking was ever on (plan 038, phase 38.1). Two
/// vessels that both lie exactly still, with every input the same as at the last search, have the
/// same pairs as then: they are taken from here and not searched for. Wreckage lies in piles, and
/// a pile's own contacts were most of what a resting field cost. The inputs are compared by value,
/// so nothing has to tell the memo what changed.
///
/// With self-collision forced ([`SELF_FORCED`]) a vessel's own pairs are kept the same way while all
/// of it is parked ([`World::self_still`]): a field of standing structures costs what moves in it.
#[derive(Default)]
pub(crate) struct SearchMemo {
    /// Per node slot: its vessel ([`NO_VESSEL`] when dead), place, radius, and whether it is a
    /// feature, is pinned ground, and has no speed.
    node: Vec<(u32, Vec3, Real, [bool; 3])>,
    /// Per beam slot: its two ends when it is alive and a feature, else `u32::MAX` twice.
    beam: Vec<(u32, u32)>,
    pairs: Vec<CraftPair>,
}

impl SearchMemo {
    /// Takes the search's inputs as they are now; per vessel, whether it has no speed and every
    /// input of it is what it was at the last call.
    fn still(&mut self, w: &World, ids: usize) -> Vec<bool> {
        let mut still = vec![true; ids];
        let mut moved = |v: u32| {
            if let Some(s) = still.get_mut(v as usize) {
                *s = false;
            }
        };
        self.node.resize(w.node_count() as usize, (NO_VESSEL, Vec3::ZERO, 0.0, [false; 3]));
        for (i, old) in self.node.iter_mut().enumerate() {
            let k = i as u32;
            let now = if w.node_alive(k) {
                let zero = node_velocity(w, k) == Vec3::ZERO;
                (w.node_vessel(k), w.pos[i], w.radius[i], [w.collide.node_flag(k), node_static(w, k), zero])
            } else {
                (NO_VESSEL, Vec3::ZERO, 0.0, [false; 3])
            };
            if *old != now {
                moved(old.0);
                moved(now.0);
                *old = now;
            } else if !now.3[2] {
                moved(now.0);
            }
        }
        self.beam.resize(w.beam_count() as usize, (u32::MAX, u32::MAX));
        for (k, old) in self.beam.iter_mut().enumerate() {
            let b = k as u32;
            let now = if w.beam_alive(b) && w.collide.beam_flag(b) { (w.beam_a[k], w.beam_b[k]) } else { (u32::MAX, u32::MAX) };
            if *old != now {
                for i in [old.0, old.1, now.0, now.1] {
                    if i < w.node_count() {
                        moved(w.node_vessel(i));
                    }
                }
                *old = now;
            }
        }
        still
    }
}

/// An untagged node (plan 016, 16.1).
pub const NO_PART: u32 = u32::MAX;
/// Self-collision off: features of one vessel never pair (the default).
pub const SELF_OFF: u32 = 0;
/// Self-collision with activation (phase 16.3, the assembler's default): an active part's
/// features are searched against the other parts of its vessel ([`crate::activate`]).
pub const SELF_ON: u32 = 1;
/// Self-collision with every tagged part active (16.1; tests only): same-vessel pairs of disjoint
/// part tags are searched, after filter 1.
pub const SELF_FORCED: u32 = 2;

/// One pair of surface features from different vessels that may touch this step, solved as a craft
/// contact in the island its two sides were joined into (8.5, 8.6); `gap` is the distance between the shapes' surfaces at the step's start and `margin` is
/// `|Δv| · Δt + CONTACT_SKIN`, with `gap < margin`. `pa` and `pb` are the nearest points of the
/// two features' centre lines at the step's start (a node's centre, or the point on a beam's axis),
/// the points `gap` was measured between (phase 8.12a: the page draws them).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CraftPair {
    pub kind: u32,
    pub a: u32,
    pub b: u32,
    pub gap: Real,
    pub margin: Real,
    pub pa: Vec3,
    pub pb: Vec3,
    /// The pair's rest-overlap margin `m0` (plan 016, 16.2; 0 without an entry): it is listed when
    /// `gap + rest < margin` and pushed only on overlap beyond `rest`.
    pub rest: Real,
    /// The wrong-side guard's direction from side A to side B for a self pair (plan 016, 16.4):
    /// the last search's, kept while the pair stays listed; zero for a pair of two vessels.
    pub side: Vec3,
}

/// What one search did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SearchStats {
    /// Surface features (spheres and capsules) with a vessel.
    pub features: u32,
    /// Vessel pairs whose boxes overlap (level 1).
    pub vessel_pairs: u32,
    /// Coarse capsule pairs within reach (level 2).
    pub coarse_pairs: u32,
    /// Features that went on to the grid (level 3).
    pub kept: u32,
    /// Distinct feature pairs measured exactly.
    pub candidates: u32,
    /// Pairs listed.
    pub pairs: u32,
    /// Of `pairs`, those inside one vessel (plan 016, 16.1).
    pub self_pairs: u32,
    /// Same-vessel candidates of disjoint parts dropped by filter 1 (a shared node or a direct
    /// live link between the two features' nodes).
    pub self_filtered: u32,
}

fn get(words: &[u64], i: u32) -> bool {
    words.get((i / 64) as usize).map_or(false, |w| w >> (i % 64) & 1 != 0)
}

fn put(words: &mut Vec<u64>, i: u32, on: bool) {
    let w = (i / 64) as usize;
    if w >= words.len() {
        if !on {
            return;
        }
        words.resize(w + 1, 0);
    }
    if on {
        words[w] |= 1 << (i % 64);
    } else {
        words[w] &= !(1 << (i % 64));
    }
}

impl Collide {
    pub fn node_flag(&self, i: u32) -> bool {
        get(&self.node, i)
    }

    pub fn beam_flag(&self, i: u32) -> bool {
        get(&self.beam, i)
    }

    /// A deleted slot is unflagged, so a reused slot starts clean.
    pub fn clear_node(&mut self, i: u32) {
        self.rest_purge(i, false);
        self.drop_node(i);
    }

    /// [`Collide::clear_node`] once the rest table has let go of the node.
    pub(crate) fn drop_node(&mut self, i: u32) {
        put(&mut self.node, i, false);
        if let Some(t) = self.part.get_mut(i as usize) {
            *t = NO_PART;
        }
        put(&mut self.rest_new, i, false);
        self.act_forget(i);
    }

    /// Node `i` stops touching craft for good; it keeps its part tag.
    pub fn unflag_node(&mut self, i: u32) {
        put(&mut self.node, i, false);
        self.rest_purge(i, false);
    }

    /// Node `i`'s part tag, [`NO_PART`] when untagged.
    pub fn part_of(&self, i: u32) -> u32 {
        self.part.get(i as usize).copied().unwrap_or(NO_PART)
    }

    /// Whether same-vessel pairs are searched.
    pub fn self_on(&self) -> bool {
        matches!(self.self_mode, Some(SELF_ON) | Some(SELF_FORCED))
    }

    pub fn clear_beam(&mut self, i: u32) {
        self.rest_purge(i, true);
        self.drop_beam(i);
    }

    /// [`Collide::clear_beam`] once the rest table has let go of the beam.
    pub(crate) fn drop_beam(&mut self, i: u32) {
        put(&mut self.beam, i, false);
    }

    /// The craft contact friction coefficient and recovery cap in force.
    pub fn contact_settings(&self) -> (Real, Real) {
        self.contact.unwrap_or((DEFAULT_CRAFT_FRICTION, DEFAULT_CRAFT_RECOVERY))
    }

    pub fn shape_count(&self) -> u32 {
        self.shape_a.len() as u32
    }

    /// Words of the bit arrays, trailing zero words dropped, for the hash (so a flag set then
    /// cleared hashes like one never set).
    pub fn words(v: &[u64]) -> &[u64] {
        let mut n = v.len();
        while n > 0 && v[n - 1] == 0 {
            n -= 1;
        }
        &v[..n]
    }
}

impl World {
    /// Sets the flags of slots `start..` from `masks` (24 bits each, bit `k` of number `n` is slot
    /// `start + 24 n + k`), overwriting both set and clear. `false`, and nothing changed, for a
    /// slot to set that is past the end or dead.
    pub fn set_collide(&mut self, beams: bool, start: u32, masks: &[u32]) -> bool {
        let count = if beams { self.beam_count() } else { self.node_count() };
        for (n, &m) in masks.iter().enumerate() {
            for k in 0..COLLIDE_BITS_PER_NUMBER {
                if m >> k & 1 == 0 {
                    continue;
                }
                let i = start + n as u32 * COLLIDE_BITS_PER_NUMBER + k;
                let live = i < count && if beams { self.beam_alive(i) } else { self.node_alive(i) };
                if !live {
                    return false;
                }
            }
        }
        for (n, &m) in masks.iter().enumerate() {
            for k in 0..COLLIDE_BITS_PER_NUMBER {
                let i = start + n as u32 * COLLIDE_BITS_PER_NUMBER + k;
                let on = m >> k & 1 != 0;
                if beams {
                    put(&mut self.collide.beam, i, on);
                } else {
                    put(&mut self.collide.node, i, on);
                }
            }
        }
        self.collide.ever = true;
        self.collide.ids_stale = true;
        true
    }

    /// Tags nodes `start..start + count` with part `tag` (plan 016, 16.1). Dead slots in the run
    /// are skipped. `false`, and nothing changed, for an empty run, one past the end, or the tag
    /// [`NO_PART`].
    pub fn set_part(&mut self, start: u32, count: u32, tag: u32) -> bool {
        let end = start as u64 + count as u64;
        if count == 0 || end > self.node_count() as u64 || tag == NO_PART {
            return false;
        }
        let part = &mut self.collide.part;
        if part.len() < end as usize {
            part.resize(end as usize, NO_PART);
        }
        for i in start..end as u32 {
            if self.node_flags[i as usize] & crate::world::NODE_ALIVE != 0 {
                self.collide.part[i as usize] = tag;
                self.collide.rest_mark(i);
            }
        }
        true
    }

    /// Adds a coarse capsule between two live, distinct nodes. `None` for anything else, or a radius
    /// that is not finite and above zero.
    pub fn add_coarse_shape(&mut self, a: u32, b: u32, radius: Real, part: u32) -> Option<u32> {
        if a == b || a >= self.node_count() || b >= self.node_count() || !self.node_alive(a) || !self.node_alive(b) {
            return None;
        }
        if !(radius.is_finite() && radius > 0.0) {
            return None;
        }
        let c = &mut self.collide;
        c.shape_a.push(a);
        c.shape_b.push(b);
        c.shape_radius.push(radius);
        c.shape_vessel.push(part);
        c.ever = true;
        c.ids_stale = true;
        Some(c.shape_a.len() as u32 - 1)
    }

    /// The pairs the last search found (the step's, or [`World::find_craft_pairs`]'s), sorted by
    /// `(kind, a, b)`. Empty in a world that never sent collide data.
    pub fn craft_pairs(&self) -> &[CraftPair] {
        &self.collide.pairs
    }

    /// The last search's counters.
    pub fn craft_search_stats(&self) -> SearchStats {
        self.collide.stats
    }

    /// Sets the grid cell size, metres (0 for the default). Not state: any size gives the same
    /// pairs.
    pub fn set_cell_size(&mut self, size: Real) {
        self.collide.cell_size = if size.is_finite() && size > 0.0 { size } else { 0.0 };
    }

    /// What the step does before building islands, on the world as it is now: the vessel id
    /// guarantee, then the search. Nothing, and zeros, in a world with no collide data.
    pub fn find_craft_pairs(&mut self) -> SearchStats {
        if !self.collide.ever {
            self.collide.pairs.clear();
            self.collide.stats = SearchStats::default();
            return self.collide.stats;
        }
        self.ensure_vessel_ids(self.step_count + 1);
        self.search_craft_pairs();
        self.collide.stats
    }

    /// The three-level search (module docs). Fills `collide.pairs` and `collide.stats`.
    pub(crate) fn search_craft_pairs(&mut self) {
        // The per-item parts run on the step's pool (B3 serial-share follow-up): node speeds,
        // features, cell keys, candidates and exact tests, each cut into ranges joined in range
        // order, so every list is the one a single thread makes (`task::par_chunks`). The pool is
        // taken out so the world stays readable while it runs.
        let mut pool = std::mem::take(&mut self.pool);
        let workers = pool.ready(self.threads, usize::MAX);
        self.search_with(&pool, workers);
        self.pool = pool;
    }

    fn search_with(&mut self, pool: &crate::task::Pool, workers: usize) {
        let torn = core::mem::take(&mut self.collide.torn);
        let chunks = 4 * workers;
        let mut stats = SearchStats::default();
        let dt = STEP_SECONDS;
        let reach0 = 0.5 * CONTACT_SKIN + BROAD_SLACK;
        let ids = self.vessel_ids() as usize;
        // Level 1: a box per vessel, sort and sweep on x. The box is built from the surface points
        // (flagged nodes and the ends of flagged beams) without making features, grown by the
        // vessel's largest radius and speed: it holds every feature box of the vessel, so it is a
        // safe cull. Features are then made only for vessels in a pair.
        // The surface points: both ends of every flagged beam, taken for the beam's vessel (the
        // first end's), and every flagged node for its own. Items `0..beams` are beams, the rest
        // nodes; each range gives a partial box per vessel, and the partials are joined in range
        // order. A point taken twice changes no minimum or maximum, so the boxes are the ones one
        // pass makes. (A tie of +0 and -0 can pick either sign, but growing by `g > 0` below gives
        // the same bits for both.)
        // Each point is taken once (phase 38.2): the beams only mark their ends for the first end's
        // vessel, and one pass over the nodes takes the marked ones, so a node many beams share is
        // read once. An end whose own vessel differs (never, with ids current) is taken directly.
        let (vlo, vhi, vspeed, vrad, vcount, total) = {
            let w: &World = self;
            let n = w.node_count() as usize;
            let mut mark = vec![false; n];
            let mut odd = VesselBoxes::new(ids);
            let mut beams_in = 0u32;
            for k in 0..w.beam_count() {
                if !w.beam_alive(k) || !w.collide.beam_flag(k) {
                    continue;
                }
                let (n0, n1) = (w.beam_a[k as usize], w.beam_b[k as usize]);
                if !w.node_alive(n0) || !w.node_alive(n1) {
                    continue;
                }
                let v = w.node_vessel(n0) as usize;
                if v < ids {
                    mark[n0 as usize] = true;
                    if w.node_vessel(n1) as usize == v {
                        mark[n1 as usize] = true;
                    } else {
                        odd.take(w, v, n1);
                    }
                    beams_in += 1;
                }
            }
            let mark = &mark;
            let parts = crate::task::par_chunks(pool, workers, n, chunks, &|lo, hi| {
                let mut b = VesselBoxes::new(ids);
                for i in lo as u32..hi as u32 {
                    if !w.node_alive(i) {
                        continue;
                    }
                    let flagged = w.collide.node_flag(i);
                    if flagged || mark[i as usize] {
                        let v = w.node_vessel(i) as usize;
                        if v < ids {
                            b.take(w, v, i);
                            if flagged {
                                b.total += 1;
                            }
                        }
                    }
                }
                vec![b]
            });
            let mut all = VesselBoxes::new(ids);
            all.join(&odd);
            for part in &parts {
                all.join(part);
            }
            all.total += beams_in;
            (all.lo, all.hi, all.speed, all.rad, all.count, all.total)
        };
        let (mut vlo, mut vhi, mut vcount) = (vlo, vhi, vcount);
        // A packed vessel (phase 25.4) is out of the search: nothing touches it, and it makes no
        // features. Empty, and nothing changes, when nothing is packed.
        let packed = self.packed_vessels();
        for (v, &p) in packed.iter().enumerate() {
            if p && v < ids {
                vcount[v] = 0;
            }
        }
        stats.features = total;
        for v in 0..ids {
            if vcount[v] > 0 {
                let g = vrad[v] + vspeed[v] * dt + reach0;
                let gv = Vec3::new(g, g, g);
                vlo[v] = vlo[v] - gv;
                vhi[v] = vhi[v] + gv;
            }
        }
        let mut order: Vec<u32> = (0..ids as u32).filter(|&v| vcount[v as usize] > 0).collect();
        order.sort_unstable_by(|&a, &b| vlo[a as usize].x.total_cmp(&vlo[b as usize].x).then(a.cmp(&b)));
        let mut vpairs: Vec<(u32, u32)> = Vec::new();
        for (n, &a) in order.iter().enumerate() {
            for &b in &order[n + 1..] {
                if vlo[b as usize].x > vhi[a as usize].x {
                    break;
                }
                if overlaps(vlo[a as usize], vhi[a as usize], vlo[b as usize], vhi[b as usize]) {
                    vpairs.push(if a < b { (a, b) } else { (b, a) });
                }
            }
        }
        vpairs.sort_unstable();
        stats.vessel_pairs = vpairs.len() as u32;
        // Vessel pairs that both lie still, unchanged, keep the last search's pairs (phase 38.1).
        let mut memo = core::mem::take(&mut self.collide.memo);
        let (still, at_rest) = if self.park.ever { self.still_vessels(&mut memo, ids, &torn, &packed) } else { (Vec::new(), Vec::new()) };
        let own_still = |v: u32| at_rest.get(v as usize) == Some(&true);
        let both_still = |a: u32, b: u32| a != b && still.get(a as usize) == Some(&true) && still.get(b as usize) == Some(&true);
        vpairs.retain(|&(a, b)| !both_still(a, b));
        let mut active = vec![false; ids];
        for &(a, b) in &vpairs {
            active[a as usize] = true;
            active[b as usize] = true;
        }
        // Self-collision (plan 016, 16.1): with it on, the features of every vessel that has an
        // active part (16.3; forced, every vessel) or a node new since the last search (16.2's
        // capture) are made, for the intra-vessel stage; `active` still decides the
        // different-vessel levels, which are unchanged. An intact craft makes none.
        let self_on = self.collide.self_on();
        let vself: Vec<bool> = if !self_on {
            vec![false; ids]
        } else if self.collide.self_mode == Some(SELF_FORCED) {
            (0..ids as u32).map(|v| !own_still(v)).collect()
        } else {
            let mut vs = vec![false; ids];
            let c = &self.collide;
            if c.any_act() || c.rest_new.iter().any(|&w| w != 0) {
                for i in 0..self.node_count() {
                    if self.node_alive(i) && (c.node_act(i) || c.rest_is_new(i)) {
                        let v = self.node_vessel(i) as usize;
                        if v < ids {
                            vs[v] = true;
                        }
                    }
                }
            }
            vs
        };
        let made: Vec<bool> = (0..ids).map(|v| (active[v] || vself[v]) && !packed.get(v).copied().unwrap_or(false)).collect();
        // Each node's speed relative to its vessel's reference node (the vessel's first live node),
        // for the intra-vessel boxes; empty with self-collision off.
        let rspeed: Vec<Real> = if self_on {
            let mut vref: Vec<Option<Vec3>> = vec![None; ids];
            for i in 0..self.node_count() {
                if self.node_alive(i) {
                    let v = self.node_vessel(i) as usize;
                    if v < ids && vself[v] && vref[v].is_none() {
                        vref[v] = Some(node_velocity(self, i));
                    }
                }
            }
            (0..self.node_count())
                .map(|i| {
                    let v = self.node_vessel(i) as usize;
                    match (self.node_alive(i) && v < ids, if v < ids { vref[v] } else { None }) {
                        (true, Some(r)) => (node_velocity(self, i) - r).length(),
                        _ => 0.0,
                    }
                })
                .collect()
        } else {
            Vec::new()
        };
        // Each node's speed once, for the features; dead nodes get 0 and are never read. Only when
        // a vessel makes features (phase 38.2: a resting field makes none).
        let nspeed: Vec<Real> = if made.iter().any(|&m| m) {
            let w: &World = self;
            crate::task::par_chunks(pool, workers, w.node_count() as usize, chunks, &|lo, hi| {
                (lo as u32..hi as u32).map(|i| if w.node_alive(i) { node_velocity(w, i).length() } else { 0.0 }).collect()
            })
        } else {
            Vec::new()
        };
        let cross_speed = if vpairs.is_empty() { None } else { grid_speeds(self, &active, &nspeed) };
        let grid_speed = cross_speed.as_deref().unwrap_or(&nspeed);
        // No vessel in a pair and none searched for itself: no features (phase 38.2).
        let feats = if !made.iter().any(|&m| m) {
            Vec::new()
        } else {
            let w: &World = self;
            let mut f = crate::task::par_chunks(pool, workers, w.node_count() as usize, chunks, &|lo, hi| {
                node_features(w, lo as u32, hi as u32, reach0, &made, grid_speed, &rspeed)
            });
            f.extend(crate::task::par_chunks(pool, workers, w.beam_count() as usize, chunks, &|lo, hi| {
                beam_features(w, lo as u32, hi as u32, reach0, &made, grid_speed, &rspeed)
            }));
            f
        };
        let mut vfeats: Vec<Vec<u32>> = vec![Vec::new(); ids];
        for (n, f) in feats.iter().enumerate() {
            vfeats[f.vessel as usize].push(n as u32);
        }
        // `vspeed` is already the largest feature speed per vessel: a feature's speed is the
        // largest of its nodes', and the first pass took every such node.

        // Level 2: coarse capsules. Which shapes count for which active vessel, which features
        // lie inside which shapes, and which shapes are hot.
        let c = &self.collide;
        let shapes = c.shape_a.len();
        let mut vshapes: Vec<Vec<u32>> = vec![Vec::new(); ids];
        for s in 0..shapes {
            let (a, b) = (c.shape_a[s], c.shape_b[s]);
            if a < self.node_count() && b < self.node_count() && self.node_alive(a) && self.node_alive(b) {
                let v = self.node_vessel(a);
                if v != NO_VESSEL && v == self.node_vessel(b) && (v as usize) < ids && active[v as usize] {
                    vshapes[v as usize].push(s as u32);
                }
            }
        }
        let axis = |s: u32| (self.pos[c.shape_a[s as usize] as usize], self.pos[c.shape_b[s as usize] as usize]);
        // Per feature, the shapes of its vessel it lies inside, in shape order.
        let mut inside: Vec<Vec<u32>> = vec![Vec::new(); feats.len()];
        for (n, f) in feats.iter().enumerate() {
            let v = f.vessel as usize;
            if !active[v] {
                continue;
            }
            for &s in &vshapes[v] {
                let (a, b) = axis(s);
                let r = c.shape_radius[s as usize];
                let holds = |p: Vec3| point_segment_distance(p, a, b) + f.radius <= r;
                if holds(f.p0) && (!f.capsule || holds(f.p1)) {
                    inside[n].push(s);
                }
            }
        }
        let mut hot = vec![false; shapes];
        for &(va, vb) in &vpairs {
            let reach = (vspeed[va as usize] + vspeed[vb as usize]) * dt + CONTACT_SKIN + 2.0 * BROAD_SLACK;
            let (sa, sb) = (&vshapes[va as usize], &vshapes[vb as usize]);
            if sa.is_empty() && sb.is_empty() {
                continue;
            }
            // Shape against shape, once per pair: out of reach or not.
            let mut near = vec![false; sa.len() * sb.len()];
            for (i, &x) in sa.iter().enumerate() {
                let (a0, a1) = axis(x);
                for (j, &y) in sb.iter().enumerate() {
                    let (b0, b1) = axis(y);
                    let d = segment_segment_distance(a0, a1, b0, b1);
                    if d - c.shape_radius[x as usize] - c.shape_radius[y as usize] < reach {
                        near[i * sb.len() + j] = true;
                        stats.coarse_pairs += 1;
                    }
                }
            }
            // Shape `x` of one side is hot when some feature of the other side is not shown out of
            // its reach: inside a shape of its own vessel that is out of reach, or by distance.
            let mark = |mine: &[u32], theirs: &[u32], other: u32, mine_first: bool, hot: &mut [bool]| {
                for (i, &x) in mine.iter().enumerate() {
                    if hot[x as usize] {
                        continue;
                    }
                    let (a0, a1) = axis(x);
                    let rx = c.shape_radius[x as usize];
                    for &g in &vfeats[other as usize] {
                        let gf = &feats[g as usize];
                        let shown = inside[g as usize].iter().any(|&y| {
                            let j = theirs.iter().position(|&t| t == y).unwrap_or(usize::MAX);
                            let k = if mine_first { i * theirs.len() + j } else { j * mine.len() + i };
                            j != usize::MAX && !near[k]
                        });
                        if shown {
                            continue;
                        }
                        let d = if gf.capsule {
                            segment_segment_distance(a0, a1, gf.p0, gf.p1)
                        } else {
                            point_segment_distance(gf.p0, a0, a1)
                        };
                        if d - rx - gf.radius < reach {
                            hot[x as usize] = true;
                            break;
                        }
                    }
                }
            };
            mark(sa, sb, vb, true, &mut hot);
            mark(sb, sa, va, false, &mut hot);
        }
        // A feature goes on to the cross-vessel grid when its vessel is in a pair and every shape it
        // lies inside is hot. With self-collision on, a feature whose nodes all carry a part tag, in
        // a vessel with an active part, also goes on to the self grid (the intra-vessel stage).
        // The self grid has its own boxes, grown by the speed relative to the vessel's reference
        // node (`rspeed`) and not by the world speed: the exact test measures a pair against its
        // relative velocity, so these boxes keep every pair the world-speed boxes kept, and a
        // craft flying fast makes small boxes, a handful of cells each.
        // The self stage's coarse per-part level (plan 025, 25.1). Per vessel and part, the box of
        // its tagged features and the box of those active or new (a feature spanning two parts
        // counts for both). A self pair needs four different parts and an active or new side, so a
        // feature can be in one only if, for some part `q` not its own, its box meets `q`'s active
        // box, or it is active or new and meets `q`'s box. Every other feature is dropped: the
        // candidates are the same, without trying a whole craft when one part of it is active.
        // Forced, every part is active, so it could only drop a part far from all others: not worth
        // trying each feature against each part, which grows with the square of a structure whose
        // every joint is a part of its own (plan 041). The grid finds the same candidates.
        let all_parts = self.collide.self_mode == Some(SELF_FORCED);
        let selfish = |f: &Feature| self_on && vself[f.vessel as usize] && f.part0 != NO_PART && f.part1 != NO_PART;
        let mut pbox: Vec<(u32, u32, Vec3, Vec3, Option<(Vec3, Vec3)>)> = Vec::new();
        if self_on && !all_parts {
            let mut entries: Vec<(u32, u32, u32)> = Vec::new();
            for (n, f) in feats.iter().enumerate() {
                if selfish(f) {
                    entries.push((f.vessel, f.part0, n as u32));
                    if f.part1 != f.part0 {
                        entries.push((f.vessel, f.part1, n as u32));
                    }
                }
            }
            entries.sort_unstable();
            for &(v, q, n) in &entries {
                let f = &feats[n as usize];
                let hot = f.act || f.new;
                match pbox.last_mut() {
                    Some(b) if b.0 == v && b.1 == q => {
                        b.2 = vmin(b.2, f.slo);
                        b.3 = vmax(b.3, f.shi);
                        if hot {
                            b.4 = Some(match b.4 {
                                Some((lo, hi)) => (vmin(lo, f.slo), vmax(hi, f.shi)),
                                None => (f.slo, f.shi),
                            });
                        }
                    }
                    _ => pbox.push((v, q, f.slo, f.shi, if hot { Some((f.slo, f.shi)) } else { None })),
                }
            }
        }
        let self_reach = |f: &Feature| {
            let start = pbox.partition_point(|b| b.0 < f.vessel);
            pbox[start..].iter().take_while(|b| b.0 == f.vessel).any(|b| {
                b.1 != f.part0
                    && b.1 != f.part1
                    && (b.4.is_some_and(|(lo, hi)| overlaps(f.slo, f.shi, lo, hi)) || ((f.act || f.new) && overlaps(f.slo, f.shi, b.2, b.3)))
            })
        };
        // A skin stands for its nodes and the beams between them against other vessels (plan 031).
        let skinned = self.skinned_nodes();
        let covered = |f: &Feature| {
            let on = |i: u32| skinned.get(i as usize) == Some(&true);
            if f.capsule { on(self.beam_a[f.index as usize]) && on(self.beam_b[f.index as usize]) } else { on(f.index) }
        };
        let mut kept: Vec<u32> = Vec::new();
        let mut skept: Vec<u32> = Vec::new();
        for (n, f) in feats.iter().enumerate() {
            let cross = active[f.vessel as usize] && !covered(f) && inside[n].iter().all(|&s| hot[s as usize]);
            if cross {
                kept.push(n as u32);
            }
            if selfish(f) && (all_parts || self_reach(f)) {
                skept.push(n as u32);
            }
        }
        stats.kept = (kept.len() + skept.len()) as u32;

        // Level 3: the sorted cell-key grid, with a sweep for small self searches.
        let set_size = c.cell_size;
        let grid = |list: &[u32], self_stage: bool| -> Vec<(u32, u32)> {
            let boxof = |f: &Feature| if self_stage { (f.slo, f.shi) } else { (f.lo, f.hi) };
            let size = if set_size > 0.0 { set_size } else { fitting_cell_size(list.iter().map(|&n| boxof(&feats[n as usize]))) };
            // A feature over too many cells comes back as `(BIG_KEY, n)`, in list order.
            let all_keys: Vec<(u64, u32)> = crate::task::par_chunks(pool, workers, list.len(), chunks, &|lo, hi| {
                let mut keys = Vec::new();
                for &n in &list[lo..hi] {
                    let (flo, fhi) = boxof(&feats[n as usize]);
                    let (x0, y0, z0) = (cell(flo.x, size), cell(flo.y, size), cell(flo.z, size));
                    let (x1, y1, z1) = (cell(fhi.x, size), cell(fhi.y, size), cell(fhi.z, size));
                    let count = (x1 - x0 + 1) as u64 * (y1 - y0 + 1) as u64 * (z1 - z0 + 1) as u64;
                    if count > MAX_CELLS_PER_FEATURE {
                        keys.push((BIG_KEY, n));
                        continue;
                    }
                    for ix in x0..=x1 {
                        for iy in y0..=y1 {
                            for iz in z0..=z1 {
                                keys.push((cell_key(ix, iy, iz), n));
                            }
                        }
                    }
                }
                keys
            });
            let big: Vec<u32> = all_keys.iter().filter(|k| k.0 == BIG_KEY).map(|k| k.1).collect();
            let mut keys: Vec<(u64, u32)> = all_keys.into_iter().filter(|k| k.0 != BIG_KEY).collect();
            keys.sort_unstable();
            let near_boxes = |i: u32, j: u32| {
                let (f, g) = (&feats[i as usize], &feats[j as usize]);
                let pair = if self_stage { self_candidate(f, g) } else { f.vessel != g.vessel };
                let (flo, fhi) = boxof(f);
                let (glo, ghi) = boxof(g);
                pair && overlaps(flo, fhi, glo, ghi)
            };
            // Where each run of one key starts (and the end), then the runs shared out.
            let mut runs: Vec<usize> = Vec::new();
            for (n, k) in keys.iter().enumerate() {
                if n == 0 || k.0 != keys[n - 1].0 {
                    runs.push(n);
                }
            }
            runs.push(keys.len());
            let mut cand: Vec<(u32, u32)> = crate::task::par_chunks(pool, workers, runs.len() - 1, chunks, &|lo, hi| {
                let mut cand = Vec::new();
                for r in lo..hi {
                    let (start, end) = (runs[r], runs[r + 1]);
                    for i in start..end {
                        for j in i + 1..end {
                            // Sorted by feature within a key, so keys[i].1 < keys[j].1.
                            if near_boxes(keys[i].1, keys[j].1) {
                                cand.push((keys[i].1, keys[j].1));
                            }
                        }
                    }
                }
                cand
            });
            for &b in &big {
                for &n in list {
                    if n != b && near_boxes(n, b) {
                        cand.push(if n < b { (n, b) } else { (b, n) });
                    }
                }
            }
            cand
        };
        let mut cand = grid(&kept, false);
        if skept.len() <= SELF_SWEEP_LIMIT {
            sweep_self(&feats, &mut skept, &mut cand);
        } else {
            cand.extend(grid(&skept, true));
        }
        cand.sort_unstable();
        cand.dedup();
        stats.candidates = cand.len() as u32;

        // The exact test in canonical form, after the rules. A same-vessel candidate first passes
        // filter 1 (plan 016, 16.1): dropped when a node of one feature is a node of the other or
        // joined to one directly by a live link (an intact beam, a live joint, a live wheel).
        // Built only when a candidate is of one vessel: an intact craft's search has none, and the
        // list costs a pass over every beam and joint and a sort (plan 025, 25.1).
        let links = if self_on && cand.iter().any(|&(i, j)| feats[i as usize].vessel == feats[j as usize].vessel) {
            let mut of = vec![false; ids];
            for &(i, j) in &cand {
                let v = feats[i as usize].vessel;
                if v == feats[j as usize].vessel {
                    of[v as usize] = true;
                }
            }
            self.live_links(&of)
        } else {
            Vec::new()
        };
        // A folded beam pair can need four link searches. For compact worlds
        // index the current links once (at most 128 KiB, ~4 KiB for 167 nodes).
        // Keep the sparse representation for large worlds and tiny searches.
        let nodes = self.node_count() as usize;
        let stride = nodes.div_ceil(64);
        let mut bits = Vec::new();
        if !links.is_empty() && nodes <= 1024 && cand.len() >= nodes {
            bits.resize(nodes * stride, 0u64);
            for &(a, b) in &links {
                bits[a as usize * stride + b as usize / 64] |= 1 << (b % 64);
            }
        }
        let linked = |x: u32, y: u32| {
            let (a, b) = (x.min(y), x.max(y));
            a == b || if bits.is_empty() {
                links.binary_search(&(a, b)).is_ok()
            } else {
                bits[a as usize * stride + b as usize / 64] >> (b % 64) & 1 != 0
            }
        };
        let ends = |f: &Feature| {
            if f.capsule {
                [self.beam_a[f.index as usize], self.beam_b[f.index as usize]]
            } else {
                [f.index, f.index]
            }
        };
        let filtered: Vec<bool> = crate::task::par_chunks(pool, workers, cand.len(), chunks, &|lo, hi| {
            cand[lo..hi]
                .iter()
                .map(|&(i, j)| {
                    let (f, g) = (&feats[i as usize], &feats[j as usize]);
                    f.vessel == g.vessel && {
                        let (ef, eg) = (ends(f), ends(g));
                        ef.iter().any(|&x| eg.iter().any(|&y| linked(x, y)))
                    }
                })
                .collect()
        });
        stats.self_filtered = filtered.iter().filter(|&&d| d).count() as u32;
        // The rest-overlap table (16.2) from every candidate, filter 1 or not.
        if self_on {
            let keys: Vec<(u32, u32, u32, bool)> = cand
                .iter()
                .map(|&(i, j)| {
                    let (f, g) = (&feats[i as usize], &feats[j as usize]);
                    let (kind, a, b) = canonical(f.capsule, f.index, g.capsule, g.index);
                    (kind, a, b, f.vessel == g.vessel)
                })
                .collect();
            self.rest_update(&keys, &torn, &at_rest);
        }
        let w: &World = self;
        let mut pairs: Vec<CraftPair> = crate::task::par_chunks(pool, workers, cand.len(), chunks, &|lo, hi| {
            let mut pairs = Vec::new();
            for (n, &(i, j)) in cand[lo..hi].iter().enumerate() {
                if filtered[lo + n] {
                    continue;
                }
                let (f, g) = (&feats[i as usize], &feats[j as usize]);
                if both_still(f.vessel, g.vessel) {
                    continue; // from the memo, below
                }
                // One vessel's pair is listed only with an active side; a pair of new nodes alone
                // was a candidate for the capture only (16.3).
                if f.vessel == g.vessel && !(f.act || g.act) {
                    continue;
                }
                let (kind, a, b) = canonical(f.capsule, f.index, g.capsule, g.index);
                if !pair_allowed(w, kind, a, b) {
                    continue;
                }
                let (gap, margin, pa, pb) = measure_pair_points(w, kind, a, b);
                // Rest overlap only increases the gap. The table has already
                // seen this pair, including any separation or new capture.
                if gap >= margin {
                    continue;
                }
                let rest = if self_on { w.collide.rest_margin(kind, a, b) } else { 0.0 };
                if gap + rest < margin {
                    pairs.push(CraftPair { kind, a, b, gap, margin, pa, pb, rest, side: Vec3::ZERO });
                }
            }
            pairs
        });
        let vessels = |p: &CraftPair| {
            let ns = crate::island::pair_nodes(w, p.kind, p.a, p.b);
            (w.node_vessel(ns[0]), w.node_vessel(ns[2]))
        };
        pairs.extend(memo.pairs.iter().filter(|p| {
            let (a, b) = vessels(p);
            both_still(a, b) || a == b && own_still(a)
        }));
        pairs.sort_unstable_by(|p, q| (p.kind, p.a, p.b).cmp(&(q.kind, q.a, q.b)));
        if self.park.ever {
            memo.pairs.clear();
            memo.pairs.extend_from_slice(&pairs);
        }
        stats.pairs = pairs.len() as u32;
        if self_on {
            stats.self_pairs = pairs.iter().filter(|p| self.pair_is_self(p)).count() as u32;
            self.side_update(&mut pairs);
        } else {
            self.collide.side.clear();
        }
        self.collide.pairs = pairs;
        self.collide.stats = stats;
        self.collide.memo = memo;
    }

    /// Per vessel, whether its pairs with another such vessel may come from the memo. None when
    /// this search captures rest overlaps ([`crate::rest`]), which reads every candidate; and no
    /// vessel with a cross-vessel entry there, whose overlap is judged at every search. Then, per
    /// vessel, whether its own pairs may ([`World::self_still`]).
    fn still_vessels(&self, memo: &mut SearchMemo, ids: usize, torn: &[(u32, u32)], packed: &[bool]) -> (Vec<bool>, Vec<bool>) {
        let mut still = memo.still(self, ids);
        let c = &self.collide;
        if c.self_on() {
            if c.self_mode == Some(SELF_FORCED) {
                return (Vec::new(), self.self_still(still));
            }
            if !torn.is_empty() || c.rest_new.iter().any(|&w| w != 0) {
                return (Vec::new(), Vec::new());
            }
            for i in 0..c.rest_kind.len() {
                let ns = crate::island::pair_nodes(self, c.rest_kind[i], c.rest_a[i], c.rest_b[i]);
                let (a, b) = (self.node_vessel(ns[0]), self.node_vessel(ns[2]));
                if a != b {
                    for v in [a, b] {
                        if let Some(s) = still.get_mut(v as usize) {
                            *s = false;
                        }
                    }
                }
            }
        }
        for (v, &p) in packed.iter().enumerate() {
            if p && v < ids {
                still[v] = false;
            }
        }
        (still, Vec::new())
    }

    /// Of the vessels in `still`, those whose own pairs and rest overlaps are the last search's:
    /// every node is parked or static, and none is waiting for its overlaps to be captured. What
    /// else decides a pair of one vessel (its links and its part tags) wakes it or marks it new.
    fn self_still(&self, mut still: Vec<bool>) -> Vec<bool> {
        for i in 0..self.node_count() {
            if self.node_alive(i) && (!(self.node_parked(i) || node_static(self, i)) || self.collide.rest_is_new(i)) {
                if let Some(s) = still.get_mut(self.node_vessel(i) as usize) {
                    *s = false;
                }
            }
        }
        still
    }

    /// Forgets what the last search kept, so the next one searches everything. The pairs are the
    /// same either way; for the test that says so.
    #[doc(hidden)]
    pub fn forget_search(&mut self) {
        self.collide.memo = SearchMemo::default();
    }
}

/// Pick one moving frame for the entire cross-vessel grid. The exact test measures
/// |va - vb|, bounded by |va - ref| + |vb - ref| for ANY shared ref. Interpolated
/// beam velocities are bounded by the faster endpoint in that same frame. Never
/// choose a different frame per vessel, or the smaller speed per node.
///
/// Only switch for substantial common motion. The vessel sweep and coarse shapes
/// still use world speeds. Self contacts still use their own per-vessel frames.
fn grid_speeds(w: &World, active: &[bool], world: &[Real]) -> Option<Vec<Real>> {
    let included = |i| w.node_alive(i) && active.get(w.node_vessel(i) as usize) == Some(&true);
    let mut sum = Vec3::ZERO;
    let mut speed = 0.0;
    let mut count = 0u32;
    for i in 0..w.node_count() {
        if included(i) {
            sum = sum + node_velocity(w, i);
            speed += world[i as usize];
            count += 1;
        }
    }
    if count == 0 || speed * STEP_SECONDS < count as Real * DEFAULT_CELL_SIZE * 0.25 || !sum.is_finite() {
        return None;
    }
    let reference = sum / count as Real;
    let mut relative = vec![0.0; world.len()];
    let mut total = 0.0;
    for i in 0..w.node_count() {
        // Cover even an endpoint attributed to another vessel (e.g. a fixed support).
        if w.node_alive(i) {
            let s = (node_velocity(w, i) - reference).length();
            relative[i as usize] = s;
            if included(i) {
                total += s;
            }
        }
    }
    (total * 2.0 < speed).then_some(relative)
}

/// Per vessel, the box, the fastest speed and the largest radius of the surface points taken so
/// far, and how many were taken (read only as "any"); `total` counts features.
struct VesselBoxes {
    lo: Vec<Vec3>,
    hi: Vec<Vec3>,
    speed: Vec<Real>,
    rad: Vec<Real>,
    count: Vec<u32>,
    total: u32,
}

impl VesselBoxes {
    fn new(ids: usize) -> Self {
        VesselBoxes {
            lo: vec![Vec3::ZERO; ids],
            hi: vec![Vec3::ZERO; ids],
            speed: vec![0.0; ids],
            rad: vec![0.0; ids],
            count: vec![0; ids],
            total: 0,
        }
    }

    fn put(&mut self, v: usize, lo: Vec3, hi: Vec3, s: Real, r: Real, n: u32) {
        if self.count[v] == 0 {
            self.lo[v] = lo;
            self.hi[v] = hi;
            self.speed[v] = s;
            self.rad[v] = r;
        } else {
            self.lo[v] = vmin(self.lo[v], lo);
            self.hi[v] = vmax(self.hi[v], hi);
            if s > self.speed[v] {
                self.speed[v] = s;
            }
            if r > self.rad[v] {
                self.rad[v] = r;
            }
        }
        self.count[v] += n;
    }

    /// Takes node `i` for vessel `v`, with its speed worked out here: only surface points are
    /// taken, so a node no box reads costs nothing (phase 38.2).
    fn take(&mut self, w: &World, v: usize, i: u32) {
        let p = w.pos[i as usize];
        self.put(v, p, p, node_velocity(w, i).length(), w.radius[i as usize], 1);
    }

    fn join(&mut self, o: &VesselBoxes) {
        for v in 0..o.count.len() {
            if o.count[v] > 0 {
                self.put(v, o.lo[v], o.hi[v], o.speed[v], o.rad[v], o.count[v]);
            }
        }
        self.total += o.total;
    }
}

/// `(kind, a, b)` of a pair of features, each a capsule (a beam) or not (a node).
pub fn canonical(f_capsule: bool, f: u32, g_capsule: bool, g: u32) -> (u32, u32, u32) {
    match (f_capsule, g_capsule) {
        (false, false) => (PAIR_SPHERE_SPHERE, f.min(g), f.max(g)),
        (false, true) => (PAIR_SPHERE_CAPSULE, f, g),
        (true, false) => (PAIR_SPHERE_CAPSULE, g, f),
        (true, true) => (PAIR_CAPSULE_CAPSULE, f.min(g), f.max(g)),
    }
}

/// One surface feature of the search: a node's sphere (`capsule` false, `index` a node, `p0` its
/// centre) or a beam's capsule (`index` a beam, `p0`, `p1` its ends), its radius, vessel, grown
/// box and its fastest point's speed.
#[derive(Clone, Copy)]
struct Feature {
    capsule: bool,
    index: u32,
    vessel: u32,
    p0: Vec3,
    p1: Vec3,
    radius: Real,
    lo: Vec3,
    hi: Vec3,
    /// The box for the intra-vessel stage (grown by the speed relative to the vessel's reference node; equal to `lo`/`hi` with self-collision off).
    slo: Vec3,
    shi: Vec3,
    /// Part tags of its nodes (a node's twice), [`NO_PART`] when untagged (plan 016, 16.1).
    part0: u32,
    part1: u32,
    /// With self-collision on (16.3): a node in an active part, a node new since the last search,
    /// and (activation only) every node asleep. All false with it off.
    act: bool,
    new: bool,
    sleep: bool,
}

/// Both features come from the self list, which already excludes untagged ends.
fn self_candidate(f: &Feature, g: &Feature) -> bool {
    f.vessel == g.vessel
        && f.part0 != g.part0
        && f.part0 != g.part1
        && f.part1 != g.part0
        && f.part1 != g.part1
        && (f.act || g.act || f.new || g.new)
        && !(f.sleep && g.sleep)
}

/// The grid cell when none is set: the mean box side, and never under [`DEFAULT_CELL_SIZE`]. Boxes
/// larger than their cell fill many of them, and past [`MAX_CELLS_PER_FEATURE`] are tried against
/// everything (plan 041, 41.2; plan 034, 34.7). Any size gives the same pairs.
fn fitting_cell_size(boxes: impl Iterator<Item = (Vec3, Vec3)>) -> Real {
    let (mut sum, mut count) = (0.0, 0u32);
    for (lo, hi) in boxes {
        let d = hi - lo;
        sum += (d.x + d.y + d.z) / 3.0;
        count += 1;
    }
    let mean = if count > 0 { sum / count as Real } else { 0.0 };
    if mean.is_finite() && mean > DEFAULT_CELL_SIZE { mean } else { DEFAULT_CELL_SIZE }
}

/// Fast folding can put the same two beams in dozens of grid cells. For a
/// bounded list, sweep once within each vessel instead. Above this limit
/// keep the parallel grid to avoid a quadratic scan of long, thin craft.
const SELF_SWEEP_LIMIT: usize = 1024;

fn sweep_self(feats: &[Feature], list: &mut [u32], cand: &mut Vec<(u32, u32)>) {
    list.sort_unstable_by(|&a, &b| {
        let (f, g) = (&feats[a as usize], &feats[b as usize]);
        f.vessel.cmp(&g.vessel).then_with(|| f.slo.x.total_cmp(&g.slo.x)).then(a.cmp(&b))
    });
    for (n, &a) in list.iter().enumerate() {
        let f = &feats[a as usize];
        for &b in &list[n + 1..] {
            let g = &feats[b as usize];
            if g.vessel != f.vessel || g.slo.x > f.shi.x {
                break;
            }
            if self_candidate(f, g) && overlaps(f.slo, f.shi, g.slo, g.shi) {
                cand.push((a.min(b), a.max(b)));
            }
        }
    }
}

/// A feature's `act`, `new` and `sleep` flags from its nodes (see [`Feature`]).
fn feature_flags(w: &World, n0: u32, n1: u32) -> (bool, bool, bool) {
    let c = &w.collide;
    if !c.self_on() {
        return (false, false, false);
    }
    let act = c.node_act(n0) || c.node_act(n1);
    let new = c.rest_is_new(n0) || c.rest_is_new(n1);
    let sleep = c.activation_on() && w.node_asleep(n0) && w.node_asleep(n1);
    (act, new, sleep)
}

/// The surface features: live flagged nodes with a vessel in node order ([`node_features`] over
/// every node), then live flagged beams with both ends alive and a vessel in beam order
/// ([`beam_features`] over every beam). Boxes grown by `radius + speed Δt + reach0`. Each item
/// gives the same feature whatever range it is taken in.
fn node_features(w: &World, lo: u32, hi: u32, reach0: Real, active: &[bool], nspeed: &[Real], rspeed: &[Real]) -> Vec<Feature> {
    let dt = STEP_SECONDS;
    let ids = w.vessel_ids();
    let mut feats = Vec::new();
    for i in lo..hi {
        if !w.node_alive(i) || !w.collide.node_flag(i) {
            continue;
        }
        let v = w.node_vessel(i);
        if v >= ids || !active[v as usize] {
            continue;
        }
        let speed = nspeed[i as usize];
        let r = w.radius[i as usize];
        let g = r + speed * dt + reach0;
        let gv = Vec3::new(g, g, g);
        let gs = if rspeed.is_empty() { g } else { r + rspeed[i as usize] * dt + reach0 };
        let gsv = Vec3::new(gs, gs, gs);
        let p = w.pos[i as usize];
        let t = w.collide.part_of(i);
        let (act, new, sleep) = feature_flags(w, i, i);
        feats.push(Feature {
            capsule: false,
            index: i,
            vessel: v,
            p0: p,
            p1: p,
            radius: r,
            lo: p - gv,
            hi: p + gv,
            slo: p - gsv,
            shi: p + gsv,
            part0: t,
            part1: t,
            act,
            new,
            sleep,
        });
    }
    feats
}

/// The beam half of the features, beams `lo..hi` (see [`node_features`]).
fn beam_features(w: &World, lo: u32, hi: u32, reach0: Real, active: &[bool], nspeed: &[Real], rspeed: &[Real]) -> Vec<Feature> {
    let dt = STEP_SECONDS;
    let ids = w.vessel_ids();
    let mut feats = Vec::new();
    for k in lo..hi {
        if !w.beam_alive(k) || !w.collide.beam_flag(k) {
            continue;
        }
        let (n0, n1) = (w.beam_a[k as usize], w.beam_b[k as usize]);
        if !w.node_alive(n0) || !w.node_alive(n1) {
            continue;
        }
        let v = w.node_vessel(n0);
        if v >= ids || !active[v as usize] {
            continue;
        }
        let (s0, s1) = (nspeed[n0 as usize], nspeed[n1 as usize]);
        let speed = if s0 > s1 { s0 } else { s1 };
        let r = capsule_radius(w, k);
        let g = r + speed * dt + reach0;
        let gv = Vec3::new(g, g, g);
        let gs = if rspeed.is_empty() {
            g
        } else {
            let (q0, q1) = (rspeed[n0 as usize], rspeed[n1 as usize]);
            r + (if q0 > q1 { q0 } else { q1 }) * dt + reach0
        };
        let gsv = Vec3::new(gs, gs, gs);
        let (p0, p1) = (w.pos[n0 as usize], w.pos[n1 as usize]);
        let (part0, part1) = (w.collide.part_of(n0), w.collide.part_of(n1));
        let (act, new, sleep) = feature_flags(w, n0, n1);
        feats.push(Feature {
            capsule: true,
            index: k,
            vessel: v,
            p0,
            p1,
            radius: r,
            lo: vmin(p0, p1) - gv,
            hi: vmax(p0, p1) + gv,
            slo: vmin(p0, p1) - gsv,
            shi: vmax(p0, p1) + gsv,
            part0,
            part1,
            act,
            new,
            sleep,
        });
    }
    feats
}

/// The velocity of a node at the step's start: a rider's from its body.
pub fn node_velocity(w: &World, i: u32) -> Vec3 {
    let u = i as usize;
    let b = w.node_body[u];
    if b == crate::body::NO_BODY {
        w.vel[u]
    } else {
        let b = b as usize;
        w.body_vel[b] + w.body_omega[b].cross(w.pos[u] - w.body_centre[b])
    }
}

/// A node the search treats as ground: pinned and riding nothing.
fn node_static(w: &World, i: u32) -> bool {
    w.node_flags[i as usize] & NODE_PINNED != 0 && w.node_body[i as usize] == crate::body::NO_BODY
}

/// A beam's capsule radius: the smaller end radius (the gap rule's, 8.3).
pub fn capsule_radius(w: &World, k: u32) -> Real {
    let (ra, rb) = (w.radius[w.beam_a[k as usize] as usize], w.radius[w.beam_b[k as usize] as usize]);
    if ra < rb { ra } else { rb }
}

fn clamp01(t: Real) -> Real {
    if t < 0.0 {
        0.0
    } else if t > 1.0 {
        1.0
    } else {
        t
    }
}

fn lerp(a: Vec3, b: Vec3, t: Real) -> Vec3 {
    a + (b - a) * t
}

/// The parameter of the point of segment `a + t (b − a)` nearest `p`, in `[0, 1]`.
pub fn closest_on_segment(p: Vec3, a: Vec3, b: Vec3) -> Real {
    let d = b - a;
    let dd = d.dot(d);
    if dd <= 0.0 {
        return 0.0;
    }
    clamp01((p - a).dot(d) / dd)
}

/// Parameters `(s, t)` of the nearest points of segments `p1 + s (q1 − p1)` and `p2 + t (q2 − p2)`
/// (Ericson, Real-Time Collision Detection, 5.1.9), each in `[0, 1]`. Only `+ − × ÷` and
/// comparisons: the same bits everywhere.
pub fn closest_segments(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3) -> (Real, Real) {
    let d1 = q1 - p1;
    let d2 = q2 - p2;
    let r = p1 - p2;
    let a = d1.dot(d1);
    let e = d2.dot(d2);
    let f = d2.dot(r);
    if a <= 0.0 && e <= 0.0 {
        return (0.0, 0.0);
    }
    if a <= 0.0 {
        return (0.0, clamp01(f / e));
    }
    let c = d1.dot(r);
    if e <= 0.0 {
        return (clamp01(-c / a), 0.0);
    }
    let b = d1.dot(d2);
    let denom = a * e - b * b;
    let mut s = if denom > 0.0 { clamp01((b * f - c * e) / denom) } else { 0.0 };
    let mut t = (b * s + f) / e;
    if t < 0.0 {
        t = 0.0;
        s = clamp01(-c / a);
    } else if t > 1.0 {
        t = 1.0;
        s = clamp01((b - c) / a);
    }
    (s, t)
}

fn point_segment_distance(p: Vec3, a: Vec3, b: Vec3) -> Real {
    (p - lerp(a, b, closest_on_segment(p, a, b))).length()
}

fn segment_segment_distance(a0: Vec3, a1: Vec3, b0: Vec3, b1: Vec3) -> Real {
    let (s, t) = closest_segments(a0, a1, b0, b1);
    (lerp(a0, a1, s) - lerp(b0, b1, t)).length()
}

/// The exact test of one pair in canonical form (`kind`, `a`, `b` as [`CraftPair`] has them):
/// `(gap, margin)` at the step's start. The pair may touch this step when `gap < margin`. Geometry
/// only: the vessel, shared-node and ground rules are [`pair_allowed`]'s and the caller's. The
/// relative velocity is taken at the nearest points, each end's velocity interpolated.
pub fn measure_pair(w: &World, kind: u32, a: u32, b: u32) -> (Real, Real) {
    let (gap, margin, _, _) = measure_pair_points(w, kind, a, b);
    (gap, margin)
}

/// [`measure_pair`] and the two nearest points it measured between, on `a`'s and on `b`'s centre
/// line: `(gap, margin, pa, pb)`.
pub fn measure_pair_points(w: &World, kind: u32, a: u32, b: u32) -> (Real, Real, Vec3, Vec3) {
    let (pa, pb, ra, rb, dv) = match kind {
        PAIR_SPHERE_SPHERE => {
            let (pa, pb) = (w.pos[a as usize], w.pos[b as usize]);
            (pa, pb, w.radius[a as usize], w.radius[b as usize], node_velocity(w, a) - node_velocity(w, b))
        }
        PAIR_SPHERE_CAPSULE => {
            let p = w.pos[a as usize];
            let (n0, n1) = (w.beam_a[b as usize], w.beam_b[b as usize]);
            let (c0, c1) = (w.pos[n0 as usize], w.pos[n1 as usize]);
            let t = closest_on_segment(p, c0, c1);
            let vq = lerp(node_velocity(w, n0), node_velocity(w, n1), t);
            (p, lerp(c0, c1, t), w.radius[a as usize], capsule_radius(w, b), node_velocity(w, a) - vq)
        }
        _ => {
            let (a0, a1) = (w.beam_a[a as usize], w.beam_b[a as usize]);
            let (b0, b1) = (w.beam_a[b as usize], w.beam_b[b as usize]);
            let (pa0, pa1, pb0, pb1) = (w.pos[a0 as usize], w.pos[a1 as usize], w.pos[b0 as usize], w.pos[b1 as usize]);
            let (s, t) = closest_segments(pa0, pa1, pb0, pb1);
            let va = lerp(node_velocity(w, a0), node_velocity(w, a1), s);
            let vb = lerp(node_velocity(w, b0), node_velocity(w, b1), t);
            (lerp(pa0, pa1, s), lerp(pb0, pb1, t), capsule_radius(w, a), capsule_radius(w, b), va - vb)
        }
    };
    ((pa - pb).length() - ra - rb, dv.length() * STEP_SECONDS + CONTACT_SKIN, pa, pb)
}

/// The rules beyond geometry, for a pair already from two vessels: a sphere against a capsule
/// that ends at its node is dropped, so is a capsule against one sharing a node (neither happens
/// across vessels today; kept for self-collision later), and so is a pair with only ground
/// (pinned, riding nothing) on both sides.
pub fn pair_allowed(w: &World, kind: u32, a: u32, b: u32) -> bool {
    let ends = |k: u32| (w.beam_a[k as usize], w.beam_b[k as usize]);
    match kind {
        PAIR_SPHERE_SPHERE => !(node_static(w, a) && node_static(w, b)),
        PAIR_SPHERE_CAPSULE => {
            let (b0, b1) = ends(b);
            a != b0 && a != b1 && !(node_static(w, a) && node_static(w, b0) && node_static(w, b1))
        }
        _ => {
            let (a0, a1) = ends(a);
            let (b0, b1) = ends(b);
            a0 != b0
                && a0 != b1
                && a1 != b0
                && a1 != b1
                && !(node_static(w, a0) && node_static(w, a1) && node_static(w, b0) && node_static(w, b1))
        }
    }
}

fn vmin(a: Vec3, b: Vec3) -> Vec3 {
    Vec3::new(if a.x < b.x { a.x } else { b.x }, if a.y < b.y { a.y } else { b.y }, if a.z < b.z { a.z } else { b.z })
}

fn vmax(a: Vec3, b: Vec3) -> Vec3 {
    Vec3::new(if a.x > b.x { a.x } else { b.x }, if a.y > b.y { a.y } else { b.y }, if a.z > b.z { a.z } else { b.z })
}

fn overlaps(alo: Vec3, ahi: Vec3, blo: Vec3, bhi: Vec3) -> bool {
    alo.x <= bhi.x && blo.x <= ahi.x && alo.y <= bhi.y && blo.y <= ahi.y && alo.z <= bhi.z && blo.z <= ahi.z
}

/// Cell coordinate of `x`, clamped (see [`CELL_LIMIT`]). A NaN coordinate goes to cell 0; a
/// feature with one cannot pass the exact test anyway.
fn cell(x: Real, size: Real) -> i64 {
    let c = (x / size).floor();
    if c >= -(CELL_LIMIT as Real) && c <= CELL_LIMIT as Real {
        c as i64
    } else if c < 0.0 {
        -CELL_LIMIT
    } else if c > 0.0 {
        CELL_LIMIT
    } else {
        0
    }
}

fn cell_key(ix: i64, iy: i64, iz: i64) -> u64 {
    let k = |c: i64| (c + CELL_LIMIT) as u64;
    k(ix) << 42 | k(iy) << 21 | k(iz)
}

impl World {
    /// Every direct live link between two nodes, `(lower, higher)`, sorted and without repeats
    /// (plan 016, filter 1): intact beams with live ends, every pair of nodes of a live joint, the
    /// two hubs of a live wheel. Only those of the vessels in `of`, by vessel id: a link never
    /// spans two, and one active part must not cost a pass over the whole world's (plan 038).
    pub(crate) fn live_links(&self, of: &[bool]) -> Vec<(u32, u32)> {
        let on = |i: u32| of.get(self.node_vessel(i) as usize) == Some(&true);
        let mut links: Vec<(u32, u32)> = Vec::new();
        let mut add = |a: u32, b: u32| {
            if a != b {
                links.push((a.min(b), a.max(b)));
            }
        };
        for k in 0..self.beam_count() {
            let (a, b) = (self.beam_a[k as usize], self.beam_b[k as usize]);
            if self.beam_alive(k) && self.node_alive(a) && self.node_alive(b) && on(a) {
                add(a, b);
            }
        }
        for j in 0..self.joint_count() as usize {
            if self.joint_nodes_live(j) && !self.joint_dead[j] && on(self.joint_nodes[j][0]) {
                let ns = self.joint_nodes[j];
                for x in 0..6 {
                    for y in x + 1..6 {
                        add(ns[x], ns[y]);
                    }
                }
            }
        }
        // Socket rule (plan 016, phase 16.3): a hinge's own stop is its angle limit, never a contact
        // against its socket. The joint's A side (nodes 0..3) and B side (nodes 3..6), each widened by
        // one hop along intact beams of the same part, are linked pairwise. The joint-pose capture
        // samples only a few poses, so between them the socket overlaps more than any captured margin.
        // Seeds are `(node, joint, side)`, sorted by node, so one pass over the beams finds the hops.
        let mut seeds: Vec<(u32, u32, u8)> = Vec::new();
        for j in 0..self.joint_count() as usize {
            if self.joint_nodes_live(j) && !self.joint_dead[j] && on(self.joint_nodes[j][0]) {
                let ns = self.joint_nodes[j];
                for (x, &n) in ns.iter().enumerate() {
                    seeds.push((n, j as u32, (x >= 3) as u8));
                }
            }
        }
        if !seeds.is_empty() {
            seeds.sort_unstable();
            let mut sides: Vec<(u32, u32, u8)> = seeds.clone();
            for k in 0..self.beam_count() {
                let (a, b) = (self.beam_a[k as usize], self.beam_b[k as usize]);
                if !(self.beam_alive(k) && self.node_alive(a) && self.node_alive(b) && on(a)) || self.collide.part_of(a) != self.collide.part_of(b) {
                    continue;
                }
                for (from, to) in [(a, b), (b, a)] {
                    let first = seeds.partition_point(|s| s.0 < from);
                    for s in seeds[first..].iter().take_while(|s| s.0 == from) {
                        sides.push((to, s.1, s.2));
                    }
                }
            }
            sides.sort_unstable_by_key(|s| (s.1, s.2, s.0));
            sides.dedup();
            let mut i = 0;
            while i < sides.len() {
                let j = sides[i].1;
                let mut end = i;
                while end < sides.len() && sides[end].1 == j {
                    end += 1;
                }
                let (a_side, b_side): (Vec<&(u32, u32, u8)>, Vec<&(u32, u32, u8)>) = sides[i..end].iter().partition(|s| s.2 == 0);
                for x in &a_side {
                    for y in &b_side {
                        add(x.0, y.0);
                    }
                }
                i = end;
            }
        }
        for u in 0..self.wheel_nodes.len() {
            if self.wheel_live(u) {
                let [a, b] = self.wheel_nodes[u];
                add(a, b);
            }
        }
        // The socket (16.3): a live joint's two sides, each its three nodes and their one-hop
        // neighbours in their own part by intact beams, are linked across. A joint's stop is its
        // limit, never a contact at its socket (plan 016); a driven arm swinging between the
        // sampled rest poses otherwise pushes its root out of its mount.
        if self.joint_count() > 0 {
            let mut adj: Vec<(u32, u32)> = Vec::new();
            for k in 0..self.beam_count() {
                let (a, b) = (self.beam_a[k as usize], self.beam_b[k as usize]);
                if a != b
                    && on(a)
                    && self.beam_alive(k)
                    && self.node_alive(a)
                    && self.node_alive(b)
                    && self.collide.part_of(a) == self.collide.part_of(b)
                {
                    adj.push((a, b));
                    adj.push((b, a));
                }
            }
            adj.sort_unstable();
            let side = |three: &[u32]| -> Vec<u32> {
                let mut s: Vec<u32> = three.to_vec();
                for &i in three {
                    let at = adj.partition_point(|e| e.0 < i);
                    s.extend(adj[at..].iter().take_while(|e| e.0 == i).map(|e| e.1));
                }
                s.sort_unstable();
                s.dedup();
                s
            };
            for j in 0..self.joint_count() as usize {
                if !self.joint_nodes_live(j) || self.joint_dead[j] {
                    continue;
                }
                let ns = self.joint_nodes[j];
                let (sa, sb) = (side(&ns[0..3]), side(&ns[3..6]));
                for &x in &sa {
                    for &y in &sb {
                        add(x, y);
                    }
                }
            }
        }
        links.sort_unstable();
        links.dedup();
        links
    }

    /// The wrong-side guard's record (plan 016, 16.4), after the search: for each listed self pair
    /// the direction from side A to side B now. A pair with a record whose direction now opposes it
    /// (or is undefined, the two centre lines touching) has crossed: its `side` is the record's,
    /// which the solver pushes along, and the record is kept. Any other self pair records its
    /// direction. A pair not listed this search is forgotten.
    fn side_update(&mut self, pairs: &mut [CraftPair]) {
        let old = std::mem::take(&mut self.collide.side);
        let mut side: Vec<(u32, u32, u32, Vec3)> = Vec::new();
        for k in 0..pairs.len() {
            let p = pairs[k];
            if !self.pair_is_self(&p) {
                continue;
            }
            let d = p.pb - p.pa;
            let len = d.length();
            let now = if len > 0.0 { d / len } else { Vec3::ZERO };
            let kept = old
                .binary_search_by(|e| (e.0, e.1, e.2).cmp(&(p.kind, p.a, p.b)))
                .ok()
                .map(|i| old[i].3);
            let n = match kept {
                Some(r) if now.dot(r) <= 0.0 => {
                    r
                }
                _ => now,
            };
            pairs[k].side = n;
            side.push((p.kind, p.a, p.b, n));
        }
        self.collide.side = side;
    }

    /// Whether a listed pair's two sides are in one vessel (a self pair, plan 016).
    pub(crate) fn pair_is_self(&self, pair: &CraftPair) -> bool {
        let ns = crate::island::pair_nodes(self, pair.kind, pair.a, pair.b);
        self.node_vessel(ns[0]) == self.node_vessel(ns[2])
    }

    /// After the search, before the islands (phase 8.6): the vessel pairs touching this step, the
    /// craft contact wake ([`World::sleep_wake_crafts`]), then one [`EVENT_CONTACT_BEGAN`] per
    /// vessel pair that touches now and did not at the last search, in ascending `(lower,
    /// higher)` order. Vessel ids are current (the search made them so).
    pub(crate) fn craft_touch_pass(&mut self, step: u64) {
        let vessels = |w: &World, pair: &CraftPair| {
            let ns = crate::island::pair_nodes(w, pair.kind, pair.a, pair.b);
            let (va, vb) = (w.node_vessel(ns[0]), w.node_vessel(ns[2]));
            (va.min(vb), va.max(vb))
        };
        let mut now: Vec<(u32, u32)> = self.collide.pairs.iter().map(|p| vessels(self, p)).collect();
        // A self pair (one vessel on both sides, plan 016) is never fresh: it cannot start a
        // ghost (a ghost moves two vessels apart) and no contact event names it. It still wakes a
        // sleeping side against an awake one, as a new touch does, every search it is listed.
        let fresh: Vec<bool> = now.iter().map(|v| v.0 != v.1 && self.collide.touching.binary_search(v).is_err()).collect();
        let wake: Vec<bool> = now.iter().zip(&fresh).map(|(v, &f)| f || v.0 == v.1).collect();
        let keyed = now.clone();
        now.retain(|v| v.0 != v.1);
        now.sort_unstable();
        now.dedup();
        // The ghost pass may drop pairs from the list; the wake reads the list by index, so its
        // flags are dropped with them (the 16.1 follow-up, confirmed and fixed in 16.2).
        let kept = self.ghost_pass(&keyed, &fresh);
        let wake: Vec<bool> = match kept {
            Some(kept) => wake.iter().zip(&kept).filter(|(_, &k)| k).map(|(&f, _)| f).collect(),
            None => wake,
        };
        self.park_touched(step);
        self.sleep_wake_crafts(&wake, step);
        self.whole_crafts(step);
        // Pairs that stopped touching (plan 024, phase 24.1), ascending, before the new ones.
        for &(lo, hi) in &self.collide.touching {
            if now.binary_search(&(lo, hi)).is_err() {
                self.events.push(Event { kind: EVENT_CONTACT_ENDED, index: lo, step, value: hi as Real });
            }
        }
        for &(lo, hi) in &now {
            if self.collide.touching.binary_search(&(lo, hi)).is_err() {
                self.events.push(Event { kind: EVENT_CONTACT_BEGAN, index: lo, step, value: hi as Real });
            }
        }
        self.collide.touching = now;
    }

    /// The ghost pass (phase 8.7), inside [`World::craft_touch_pass`]: `keyed[p]` is listed pair
    /// `p`'s vessel pair and `fresh[p]` whether that vessel pair was not touching at the last
    /// search. A vessel pair new this search with a pair deeper than one step's recovery
    /// (`recovery · Δt`) becomes a ghost: overlap like that is never reached by motion, which the
    /// search's margin lists before it touches, but by a spawn (or a split inside an overlap). A
    /// ghost ends at the first search where none of its pairs overlaps, or when its two nodes are
    /// in one vessel or either is gone. Ghosted pairs leave the list (no contact, no island
    /// join); then each ghost moves its two vessels apart level, across gravity (see
    /// [`ghost_direction`]), by `recovery · Δt` in all, split
    /// inversely to mass, a vessel with a pinned node not moving. Only positions move (nodes,
    /// body centres and their predicted centres), so no speed is added and the step's friction
    /// sees no slip. Returns, when it dropped any pair, which of the listed pairs it kept.
    fn ghost_pass(&mut self, keyed: &[(u32, u32)], fresh: &[bool]) -> Option<Vec<bool>> {
        if self.collide.ghosts.is_empty() && !fresh.iter().any(|&f| f) {
            return None;
        }
        let (_, recovery) = self.collide.contact_settings();
        let deep = recovery * STEP_SECONDS;
        let lowest = |w: &World, v: u32| (0..w.node_count()).find(|&i| w.node_alive(i) && w.node_vessel(i) == v);
        // Ghosts kept: still two vessels, and some pair of theirs overlaps.
        let mut ghosts: Vec<((u32, u32), (u32, u32))> = Vec::new();
        for &(ra, rb) in &self.collide.ghosts {
            if !self.node_alive(ra) || !self.node_alive(rb) {
                continue;
            }
            let (va, vb) = (self.node_vessel(ra), self.node_vessel(rb));
            if va == vb || va == NO_VESSEL || vb == NO_VESSEL {
                continue;
            }
            let key = (va.min(vb), va.max(vb));
            if self.collide.pairs.iter().zip(keyed).any(|(p, &k)| k == key && p.gap < 0.0) {
                ghosts.push((key, (ra, rb)));
            }
        }
        // New ghosts.
        for (p, pair) in self.collide.pairs.iter().enumerate() {
            let key = keyed[p];
            if fresh[p] && pair.gap + pair.rest < -deep && !ghosts.iter().any(|g| g.0 == key) {
                if let (Some(ra), Some(rb)) = (lowest(self, key.0), lowest(self, key.1)) {
                    ghosts.push((key, (ra, rb)));
                }
            }
        }
        ghosts.sort_unstable_by_key(|g| g.1);
        self.collide.ghosts = ghosts.iter().map(|g| g.1).collect();
        if ghosts.is_empty() {
            return None;
        }
        let kept: Vec<bool> = keyed.iter().map(|k| !ghosts.iter().any(|g| g.0 == *k)).collect();
        let pairs = core::mem::take(&mut self.collide.pairs);
        self.collide.pairs = pairs.into_iter().zip(&kept).filter(|(_, &k)| k).map(|(p, _)| p).collect();
        for &(_, (ra, rb)) in &ghosts {
            let (va, vb) = (self.node_vessel(ra), self.node_vessel(rb));
            let (ca, ma, pa) = self.vessel_centre(va);
            let (cb, mb, pb) = self.vessel_centre(vb);
            let dir = ghost_direction_on(&self.planet, ca, cb);
            let (sa, sb) = match (pa, pb) {
                (true, true) => continue,
                (true, false) => (0.0, deep),
                (false, true) => (deep, 0.0),
                (false, false) => (deep * mb / (ma + mb), deep * ma / (ma + mb)),
            };
            self.shift_vessel(va, dir * -sa);
            self.shift_vessel(vb, dir * sb);
        }
        Some(kept)
    }

    /// A vessel's centre of mass and mass over its live massive nodes, and whether any live node
    /// of it is pinned.
    fn vessel_centre(&self, v: u32) -> (Vec3, Real, bool) {
        let (mut c, mut m, mut pinned) = (Vec3::ZERO, 0.0 as Real, false);
        for i in 0..self.node_count() {
            let u = i as usize;
            if !self.node_alive(i) || self.node_vessel(i) != v {
                continue;
            }
            if self.node_flags[u] & NODE_PINNED != 0 {
                pinned = true;
            }
            if self.inv_mass[u] != 0.0 {
                let mi = 1.0 / self.inv_mass[u];
                m += mi;
                c = c + self.pos[u] * mi;
            }
        }
        (if m > 0.0 { c * (1.0 / m) } else { c }, m, pinned)
    }

    /// Moves every live node of vessel `v`, and each body they ride (once), by `by`: position
    /// only, velocities untouched.
    fn shift_vessel(&mut self, v: u32, by: Vec3) {
        self.park.air_index = None;
        let mut bodies: Vec<u32> = Vec::new();
        for i in 0..self.node_count() {
            let u = i as usize;
            if !self.node_alive(i) || self.node_vessel(i) != v {
                continue;
            }
            self.pos[u] = self.pos[u] + by;
            let s = self.node_body[u];
            if s != crate::body::NO_BODY {
                bodies.push(s);
            }
        }
        bodies.sort_unstable();
        bodies.dedup();
        for s in bodies {
            let u = s as usize;
            self.body_centre[u] = self.body_centre[u] + by;
            self.body_prev_centre[u] = self.body_prev_centre[u] + by;
        }
    }
}

/// The ghost's direction (phase 8.7), from centre `ca` towards `cb`: the line between them less
/// its part along gravity there, unit length; when that is under a millimetre (one centre above
/// the other), the x axis less its part along gravity (z if x is along gravity). Never along
/// gravity: a vessel lifted by position alone keeps falling at the speed gravity gives it each
/// step and stalls, and one pressed down meets the ground's own recovery, so a vertical ghost
/// would not separate. Without gravity, the plain line (x when the centres coincide).
pub fn ghost_direction(ca: Vec3, cb: Vec3) -> Vec3 {
    ghost_direction_on(&None, ca, cb)
}

/// [`ghost_direction`] under `planet`'s gravity (plan 020, phase 20.1): level means across the
/// local down at the midpoint.
pub fn ghost_direction_on(planet: &Option<crate::planet::Planet>, ca: Vec3, cb: Vec3) -> Vec3 {
    let g = crate::planet::gravity_at(planet, (ca + cb) * 0.5);
    let gl = g.length();
    let flat = |v: Vec3| if gl > 0.0 { let u = g * (1.0 / gl); v - u * u.dot(v) } else { v };
    let d = flat(cb - ca);
    let len = d.length();
    if len > 1.0e-3 {
        return d / len;
    }
    for axis in [Vec3::new(1.0, 0.0, 0.0), Vec3::new(0.0, 0.0, 1.0)] {
        let e = flat(axis);
        let l = e.length();
        if l > 0.5 {
            return e / l;
        }
    }
    Vec3::new(1.0, 0.0, 0.0)
}
