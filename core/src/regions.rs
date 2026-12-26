//! Experimental single-host input for small occupied regions. The caller
//! restores the last snapshot alongside the world before any weather edits.
use crate::{
    aero::{Air, AirField},
    island::NO_NODE,
    planet::{altitude, Planet},
    real::{Real, Vec3},
    weather::{Field, WAKE_WIND},
    world::World,
};

const LIMIT: usize = 32;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Region {
    centre: Vec3,
    radius: Real,
    radius2: Real,
    blend: Real,
    air: Air,
}

impl Region {
    fn coverage(&self, p: Vec3) -> Real {
        let d2 = (p - self.centre).length_squared();
        if !(d2 <= self.radius2) { return 0.; }
        if self.blend == 0. { return 1.; }
        ((self.radius - d2.sqrt()) / self.blend).clamp(0., 1.)
    }
}

// Priority order. Only inside a feathered edge do we need the next layer.
// At most 32 layers. Resolve any exponential fallback at the actual point.
fn background(rows: &[Region], planet: &Option<Planet>, p: Vec3, base: Air) -> Air {
    for (i, r) in rows.iter().enumerate() {
        let t = r.coverage(p);
        if t == 0. { continue; }
        if t == 1. { return r.air; }
        let mut outer = background(&rows[i + 1..], planet, p, base);
        if outer == r.air { return outer; }
        if outer.scale_height != 0. {
            outer.rho0 = outer.density(altitude(planet, p));
            outer.scale_height = 0.;
        }
        let w = t * t * (3. - 2. * t);
        // Vacuum's placeholder sound speed and wind must not change the
        // Mach number of the remaining gas.
        let mix = if outer.rho0 == 0. { 1. } else if r.air.rho0 == 0. { 0. } else { w };
        return Air {
            wind: outer.wind * (1. - mix) + r.air.wind * mix,
            sound_speed: outer.sound_speed * (1. - mix) + r.air.sound_speed * mix,
            rho0: outer.rho0 * (1. - w) + r.air.rho0 * w,
            ..outer
        };
    }
    base
}

struct Regions<'a> {
    rows: &'a [Region],
    planet: Option<Planet>,
    weather: Option<Field>,
}

impl AirField for Regions<'_> {
    fn regional(&self) -> bool { true }
    fn skips_parked(&self) -> bool { true }

    fn at(&self, p: Vec3, base: Air, _node: u32) -> Air {
        let mut air = background(self.rows, &self.planet, p, base);
        if let Some(field) = &self.weather {
            air.wind = field.over(p, air.wind);
        }
        air
    }
}

impl World {
    pub(crate) fn background_at(&self, p: Vec3) -> Air {
        background(&self.regions, &self.planet, p, self.air)
    }

    pub(crate) fn regional_wind(&self, p: Vec3) -> Vec3 {
        let field = Regions::new(self, &self.regions);
        field.at(p, self.air, NO_NODE).wind + self.jets(&field).velocity(p, NO_NODE)
    }

    // An ordinary or split step must not leave stale probes or sleeping loads.
    pub(crate) fn leave_regions(&mut self) {
        let mut old = core::mem::take(&mut self.regions);
        Regions::new(self, &[]).wake_changes(self, &old, 0);
        old.clear();
        self.regions = old;
    }
}

impl<'a> Regions<'a> {
    fn new(world: &World, rows: &'a [Region]) -> Self {
        Self { rows, planet: world.planet, weather: (world.weather.enabled() || !world.blast_winds.is_empty()).then(|| world.wind_field()) }
    }

    // Any change to the gas at a parked element merits one conservative
    // wake. Moving a sampling window over identical air does not. Local
    // weather has its own edit, gust and crossing checks.
    fn wake_changes(&self, world: &mut World, previous: &[Region], swept: u32) {
        if !world.park.on || world.park.wake_all != 0 || (swept == 0 && self.rows == previous) { return; }
        // The unchanged prefix and suffix cannot change the answer
        // outside the union of the edited windows, even with blending.
        let prefix = self.rows.iter().zip(previous).take_while(|(a, b)| a == b).count();
        let (old, new) = (&previous[prefix..], &self.rows[prefix..]);
        let suffix = old.iter().rev().zip(new.iter().rev()).take_while(|(a, b)| a == b).count();
        let possible = if swept == 0 { &[][..] } else { self.rows };
        let crossed = possible.iter().enumerate().filter(|(i, _)| swept & (1 << i) != 0);
        let changed = old[..old.len()-suffix].iter().chain(&new[..new.len()-suffix])
            .chain(crossed.map(|(_, r)| r));
        let candidates = world.air_candidates(true, |bounds| {
            changed.clone().any(|r| bounds.touches(r.centre, r.radius2))
        });
        let el = &world.aero_el;
        for e in candidates {
            let s = el.node_start[e] as usize;
            let nodes = &el.node[s..s + el.node_count[e] as usize];
            if !nodes.iter().any(|&n| world.node_parked(n)) { continue; }
            let Some(st) = world.element_state(e) else { continue };
            let gas = |rows| background(rows, &self.planet, st.pos, world.air);
            if gas(self.rows) != gas(previous) || (swept != 0 && self.exposed(st.pos, swept)) {
                for &n in nodes {
                    if world.node_parked(n) {
                        world.park.pending.push((n, WAKE_WIND));
                    }
                }
            }
        }
    }

    // Respect priority and feathering even when both endpoint winds are calm.
    fn exposed(&self, p: Vec3, swept: u32) -> bool {
        for (i, r) in self.rows.iter().enumerate() {
            let t = r.coverage(p);
            if t == 0. { continue; }
            if swept & (1 << i) != 0 && r.air.rho0 > 0. { return true; }
            if t == 1. { return false; }
        }
        false
    }
}

// Decode into bounded scratch before touching any world state. Legacy
// callers supply two sets of nine columns. The new driver supplies only
// the current ten-column set and restores it explicitly after loading.
pub(crate) fn update(world: &mut World, bytes: &[u8], legacy: Option<usize>, restore: bool, swept: u32) -> Option<u32> {
    if !restore && (world.cylinder_air.is_some() || world.heat.ever || world.fire.ever) {
        return None;
    }
    let mut rows = [Region::default(); 2 * LIMIT];
    let stride = size_of::<Real>();
    let width = if legacy.is_some() { 9 } else { 10 } * stride;
    let count = bytes.len() / width;
    let previous = legacy.unwrap_or(0);
    if bytes.len() != count * width || previous > LIMIT || previous > count || count - previous > LIMIT {
        return None;
    }
    for (row, src) in rows.iter_mut().zip(bytes.chunks_exact(width)) {
        let mut f = [0.; 10];
        for (v, chunk) in f.iter_mut().zip(src.chunks_exact(stride)) {
            *v = Real::from_le_bytes(chunk.try_into().ok()?);
        }
        let [x, y, z, radius, u, v, w, rho0, sound_speed, blend] = f;
        let radius2 = radius * radius;
        if !f.iter().all(|x| x.is_finite()) || radius <= 0. || !radius2.is_finite()
            || radius2 == 0. || rho0 < 0. || sound_speed <= 0. || blend < 0. || blend > radius {
            return None;
        }
        *row = Region {
            centre: Vec3::new(x, y, z), radius, radius2, blend,
            air: Air { wind: Vec3::new(u, v, w), rho0, scale_height: 0., sound_speed, ever: world.air.ever },
        };
    }
    if (swept as u64) >> (count - previous) != 0 { return None; }
    let now = Regions::new(world, &rows[previous..count]);
    let mut cache = core::mem::take(&mut world.regions);
    if restore {
        world.park.crossings = None;
    } else {
        now.wake_changes(world, if legacy.is_some() { &rows[..previous] } else { &cache }, swept);
    }
    cache.clear();
    cache.extend_from_slice(now.rows);
    world.regions = cache;
    if restore { return Some(0); }
    let rule = crate::task::Substeps::Rule(crate::solver::SubstepRule::DEFAULT);
    Some(crate::sim::step_in_air(world, rule, None, &now).max_substeps)
}
