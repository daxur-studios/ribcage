//! One square-metre virtual pipe face, shared with the valley lab.
use crate::real::Real;

pub fn rate(old: Real, dt: Real, gravity: Real, head: Real, column: Real, left: Real, right: Real) -> Real {
    (old * 0.985 + dt * gravity * head * column).clamp(-16. * right, 16. * left)
}
