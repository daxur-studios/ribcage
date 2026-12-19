//! A rigid, freely flying test article. +Z forward, +X port.
//! All forces and moments come from the ordinary world step.
use beam_core::weather::{Thermal, Weather};
use beam_core::{
    aero::AERO_STRIP,
    maths::{sin_cos, PI},
    real::{Real, Vec3},
    segment::{NO_SEGMENT, SEG_NEVER_LIVE},
    sim, world::World,
};

const X: Vec3 = Vec3::new(1., 0., 0.);
const Y: Vec3 = Vec3::new(0., 1., 0.);
const Z: Vec3 = Vec3::new(0., 0., 1.);
const WINGS: usize = 16;
const STEPS: usize = 480;
const CIRCLE_STEPS: usize = 50 * 60;
const RIDGE_STEPS: usize = 10 * 60;
const RADIUS: Real = 54.;
const WIDTH: usize = 12 + 2 * WINGS;

#[no_mangle]
pub extern "C" fn extent(circling: bool) -> Real {
    if circling { 210. } else { 60. }
}

#[no_mangle]
pub extern "C" fn frames(circling: bool) -> usize {
    if circling { CIRCLE_STEPS } else { STEPS }
}

fn point(w: &mut World, p: Vec3, mass: Real) -> u32 {
    let n = w.add_node(p, 1. / mass, 0.03).index;
    assert!(w.assign_node_segment(n, 0));
    w.vel[n as usize] = Vec3::new(0., -0.8, 23.);
    n
}

// Four equally weighted riders place the resultant at the section centre.
// The inertia follows the mass of the sections, pilot and fuselage.
fn section(w: &mut World, centre: Vec3, span: Vec3, degrees: Real, mass: Real, area: Real, aspect: Real) {
    let (s, c) = sin_cos(degrees * PI / 180.);
    let half = (Z * c + Y * s) * (0.5 * area / span.length());
    let frame = [centre - half, centre + half, centre - span * 0.5, centre + span * 0.5]
        .map(|p| point(w, p, mass * 0.25));
    let e = w.add_aero_element(AERO_STRIP, [area, aspect, 0.012, 0.55, 0.004, 0.]).unwrap();
    for n in frame {
        assert!(w.add_aero_node(e, n, 1.));
    }
    assert!(w.set_aero_frame(e, frame));
}

fn glider(origin: Vec3) -> World {
    let mut w = World::new();
    w.add_segment(NO_SEGMENT, SEG_NEVER_LIVE, 0., 0.).unwrap();
    for i in 0..WINGS {
        section(&mut w, origin + X * (i as Real - 7.5), X, 2.7, 6., 1., 16.);
    }
    let tail = origin - Z * 4.5;
    section(&mut w, tail, X * 3., -2., 12., 1.8, 5.);
    section(&mut w, tail + Y * 0.5, Y, 0., 4., 0.75, 1.5);
    point(&mut w, origin + Z * 1.5, 56.);
    point(&mut w, origin - Z * (1. / 6.) - Y * (2. / 72.), 72.);
    w.make_rigid(&[0]).unwrap();
    w
}

// Position, orientation, velocity and airspeed at the start of this tick,
// then ambient up at each section and the resulting vertical forces (N).
// The final slot in the header holds the port aileron command (radians).
static mut TRACE: [Real; CIRCLE_STEPS * WIDTH] = [0.; CIRCLE_STEPS * WIDTH];

#[no_mangle]
pub extern "C" fn fly(rise: Real, offset: Real, assist: bool) -> *const Real {
    if !(0.0..=10.).contains(&rise) || !(-25.0..=25.).contains(&offset) {
        return std::ptr::null();
    }
    thermal(rise, Vec3::new(offset, 60., -90.), assist, false)
}

#[no_mangle]
pub extern "C" fn circle(rise: Real) -> *const Real {
    if !(0.0..=9.).contains(&rise) {
        return std::ptr::null();
    }
    thermal(rise, Vec3::new(RADIUS, 85., -215.), true, true)
}

fn thermal(rise: Real, origin: Vec3, assist: bool, circling: bool) -> *const Real {
    let column = Thermal { base: Vec3::ZERO, rise, extent: extent(circling) };
    let field = Weather { thermal: Some(column), ..Weather::default() }.field(None, Vec3::ZERO, 0);
    flight(glider(origin), frames(circling), assist, circling, |p| field.velocity(p))
}

#[no_mangle]
pub extern "C" fn ridge_frames() -> usize {
    RIDGE_STEPS
}

#[no_mangle]
pub extern "C" fn ridge(wind: Real, east: bool, flat: bool) -> *const Real {
    if !(-6.0..=6.).contains(&wind) {
        return std::ptr::null();
    }
    let x = if east { 105. } else { -105. };
    let mut w = glider(Vec3::new(x, 145., -115.));
    // Start drifting with the crosswind. The reference flight has the
    // same ground velocity, with only the slope response switched off.
    w.body_vel[0].x = wind;
    for v in &mut w.vel {
        v.x = wind;
    }
    flight(w, RIDGE_STEPS, true, false, |p| {
        if flat { X * wind } else { super::ridge_flow(p, wind) }
    })
}

fn flight(mut w: World, steps: usize, assist: bool, circling: bool, velocity: impl Fn(Vec3) -> Vec3) -> *const Real {
    let mut turning = false;
    let mut target_sine: Real = 0.;
    // Single-threaded viewer. No callback or other writer during this call.
    let ptr = (&raw mut TRACE).cast::<Real>();
    let trace = unsafe { std::slice::from_raw_parts_mut(ptr, steps * WIDTH) };
    for row in trace.chunks_exact_mut(WIDTH) {
        let (p, q, v) = (w.body_centre[0], w.body_rot[0], w.body_vel[0]);
        let relative = v - velocity(p);
        let speed = relative.length();
        let roll = q.rotate(X).y;
        let roll_rate = w.body_omega[0].dot(q.rotate(Z));
        if circling {
            // Start rolling before reaching the column axis. Once in the
            // turn, correct the nominal v²/R acceleration for radial drift.
            // tan(bank) = acceleration / g gives the target wing tilt.
            turning |= p.z >= -93.;
            let target = if turning {
                let r = (p.x * p.x + p.z * p.z).sqrt().max(1.);
                let outward = (p.x * v.x + p.z * v.z) / r;
                let a = (speed * speed / RADIUS + 0.025 * (r - RADIUS) + 0.23 * outward).clamp(2., 13.);
                a / (9.81 * 9.81 + a * a).sqrt()
            } else {
                0.08 * v.x + 0.012 * (p.x - RADIUS)
            };
            // Rate-limit the demand at 60 Hz to give the fin time to turn
            // the nose. Trim for bank and hold 21 m/s, damping pitch with
            // air-relative climb. No controller takes an altitude target.
            target_sine += (target - target_sine).clamp(-0.0023, 0.0023);
            let elevator = -0.45 * roll * roll - 0.045 * (speed - 21.) + 0.036 * (relative.y + 1.15);
            w.set_aero_deflection(WINGS as u32, elevator.clamp(-0.4, 0.4));
            // Counter sideslip and adverse yaw during roll-in. The nominal
            // body yaw rate is -sin(bank) * g / trim airspeed.
            let yaw = w.body_omega[0].dot(q.rotate(Y));
            let slip = relative.dot(q.rotate(X)) / speed.max(1.);
            let rudder = 1.8 * slip - 3. * (yaw + 0.47 * roll) - 0.32 * roll - 1.7 * roll_rate;
            w.set_aero_deflection(WINGS as u32 + 1, rudder.clamp(-0.48, 0.48));
        }
        // Only the outer four strips on each side act as ailerons.
        let aileron = if assist {
            (0.85 * (target_sine - roll) - 0.20 * roll_rate).clamp(-0.35, 0.35)
        } else { 0. };
        for i in 0..4 {
            w.set_aero_deflection(i, -aileron);
            w.set_aero_deflection(15 - i, aileron);
        }
        row[..12].copy_from_slice(&[p.x, p.y, p.z, q.x, q.y, q.z, q.w, v.x, v.y, v.z,
            speed, aileron]);
        for i in 0..WINGS {
            row[12 + i] = w.element_state(i).unwrap().vel.y;
        }
        sim::step_with_wind(&mut w, &velocity);
        for i in 0..WINGS {
            // Recover the actual sample from the solver's relative flow.
            row[12 + i] += w.aero_flow[i].y;
            row[12 + WINGS + i] = w.aero_force[i].y;
        }
    }
    ptr
}
