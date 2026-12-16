//! One transient contact pass for loose convex pieces in a shared city.
//! No island or world references survive a call. Gather before the local
//! solves so that both sides see the same pose, including across plots.
use super::{separating_plane, span, Axes, Bounds, Scene, Solid};
use crate::maths::Sym3;
use crate::real::{Real, Vec3};
use crate::world::World;
use crate::STEP_SECONDS as DT;

fn global(v: Vec3, turn: bool) -> Vec3 {
    if turn {
        Vec3::new(v.z, v.y, -v.x)
    } else {
        v
    }
}

fn local(v: Vec3, turn: bool) -> Vec3 {
    if turn {
        Vec3::new(-v.z, v.y, v.x)
    } else {
        v
    }
}

struct Motion {
    slot: usize,
    turn: bool,
    centre: Vec3,
    inverse: Real,
    inertia: Sym3,
    velocity: Vec3,
    spin: Vec3,
    dv: Vec3,
    dw: Vec3,
}

impl Motion {
    fn at(&self, r: Vec3) -> Vec3 {
        self.velocity + self.dv + (self.spin + self.dw).cross(r)
    }
    fn torque(&self, t: Vec3) -> Vec3 {
        global(self.inertia.mul_vec(local(t, self.turn)), self.turn)
    }
}

const BASIS: [Vec3; 3] = [
    Vec3::new(1.0, 0.0, 0.0),
    Vec3::new(0.0, 1.0, 0.0),
    Vec3::new(0.0, 0.0, 1.0),
];

// Chosen once in the rest frame. No camera, timing or pair-order input.
pub(super) enum Proxy {
    Hull,
    Box,
    ClippedBox,
    Chip { centre: Vec3, radius: Real },
}

impl Proxy {
    pub(super) fn of(points: &[Vec3], axes: &Axes) -> Self {
        let bounds = Bounds::of(points);
        let d = bounds.1 - bounds.0;
        let longest = d.x.max(d.y).max(d.z);
        let shortest = d.x.min(d.y).min(d.z);
        if longest <= 0.5 && shortest >= 0.8 * longest {
            // Inscribe the ball so neighbouring chips don't push each
            // other apart the moment a fracture releases them.
            let centre = points.iter().fold(Vec3::ZERO, |c, &p| c + p) / points.len() as Real;
            let mut radius = Real::INFINITY;
            for &n in &axes.faces {
                let (lo, hi) = span(points, n);
                radius = radius.min(hi - n.dot(centre)).min(n.dot(centre) - lo);
            }
            if radius >= 0.38 * longest && radius > 0.0 {
                return Self::Chip { centre, radius };
            }
        }
        if let [x, y, z] = axes.faces.as_slice() {
            if points.len() == 8
                && x.dot(*y).abs() < 1e-10
                && y.dot(*z).abs() < 1e-10
                && z.dot(*x).abs() < 1e-10
            {
                return Self::Box;
            }
        }
        // A cut block retains its sloped faces and real support points.
        // Only test edge crossings along the parent box directions. This
        // can catch two bevels early. Long or slender pieces keep all axes.
        if longest <= 6.5
            && shortest >= 0.25 * longest
            && axes.edges.len() > 3
            && BASIS
                .iter()
                .filter(|&&n| axes.faces.iter().any(|&f| n.dot(f).abs() > 1.0 - 1e-10))
                .count()
                >= 2
        {
            return Self::ClippedBox;
        }
        Self::Hull
    }
}

struct OrientedBox {
    centre: Vec3,
    half: [Vec3; 3],
}

struct Piece {
    body: usize,
    asleep: bool,
    solid: Solid,
    block: Option<OrientedBox>,
    ball: Option<(Vec3, Real)>,
    reach: Real,
}

impl Piece {
    #[inline]
    fn project(&self, n: Vec3) -> (Real, Real) {
        if let Some(b) = &self.block {
            let c = b.centre.dot(n);
            let r = b.half[0].dot(n).abs() + b.half[1].dot(n).abs() + b.half[2].dot(n).abs();
            (c - r, c + r)
        } else {
            span(&self.solid.points, n)
        }
    }
}

struct Contact {
    a: usize,
    b: usize,
    n: Vec3,
    ra: Vec3,
    rb: Vec3,
    wa: Vec3,
    wb: Vec3,
    mass: Real,
    target: Real,
    impulse: Real,
}

#[derive(Default)]
pub struct Debris {
    motions: Vec<Motion>,
    sleeping: Vec<bool>,
    pieces: Vec<Piece>,
    plots: Vec<std::ops::Range<usize>>,
}

impl Debris {
    pub fn gather(&mut self, scene: &Scene, world: &World, origin: Vec3, turn: bool) {
        let start = self.motions.len();
        let mut slots = vec![usize::MAX; world.body_mass.len()];
        for (first, shape) in scene.moving.iter().enumerate() {
            let Some(shape) = shape else { continue };
            let b = world.node_body[first] as usize;
            let rot = world.body_rot[b];
            if slots[b] == usize::MAX {
                slots[b] = self.motions.len();
                self.sleeping.push(scene.asleep(b));
                self.motions.push(Motion {
                    slot: b,
                    turn,
                    centre: origin + global(world.body_centre[b], turn),
                    inverse: 1.0 / world.body_mass[b],
                    inertia: world.body_inv_inertia[b].rotated(&rot.to_mat3()),
                    velocity: global(world.body_vel[b], turn),
                    spin: global(world.body_omega[b], turn),
                    dv: Vec3::ZERO,
                    dw: Vec3::ZERO,
                });
            }
            let body = slots[b];
            let m = &mut self.motions[body];
            let mut points = Vec::with_capacity(shape.count);
            let mut speed: Real = 0.0;
            for i in first..first + shape.count {
                let p = origin + global(world.pos[i], turn);
                points.push(p);
                // Uniform release forces are still queued on the riders.
                m.velocity = m.velocity + global(world.force[i], turn) * (DT * m.inverse);
                speed = speed.max(world.vel[i].length());
            }
            let reach =
                0.01 + DT * (speed + (m.velocity - global(world.body_vel[b], turn)).length());
            let rotate =
                |axes: &[Vec3]| axes.iter().map(|&v| global(rot.rotate(v), turn)).collect();
            let edges = if matches!(shape.loose, Proxy::ClippedBox) {
                &BASIS[..]
            } else {
                &shape.axes.edges
            };
            let axes = Axes {
                faces: rotate(&shape.axes.faces),
                edges: rotate(edges),
            };
            let bounds = Bounds::of(&points);
            let block = if matches!(shape.loose, Proxy::Box) {
                let centre = (bounds.0 + bounds.1) * 0.5;
                let corner = points[0] - centre;
                let half = std::array::from_fn(|i| {
                    let axis = axes.faces[i];
                    axis * corner.dot(axis)
                });
                Some(OrientedBox { centre, half })
            } else {
                None
            };
            let ball = if let Proxy::Chip { centre, radius } = shape.loose {
                Some((m.centre + global(rot.rotate(centre), turn), radius))
            } else {
                None
            };
            self.pieces.push(Piece {
                body,
                asleep: self.sleeping[body],
                block,
                ball,
                solid: Solid {
                    points,
                    axes,
                    bounds,
                },
                reach,
            });
        }
        self.plots.push(start..self.motions.len());
    }

    pub fn solve(&mut self) {
        // Sweep on X, with stable ties in plot and first-node order.
        // Sort small keys instead of moving the complete hulls. The gather
        // index breaks ties exactly as the original stable sort did.
        let mut sweep: Vec<_> = self.pieces.iter().enumerate()
            .map(|(i, p)| (p.solid.bounds.0.x - p.reach, i))
            .collect();
        sweep.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        let mut contacts = Vec::new();
        let mut patch: Vec<(Vec3, Real)> = Vec::new();
        for (i, &(_, ia)) in sweep.iter().enumerate() {
            let a = &self.pieces[ia];
            let right = a.solid.bounds.1.x + a.reach;
            for &(left, ib) in &sweep[i + 1..] {
                if left > right {
                    break;
                }
                let b = &self.pieces[ib];
                let margin = a.reach + b.reach;
                if (a.asleep && b.asleep)
                    || a.body == b.body
                    || !a.solid.bounds.near(&b.solid.bounds, margin)
                {
                    continue;
                }
                let ma = &self.motions[a.body];
                let mb = &self.motions[b.body];
                patch.clear();
                let n;
                if let (Some((ca, ra)), Some((cb, rb))) = (a.ball, b.ball) {
                    let delta = cb - ca;
                    let len = delta.length();
                    let gap = len - ra - rb;
                    if gap > margin {
                        continue;
                    }
                    n = if len > 1e-10 { delta / len } else { BASIS[0] };
                    patch.push((ca + n * (ra + 0.5 * gap), gap));
                } else {
                    let Some(plane) = separating_plane(&a.solid.axes, &b.solid.axes, margin, |n| {
                        (a.project(n), b.project(n))
                    }) else {
                        continue;
                    };
                    n = plane.normal;
                    // Both sides of an overlapping face can supply corners.
                    // Use their shared plane so angular momentum balances too.
                    let mut nearest = (Real::INFINITY, Vec3::ZERO);
                    for (s, t, d) in [
                        (&a.solid, &b.solid, plane.offset),
                        (&b.solid, &a.solid, plane.offset + plane.gap),
                    ] {
                        for &p in &s.points {
                            // A tilted face may hit first at one edge and
                            // pivot through the opposite edge in this tick.
                            // Allow each corner its own approach distance.
                            let inset = (p.dot(n) - d).abs();
                            if inset > margin {
                                continue;
                            }
                            let gap = plane.gap + inset;
                            let q = p + n * (plane.offset + 0.5 * plane.gap - p.dot(n));
                            let dist = t.bounds.gap(&Bounds(q, q));
                            if inset < 1e-6 && dist < nearest.0 {
                                nearest = (dist, q);
                            }
                            if dist <= 0.015 + plane.gap.abs() * 0.5 {
                                if let Some((_, old)) = patch
                                    .iter_mut()
                                    .find(|(v, _)| (*v - q).length_squared() < 1e-5)
                                {
                                    *old = old.min(gap);
                                } else {
                                    patch.push((q, gap));
                                }
                            }
                        }
                    }
                    if patch.is_empty() {
                        patch.push((nearest.1, plane.gap));
                    }
                }
                for &(p, gap) in &patch {
                    let ra = p - ma.centre;
                    let rb = p - mb.centre;
                    // Decide before computing effective masses so every
                    // contact in this tick agrees about which bodies move.
                    if (a.asleep || b.asleep) && (ma.at(ra) - mb.at(rb)).dot(n) > 1.0 {
                        self.sleeping[a.body] = false;
                        self.sleeping[b.body] = false;
                    }
                    // Permit approach up to the contact plane. Recover old
                    // overlap slowly so a compressed pile cannot explode.
                    let target = if gap >= 0.0 {
                        -gap / DT
                    } else {
                        (-0.25 * gap / DT).min(2.0)
                    };
                    contacts.push(Contact {
                        a: a.body,
                        b: b.body,
                        n,
                        ra,
                        rb,
                        wa: Vec3::ZERO,
                        wb: Vec3::ZERO,
                        mass: 0.0,
                        target,
                        impulse: 0.0,
                    });
                }
            }
        }
        // A light load sees a solid obstacle. Two resting bodies never
        // reach the narrow phase. Strong hits use the ordinary two-body solve.
        for (m, &asleep) in self.motions.iter_mut().zip(&self.sleeping) {
            if asleep {
                m.inverse = 0.0;
            }
        }
        for c in &mut contacts {
            let a = &self.motions[c.a];
            let b = &self.motions[c.b];
            if a.inverse > 0.0 {
                c.wa = a.torque(c.ra.cross(c.n));
            }
            if b.inverse > 0.0 {
                c.wb = b.torque(c.rb.cross(c.n));
            }
            c.mass = 1.0 / (a.inverse + b.inverse + c.n.dot(c.wa.cross(c.ra) + c.wb.cross(c.rb)));
        }
        for _ in 0..6 {
            for c in &mut contacts {
                let v = (self.motions[c.b].at(c.rb) - self.motions[c.a].at(c.ra)).dot(c.n);
                if c.impulse == 0.0 && v >= c.target {
                    continue;
                }
                let j = ((c.target - v) * c.mass).max(-c.impulse);
                if j == 0.0 {
                    continue;
                }
                c.impulse += j;
                let a = &mut self.motions[c.a];
                a.dv = a.dv - c.n * (j * a.inverse);
                a.dw = a.dw - c.wa * j;
                let b = &mut self.motions[c.b];
                b.dv = b.dv + c.n * (j * b.inverse);
                b.dw = b.dw + c.wb * j;
            }
        }
    }

    pub fn apply_shared(&self, plot: usize, world: &mut World, scene: &mut Scene) {
        scene
            .rest
            .resize_with(world.body_mass.len(), Default::default);
        for i in self.plots[plot].clone() {
            let b = self.motions[i].slot;
            if scene.asleep(b) && !self.sleeping[i] {
                scene.rest[b].ticks = 0;
            }
        }
        self.apply(plot, world);
    }

    pub fn apply(&self, plot: usize, world: &mut World) {
        for m in &self.motions[self.plots[plot].clone()] {
            let b = m.slot;
            world.body_vel[b] = world.body_vel[b] + local(m.dv, m.turn);
            world.body_omega[b] = world.body_omega[b] + local(m.dw, m.turn);
        }
        for (i, &slot) in world.node_body.iter().enumerate() {
            if slot == crate::body::NO_BODY {
                continue;
            }
            let b = slot as usize;
            world.vel[i] =
                world.body_vel[b] + world.body_omega[b].cross(world.pos[i] - world.body_centre[b]);
        }
    }
}
