//! A rigid, freely flying test article. +Z forward, +X port.
//! All forces and moments come from the ordinary world step.
use super::Field;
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
const WIDTH: usize = 12 + 2 * WINGS;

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

fn glider(offset: Real) -> World {
    let mut w = World::new();
    w.add_segment(NO_SEGMENT, SEG_NEVER_LIVE, 0., 0.).unwrap();
    let origin = Vec3::new(offset, 60., -90.);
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
static mut TRACE: [Real; STEPS * WIDTH] = [0.; STEPS * WIDTH];

#[no_mangle]
pub extern "C" fn fly(rise: Real, offset: Real, assist: bool) -> *const Real {
    if !(0.0..=10.).contains(&rise) || !(-25.0..=25.).contains(&offset) {
        return std::ptr::null();
    }
    let mut w = glider(offset);
    let field = Field { planet: None, east: 0., north: 0., gust: 0., phase: 0., rise };
    // Single-threaded viewer. No callback or other writer during this call.
    let ptr = (&raw mut TRACE).cast::<Real>();
    let trace = unsafe { std::slice::from_raw_parts_mut(ptr, STEPS * WIDTH) };
    for row in trace.chunks_exact_mut(WIDTH) {
        let (p, q, v) = (w.body_centre[0], w.body_rot[0], w.body_vel[0]);
        // Optional wings-level pilot. Only the outer four strips on each
        // side deflect. No attitude, velocity, force or altitude overrides.
        let aileron = if assist {
            (-0.85 * q.rotate(X).y - 0.20 * w.body_omega[0].dot(q.rotate(Z))).clamp(-0.35, 0.35)
        } else { 0. };
        for i in 0..4 {
            w.set_aero_deflection(i, -aileron);
            w.set_aero_deflection(15 - i, aileron);
        }
        row[..12].copy_from_slice(&[p.x, p.y, p.z, q.x, q.y, q.z, q.w, v.x, v.y, v.z,
            (v - field.velocity(p)).length(), aileron]);
        for i in 0..WINGS {
            row[12 + i] = w.element_state(i).unwrap().vel.y;
        }
        sim::step_with_wind(&mut w, |at| field.velocity(at));
        for i in 0..WINGS {
            // Recover the actual sample from the solver's relative flow.
            row[12 + i] += w.aero_flow[i].y;
            row[12 + WINGS + i] = w.aero_force[i].y;
        }
    }
    ptr
}
