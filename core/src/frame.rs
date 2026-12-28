//! A local world riding a moving frame. All inputs are expressed in local axes.
//! The host owns the pose and samples the motion at the start of each fixed step.
//! Uniform orbital acceleration cancels in free fall. Tidal gradients are omitted.
//!
//! On a planet its own gravity stays and `residual` adds to it, so a deck on a planet passes
//! only minus its own acceleration. The planet is given in local axes like everything else: a
//! host that keeps a rocking deck still lets the ground under it rock instead.

use crate::planet::FLAT_GRAVITY;
use crate::real::Vec3;
use crate::world::World;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Frame {
    /// Local coordinates of the point whose translational acceleration was sampled.
    pub pivot: Vec3,
    /// External gravity minus acceleration of the pivot, in m/s². On a planet, leave out the
    /// planet's gravity: the world already has it.
    pub residual: Vec3,
    /// Angular velocity (rad/s) and angular acceleration (rad/s²).
    pub omega: Vec3,
    pub alpha: Vec3,
}

impl Frame {
    pub fn acceleration(&self, pos: Vec3, vel: Vec3) -> Vec3 {
        let r = pos - self.pivot;
        self.residual - self.omega.cross(self.omega.cross(r))
            - self.omega.cross(vel) * 2.0 - self.alpha.cross(r)
    }

    /// A field change invalidates both existing rests and runs approaching rest.
    /// Motion of the frame in inertial space by itself never counts as a change.
    pub fn step(&self, world: &mut World, changed: bool) -> u32 {
        self.prepare(world, changed);
        crate::sim::step_in_frame(world, self)
    }

    /// Same motion and solve with wall-relative spatial air at each load point.
    pub fn step_in_cylinder(&self, world: &mut World, changed: bool, wall: crate::weather::Cylinder) -> u32 {
        self.step_in_channel(world, changed, wall, [0.; 3])
    }

    /// Optional channel input is [east speed, axial speed, half width].
    pub fn step_in_channel(&self, world: &mut World, changed: bool, wall: crate::weather::Cylinder, flow: [crate::real::Real; 3]) -> u32 {
        self.step_at_wall(world, changed, wall, false, flow)
    }

    /// Outside the wall, height increases away from the axis. The moving
    /// frame still owns gravity. Only the interior supports a free surface.
    pub fn step_at_wall(&self, world: &mut World, changed: bool, wall: crate::weather::Cylinder, outside: bool, flow: [crate::real::Real; 3]) -> u32 {
        assert!(wall.radius.is_finite() && wall.radius > 0. && wall.bearing.is_finite());
        if world.water_present() {
            if outside { return u32::MAX; }
            let Some(sea) = self.sea(world, wall, flow) else { return u32::MAX };
            world.cylinder_sea = Some(sea);
        }
        self.prepare(world, changed);
        world.cylinder_air = Some(crate::weather::Wall { cylinder: wall, pivot: self.pivot, outside });
        let field = world.wind_field();
        let n = crate::sim::step_in_air(world, crate::task::Substeps::Rule(crate::solver::SubstepRule::DEFAULT),
            Some(self), &|p| field.velocity(p)).max_substeps;
        world.cylinder_sea = None;
        n
    }

    pub(crate) fn sea(&self, world: &World, wall: crate::weather::Cylinder, flow: [crate::real::Real; 3]) -> Option<crate::water::CylinderSea> {
        let radius = wall.radius - world.water.level;
        if !world.water_present() || world.water.count != 0 || world.planet.is_some()
            || radius <= 0. || !radius.is_finite() || self.residual != Vec3::ZERO
            || self.alpha != Vec3::ZERO || self.omega.cross(wall.axis()) != Vec3::ZERO
            || flow[2] < 0. || !flow.iter().all(|v| v.is_finite()) {
            return None;
        }
        let gravity = self.omega.length_squared() * radius;
        if gravity <= 0. || !gravity.is_finite() { return None; }
        Some(crate::water::CylinderSea {
            pivot: self.pivot, wall, radius, gravity,
            east: flow[0], axial: flow[1], half_width: flow[2],
        })
    }

    fn prepare(&self, world: &mut World, changed: bool) {
        assert!(self.pivot.is_finite() && self.residual.is_finite()
            && self.omega.is_finite() && self.alpha.is_finite());
        if changed && world.park.on {
            world.park.wake_all = crate::park::WAKE_COMMAND;
            world.park.still.fill(0);
        }
    }

    /// After command wakes, before packing. Applying at each mass point supplies
    /// both net force and torque for the rigid bodies built from those points.
    pub(crate) fn apply(&self, world: &mut World) {
        // The flat world's constant gravity gives way to the frame's. A planet's own stays.
        let replaced = if world.planet.is_some() { Vec3::ZERO } else { FLAT_GRAVITY };
        for i in 0..world.pos.len() {
            let node = i as u32;
            if !world.node_alive(node) || world.inv_mass[i] == 0.0 {
                continue;
            }
            // Contact can still wake a parked island later in this step.
            if !world.collide.ever && world.node_parked(node) {
                continue;
            }
            let a = self.acceleration(world.pos[i], world.vel[i]);
            world.add_env_force(node, (a - replaced) / world.inv_mass[i]);
        }
        world.solids.force = (0..world.shapes.len())
            .map(|k| {
                let a = self.acceleration(world.shape_pose(k).0, world.shape_motion(k).0);
                (a - replaced) * world.shapes[k].mass
            })
            .collect();
    }
}
