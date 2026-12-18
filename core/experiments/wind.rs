//! Plan 034. A separate browser experiment, never linked into a game's core.
//! One column over the +Y equator. +X east, -Z north. Positions are local
//! metres, the column and the gust pattern are fixed to the planet.
use beam_core::{
    aero::{strip_force, Air, Strip},
    maths::{sin, sin_cos, PI, TAU},
    planet::{altitude, up_at, Planet},
    real::{Real, Vec3},
};

mod sailplane;

// A long ridge along Z. The viewer draws this same profile. At the
// surface the velocity is tangent, with vertical speed u * dh/dx.
const HALF_WIDTH: Real = 200.;
const HEIGHT: Real = 108.;

#[no_mangle]
pub extern "C" fn ridge_height(x: Real) -> Real {
    let shape = (1. - x * x / (HALF_WIDTH * HALF_WIDTH)).max(0.);
    HEIGHT * shape * shape
}

fn ridge_flow(p: Vec3, wind: Real) -> Vec3 {
    let u = p.x / HALF_WIDTH;
    let slope = -4. * HEIGHT / HALF_WIDTH * u * (1. - u * u).max(0.);
    let clearance = p.y - ridge_height(p.x);
    let t = (clearance / 200.).clamp(0., 1.);
    let fade = (1. - t) * (1. - t) * (1. + 2. * t);
    Vec3::new(wind, wind * slope * fade, 0.)
}

struct Field {
    planet: Option<Planet>,
    east: Real,
    north: Real,
    gust: Real,
    phase: Real,
    rise: Real,
    extent: Real,
}

impl Field {
    fn velocity(&self, p: Vec3) -> Vec3 {
        let h = altitude(&self.planet, p);
        let up = up_at(&self.planet, p);
        let axis = Vec3::new(0., 0., -1.);
        let east = axis.cross(up);
        // Fade horizontal wind only within the polar cap, avoiding a
        // discontinuous arbitrary east at the pole.
        let east = east / east.length().max(0.001);
        let north = up.cross(east);
        let fixed = match self.planet {
            Some(body) => p - body.centre,
            None => p,
        };
        let along = (fixed.x * 0.031 + fixed.z * 0.017) % TAU;
        let shear = 1. + 0.5 * (h / 100.).clamp(0., 1.);
        let gust = self.gust * sin(along - self.phase);
        let horizontal = (east * self.east + north * self.north) * (shear * (1. + gust));

        // A smooth rising core and sinking ring with zero net vertical
        // flux on a flat slice. Integral of (1-t)^2 (1-4t) from 0 to 1 is zero.
        let t = (fixed.x * fixed.x + fixed.z * fixed.z) / (self.extent * self.extent);
        let column = if t < 1. && (self.planet.is_none() || fixed.y > 0.) {
            let fade = (h / 10.).clamp(0., 1.) * ((180. - h) / 80.).clamp(0., 1.);
            self.rise * fade * (1. - t) * (1. - t) * (1. - 4. * t)
        } else {
            0.
        };
        horizontal + up * column
    }
}

// One fixed-size scratch buffer in the single-threaded demo instance.
// Input xyz, output velocity xyz, density, sound speed, optional wing force xyz.
const ROW: usize = 11;
const LIMIT: usize = 405;
static mut ROWS: [Real; ROW * LIMIT] = [0.; ROW * LIMIT];

#[no_mangle]
pub extern "C" fn rows() -> *mut Real {
    (&raw mut ROWS).cast()
}

#[no_mangle]
pub extern "C" fn sample(
    count: usize, tick: u32, seed: u32, bearing: Real, speed: Real, gust: Real,
    rise: Real, radius: Real, shift: Real, wing: bool, circling: bool, ridge: bool,
) -> usize {
    if count > LIMIT {
        return 0;
    }
    let (e, n) = sin_cos(bearing * PI / 180.);
    let field = Field {
        planet: if radius > 0. {
            Planet::new(Vec3::new(-shift, -radius, 0.), radius, 9.81, 0.)
        } else {
            None
        },
        east: speed * e,
        north: speed * n,
        gust,
        phase: TAU * ((tick % 480) as Real / 480. + (seed % 1024) as Real / 1024.),
        rise,
        extent: sailplane::extent(circling),
    };
    // SAFETY: bounded above, no imports, callbacks or threads during a sample.
    let data = unsafe { std::slice::from_raw_parts_mut(rows(), count * ROW) };
    let air = Air::default();
    for row in data.chunks_exact_mut(ROW) {
        let p = Vec3::new(row[0], row[1], row[2]);
        // The ridge scene uses a signed crosswind along X on a flat world.
        let v = if ridge {
            ridge_flow(p, speed)
        } else {
            field.velocity(p)
        };
        let (rho, sound) = (air.density(altitude(&field.planet, p)), air.sound_speed);
        row[3..8].copy_from_slice(&[v.x, v.y, v.z, rho, sound]);
        if wing {
            // The same 12 m² reference wing as air-foil-check, moving
            // east at 25 m/s at 4 degrees incidence. A load, no flight assist.
            let strip = Strip { s: 12., aspect: 18., cd0: 0.012, tau: 0., cf: 0. };
            let (s, c) = sin_cos(4. * PI / 180.);
            let f = strip_force(&strip, Vec3::new(c, s, 0.), Vec3::new(0., 0., -1.),
                v - Vec3::new(25., 0., 0.), rho, sound, 0.);
            row[8..].copy_from_slice(&[f.x, f.y, f.z]);
        }
    }
    count
}
