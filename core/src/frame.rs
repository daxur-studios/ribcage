//! A local world riding a moving frame. All inputs are expressed in local axes.
//! The host owns the pose and samples the motion at the start of each fixed step.
//! Uniform orbital acceleration cancels in free fall. Tidal gradients are omitted.

use crate::planet::FLAT_GRAVITY;
use crate::real::Vec3;
use crate::world::World;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Frame {
    /// Local coordinates of the point whose translational acceleration was sampled.
    pub pivot: Vec3,
    /// External gravity minus acceleration of the pivot, in m/s².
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
        assert!(wall.radius.is_finite() && wall.radius > 0. && wall.bearing.is_finite());
        assert!(world.weather.vortex.is_none());
        self.prepare(world, changed);
        let wind = wall.field(world, self.pivot);
        crate::sim::step_in_air(world, crate::task::Substeps::Rule(crate::solver::SubstepRule::DEFAULT),
            Some(self), &wind).max_substeps
    }

    fn prepare(&self, world: &mut World, changed: bool) {
        assert!(world.planet.is_none(), "a frame supplies its own gravity");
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
            world.add_env_force(node, (a - FLAT_GRAVITY) / world.inv_mass[i]);
        }
    }
}
