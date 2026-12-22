//! Experimental single-host input for small occupied regions. Like frame
//! motion, the caller owns these snapshots, including the last one on load.
use crate::{
    aero::{Air, AirField},
    island::NO_NODE,
    real::{Real, Vec3},
    weather::WAKE_WIND,
    world::World,
};

const LIMIT: usize = 32;

#[derive(Clone, Copy, Default, PartialEq)]
struct Region {
    centre: Vec3,
    radius2: Real,
    air: Air,
}

#[derive(PartialEq)]
struct Regions<'a>(&'a [Region]);

impl AirField for Regions<'_> {
    fn regional(&self) -> bool { true }
    fn skips_parked(&self) -> bool { true }

    fn at(&self, p: Vec3, base: Air, _node: u32) -> Air {
        for r in self.0 {
            if (p - r.centre).length_squared() <= r.radius2 {
                return r.air;
            }
        }
        base
    }
}

impl Regions<'_> {
    // Any change to the gas at a parked element merits one conservative
    // wake. Moving a sampling window over identical air does not.
    fn wake_changes(&self, world: &mut World, previous: &Self) {
        if !world.park.on || world.park.wake_all != 0 || self == previous { return; }
        let el = &world.aero_el;
        for e in 0..el.kind.len() {
            let s = el.node_start[e] as usize;
            let nodes = &el.node[s..s + el.node_count[e] as usize];
            if !nodes.iter().any(|&n| world.node_parked(n)) { continue; }
            let Some(st) = world.element_state(e) else { continue };
            if self.at(st.pos, world.air, NO_NODE) != previous.at(st.pos, world.air, NO_NODE) {
                for &n in nodes {
                    if world.node_parked(n) {
                        world.park.pending.push((n, WAKE_WIND));
                    }
                }
            }
        }
    }
}

// Previous rows then current rows, little-endian. Decode into bounded scratch
// before touching any world state. No alignment assumptions about the inbox.
pub(crate) fn step(world: &mut World, bytes: &[u8], previous: usize) -> Option<u32> {
    if world.weather.enabled() || world.cylinder_air.is_some() || world.heat.ever || world.fire.ever {
        return None;
    }
    let mut rows = [Region::default(); 2 * LIMIT];
    let stride = size_of::<Real>();
    let count = bytes.len() / (9 * stride);
    if bytes.len() != count * 9 * stride || previous > LIMIT || previous > count || count - previous > LIMIT {
        return None;
    }
    for (row, src) in rows.iter_mut().zip(bytes.chunks_exact(9 * stride)) {
        let mut f = [0.; 9];
        for (v, chunk) in f.iter_mut().zip(src.chunks_exact(stride)) {
            *v = Real::from_le_bytes(chunk.try_into().ok()?);
        }
        let [x, y, z, radius, u, v, w, rho0, sound_speed] = f;
        let radius2 = radius * radius;
        if !f.iter().all(|x| x.is_finite()) || radius <= 0. || !radius2.is_finite()
            || radius2 == 0. || rho0 < 0. || sound_speed <= 0. {
            return None;
        }
        *row = Region {
            centre: Vec3::new(x, y, z), radius2,
            air: Air { wind: Vec3::new(u, v, w), rho0, scale_height: 0., sound_speed, ever: world.air.ever },
        };
    }
    let now = Regions(&rows[previous..count]);
    now.wake_changes(world, &Regions(&rows[..previous]));
    let rule = crate::task::Substeps::Rule(crate::solver::SubstepRule::DEFAULT);
    Some(crate::sim::step_in_air(world, rule, None, &now).max_substeps)
}
