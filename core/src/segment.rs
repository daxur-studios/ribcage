//! Segments, seams and the assembly tree (plan 005, phase 5.1).
//!
//! A segment is a group of nodes that belong together (a tank bay, a leg, an engine). Segments
//! form a tree: each has at most one parent segment, joined to it by one seam that carries the
//! section properties milestone 5 needs (axial area and bending section). The arrays are plain
//! flat vectors on [`World`], one per field (layout rule 3):
//!
//! - per node: `node_segment`, the segment it belongs to, or [`NO_SEGMENT`];
//! - per segment: `seg_flags`, `seg_parent`, `seg_seam` (the seam to the parent) and `seg_mass`;
//! - per seam: `seam_a` (the parent segment), `seam_b` (the child), `seam_area`, `seam_bending`.
//!
//! Segments and seams are only ever added, so an index is stable. A parent must already exist
//! when its child is added, which makes a cycle impossible by construction; a record that names
//! a parent that does not exist yet (its own number included, which is the cycle of length one)
//! is rejected. A beam's seam is not stored: it follows from its two end nodes' segments
//! ([`World::beam_seam`]).
//!
//! **Segments change no physics in this phase.** Nothing in the solver reads these arrays. They
//! enter the state hash only once a segment exists ([`crate::sim::state_hash`]), after
//! everything else, so a world that never runs a segment command hashes as it did before, and
//! [`crate::sim::physics_hash`] is the hash without them.
//!
//! Only add, subtract, multiply and divide appear in the maths here, in a fixed order (index
//! order over the nodes), so the same world gives the same bits natively and in WebAssembly.

use crate::real::{Real, Vec3};
use crate::world::World;

/// A node that belongs to no segment, and a segment with no parent or no seam.
pub const NO_SEGMENT: u32 = u32::MAX;

/// Segment flag: never simulated as a live lattice once rigid bodies exist (engine, pod).
pub const SEG_NEVER_LIVE: u32 = 1;
/// Segment flag: the sleep module never puts it to sleep (plan 006, phase 6.1; a wing in flight).
/// It may still be rigid by other means; this only keeps [`crate::sleep`] from choosing it.
pub const SEG_NEVER_SLEEP: u32 = 2;
/// Segment flag: a blast takes each of its nodes by the node's own radius, with no
/// [`crate::terrain::MIN_FOOTPRINT_RADIUS`] floor (plan 028, phase 28.9). For a small body built
/// of many small nodes, such as the cat, whose floored footprints would add up to many times its
/// real size. Changes nothing but the blast.
pub const SEG_BLAST_OWN_RADIUS: u32 = 4;
/// Segment flag: a static solid ([`crate::solid`]): it has shapes, never a body or a node. Set by the
/// core, never by a record.
pub const SEG_STATIC: u32 = 8;
/// Every flag bit a record may set. A record with any other bit is rejected.
pub const SEG_FLAGS_KNOWN: u32 = SEG_NEVER_LIVE | SEG_NEVER_SLEEP | SEG_BLAST_OWN_RADIUS;

/// Mass, centre and inertia of a segment, from the nodes' current positions.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SegmentProps {
    /// The stored mass of the segment ([`World::seg_mass`]).
    pub mass: Real,
    /// Mass-weighted mean of the node positions.
    pub centre: Vec3,
    /// Inertia tensor about the centre in world axes, as `[xx, yy, zz, xy, xz, yz]` with the
    /// products negated (`xy = -Σ m x y`), so the full tensor is `[[xx, xy, xz], [xy, yy, yz],
    /// [xz, yz, zz]]`.
    pub inertia: [Real; 6],
}

impl World {
    pub fn segment_count(&self) -> u32 {
        self.seg_parent.len() as u32
    }

    pub fn seam_count(&self) -> u32 {
        self.seam_a.len() as u32
    }

    /// Adds a segment with `parent` (a segment that already exists, or [`NO_SEGMENT`] for a root)
    /// and, for a child, a seam to it with the given section properties. Returns its index, or
    /// `None` and changes nothing when `parent` does not exist yet, `flags` has an unknown bit,
    /// or `area` or `bending` is not a finite number of zero or more. A root's two numbers are
    /// checked too and then not stored.
    pub fn add_segment(&mut self, parent: u32, flags: u32, area: Real, bending: Real) -> Option<u32> {
        let index = self.segment_count();
        let parent_ok = parent == NO_SEGMENT || parent < index;
        if !parent_ok || flags & !SEG_FLAGS_KNOWN != 0 {
            return None;
        }
        if !(area.is_finite() && area >= 0.0 && bending.is_finite() && bending >= 0.0) {
            return None;
        }
        let seam = if parent == NO_SEGMENT {
            NO_SEGMENT
        } else {
            self.seam_a.push(parent);
            self.seam_b.push(index);
            self.seam_area.push(area);
            self.seam_bending.push(bending);
            self.seam_count() - 1
        };
        self.seg_flags.push(flags);
        self.seg_parent.push(parent);
        self.seg_seam.push(seam);
        self.seg_mass.push(0.0);
        self.seg_body.push(crate::body::NO_BODY);
        Some(index)
    }

    /// Puts a node in a segment and adds its mass to the segment's stored mass. Refused (and
    /// nothing changes) when the node is not live, has no mass to add (pinned), already has a
    /// segment, or the segment does not exist.
    pub fn assign_node_segment(&mut self, node: u32, segment: u32) -> bool {
        let (n, s) = (node as usize, segment as usize);
        if node >= self.node_count() || !self.node_alive(node) || segment >= self.segment_count() {
            return false;
        }
        if self.node_segment[n] != NO_SEGMENT || self.inv_mass[n] == 0.0 || self.solid_static(segment) {
            return false;
        }
        self.node_segment[n] = segment;
        self.seg_mass[s] += 1.0 / self.inv_mass[n];
        // A node put into a rigid segment joins its body, as a loose node joins at make time.
        if self.seg_body[s] != crate::body::NO_BODY {
            self.make_rigid(&[segment]);
        }
        true
    }

    /// The segment's stored mass again, summed over its live movable nodes in index order. Used
    /// when a node leaves a segment or changes mass, so the stored number never drifts.
    pub(crate) fn recompute_segment_mass(&mut self, segment: u32) {
        let mut total = 0.0;
        for i in 0..self.pos.len() {
            if self.node_segment[i] == segment && self.node_flags[i] & crate::world::NODE_ALIVE != 0 && self.inv_mass[i] != 0.0 {
                total += 1.0 / self.inv_mass[i];
            }
        }
        for s in self.shapes.iter().filter(|s| s.segment == segment) {
            total += s.mass;
        }
        self.seg_mass[segment as usize] = total;
    }

    /// [`World::recompute_segment_mass`] for each of `segments` in one pass, the same sums.
    pub(crate) fn recompute_segment_masses(&mut self, segments: &[u32]) {
        if segments.is_empty() {
            return;
        }
        let mut on = vec![false; self.seg_mass.len()];
        for &s in segments {
            on[s as usize] = true;
            self.seg_mass[s as usize] = 0.0;
        }
        for i in 0..self.pos.len() {
            let s = self.node_segment[i];
            if s != NO_SEGMENT && on[s as usize] && self.node_flags[i] & crate::world::NODE_ALIVE != 0 && self.inv_mass[i] != 0.0 {
                self.seg_mass[s as usize] += 1.0 / self.inv_mass[i];
            }
        }
        for s in &self.shapes {
            if on[s.segment as usize] {
                self.seg_mass[s.segment as usize] += s.mass;
            }
        }
    }

    /// Called when a node's slot is freed: it leaves its segment.
    pub(crate) fn release_node_segment(&mut self, node: u32) {
        let s = self.node_segment[node as usize];
        if s != NO_SEGMENT {
            self.node_segment[node as usize] = NO_SEGMENT;
            self.recompute_segment_mass(s);
        }
    }

    /// Called after a node's inverse mass changed: its segment's stored mass follows.
    pub(crate) fn segment_mass_changed(&mut self, node: u32) {
        let s = self.node_segment[node as usize];
        if s != NO_SEGMENT {
            self.recompute_segment_mass(s);
        }
    }

    /// The seam between two segments, if one is the other's parent; `None` for the same segment,
    /// for segments with no seam between them, and for [`NO_SEGMENT`].
    pub fn seam_between(&self, a: u32, b: u32) -> Option<u32> {
        let n = self.segment_count();
        if a >= n || b >= n || a == b {
            return None;
        }
        if self.seg_parent[b as usize] == a {
            Some(self.seg_seam[b as usize])
        } else if self.seg_parent[a as usize] == b {
            Some(self.seg_seam[a as usize])
        } else {
            None
        }
    }

    /// The seam a beam crosses, from its end nodes' segments (nothing is stored per beam). `None`
    /// when either end has no segment, both ends are in one segment, or the two segments are not
    /// neighbours in the tree.
    pub fn beam_seam(&self, beam: u32) -> Option<u32> {
        let u = beam as usize;
        if u >= self.beam_a.len() {
            return None;
        }
        self.seam_between(self.node_segment[self.beam_a[u] as usize], self.node_segment[self.beam_b[u] as usize])
    }

    /// Centre and inertia of a segment from the nodes' current positions, summed over its live
    /// movable nodes in index order. `None` for a segment that does not exist or has no mass.
    /// Read-only: nothing is stored (plan 005: mass is stored, the rest is computed at the switch).
    pub fn segment_centre_and_inertia(&self, segment: u32) -> Option<SegmentProps> {
        if segment >= self.segment_count() {
            return None;
        }
        let mut mass = 0.0;
        let mut moment = Vec3::ZERO;
        for i in 0..self.pos.len() {
            if self.node_segment[i] == segment && self.node_flags[i] & crate::world::NODE_ALIVE != 0 && self.inv_mass[i] != 0.0 {
                let m = 1.0 / self.inv_mass[i];
                mass += m;
                moment = moment + self.pos[i] * m;
            }
        }
        let shapes: Vec<usize> = (0..self.shapes.len()).filter(|&k| self.shapes[k].segment == segment).collect();
        for &k in &shapes {
            mass += self.shapes[k].mass;
            moment = moment + self.shape_pose(k).0 * self.shapes[k].mass;
        }
        if !(mass > 0.0) {
            return None;
        }
        let centre = moment / mass;
        let mut inertia = [0.0; 6];
        for i in 0..self.pos.len() {
            if self.node_segment[i] == segment && self.node_flags[i] & crate::world::NODE_ALIVE != 0 && self.inv_mass[i] != 0.0 {
                let m = 1.0 / self.inv_mass[i];
                let r = self.pos[i] - centre;
                inertia[0] += m * (r.y * r.y + r.z * r.z);
                inertia[1] += m * (r.x * r.x + r.z * r.z);
                inertia[2] += m * (r.x * r.x + r.y * r.y);
                inertia[3] -= m * (r.x * r.y);
                inertia[4] -= m * (r.x * r.z);
                inertia[5] -= m * (r.y * r.z);
            }
        }
        for &k in &shapes {
            let (p, q) = self.shape_pose(k);
            let i = self.shapes[k].inertia_in(q).add(crate::maths::Sym3::point(self.shapes[k].mass, p - centre));
            for (t, x) in inertia.iter_mut().zip([i.xx, i.yy, i.zz, i.xy, i.xz, i.yz]) {
                *t += x;
            }
        }
        Some(SegmentProps { mass: self.seg_mass[segment as usize], centre, inertia })
    }
}
