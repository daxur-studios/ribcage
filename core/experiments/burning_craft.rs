//! The small tank fire's scene (ER 035): a live craft lying on its belly tank, a heavy engine
//! block at one end and a cabin at the other, so the middle carries both ends.
//! The caller declares `mod heat`, `mod truss` and `mod tank_fire` beside this module.
#![allow(dead_code)]

use crate::heat::{Heat, Surroundings, ALUMINIUM};
use crate::tank_fire::{pieces, FireSpec, TankFire};
use crate::truss;
use beam_core::event::{EVENT_BREAK, EVENT_TANK_RUPTURED};
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step};
use beam_core::terrain::Terrain;
use beam_core::world::{BeamSpec, World};
use beam_core::STEP_SECONDS;

const ALUMINIUM_YIELD: Real = 200e6 / 7e9;
/// Heat runs at 10 Hz.
pub const EVERY: u32 = 6;

#[derive(Clone, Copy)]
pub struct CraftSpec {
    /// Speed it is dropped at, m/s.
    pub drop: Real,
    /// kg of fuel in the belly tank, of 60.
    pub fuel: Real,
    /// kg at each end.
    pub ends: Real,
    /// Depth of the belly tank, m: how far the ends can fall.
    pub belly: Real,
    pub world: Surroundings,
    pub fire: FireSpec,
}

impl CraftSpec {
    pub const STANDARD: CraftSpec = CraftSpec { drop: 5.0, fuel: 12.0, ends: 160.0, belly: 1.0, world: Surroundings::EARTH, fire: FireSpec::KEROSENE };
}

pub struct Craft {
    pub w: World,
    pub h: Heat,
    pub fire: TankFire,
    pub spec: CraftSpec,
    pub steps: u32,
}

impl Craft {
    pub fn new(spec: CraftSpec) -> Craft {
        let ts = truss::TrussSpec { ea: 1.44e6, node_mass: 2.0, damping: 800.0, ..truss::TrussSpec::standard() };
        let mut w = World::new();
        w.terrain = Some(Terrain::flat(2, 2, -50.0, -50.0, 100.0, 0.8));
        let lift = Vec3::new(-0.5 * ts.length(), 0.1 + spec.belly, -0.25);
        // Two degrees nose down, so one corner of the tank always lands first.
        let tilt = 0.035;
        let place = |p: Vec3| Vec3::new(p.x, p.y + tilt * p.x + 0.15, p.z);
        for i in 0..=ts.bays {
            let m = ts.node_mass + if i == 0 || i == ts.bays { spec.ends / 4.0 } else { 0.0 };
            for j in 0..4 {
                w.add_node(place(truss::corner(&ts, i, j) + lift), 1.0 / m, 0.05);
            }
        }
        // The belly tank: the fuselage's bottom corners at frames 5 to 7, and six more below them.
        let mut tank = Vec::new();
        for i in 5..=7u32 {
            tank.push(4 * i);
            tank.push(4 * i + 3);
        }
        for i in 5..=7u32 {
            for j in [0, 3] {
                let p = truss::corner(&ts, i, j) + lift;
                // The feet stand wider than the body, or the tall craft rolls over.
                let (out_x, out_z) = (0.35 * (i as Real - 6.0), if j == 0 { -0.35 } else { 0.35 });
                tank.push(w.add_node(place(Vec3::new(p.x + out_x, 0.1, p.z + out_z)), 1.0 / ts.node_mass, 0.05).index);
            }
        }
        let mut beams = truss::members(&ts);
        for k in 0..tank.len() {
            for l in k + 1..tank.len() {
                let (a, b) = (tank[k], tank[l]);
                let far = (w.pos[a as usize] - w.pos[b as usize]).length();
                if far < spec.belly.max(0.5) * 1.5 && !beams.contains(&(a, b)) && !beams.contains(&(b, a)) {
                    beams.push((a, b));
                }
            }
        }
        for (a, b) in beams {
            let rest = (w.pos[b as usize] - w.pos[a as usize]).length();
            w.add_beam(a, b, BeamSpec { rest, compliance: rest / ts.ea, damping: ts.damping, yield_strain: ALUMINIUM_YIELD, break_strain: 0.1 });
        }
        // The tank is made empty, then filled, so its nodes' dry mass is the frame's.
        let t = w.add_tank(60.0, 0.0).expect("tank");
        let shares: Vec<(u32, Real)> = tank.iter().map(|&n| (n, 1.0 / tank.len() as Real)).collect();
        assert!(w.add_tank_nodes(t, &shares) && w.set_fuel(t, spec.fuel));
        assert!(w.set_tank_explosive(t, 0.2, 10.0, 20.0, 40.0, 20.0, 0.5));
        for v in &mut w.vel {
            *v = Vec3::new(0.0, -spec.drop, 0.0);
        }
        let mut h = Heat::new(&w, &ALUMINIUM, 1e-4, 0.1, 1.0, 288.0, spec.world);
        let fire = TankFire::new(&w, &mut h, t, ALUMINIUM.specific_heat, spec.fire);
        h.wake_all();
        Craft { w, h, fire, spec, steps: 0 }
    }

    pub fn step(&mut self) {
        if self.steps % EVERY == 0 {
            let dt = STEP_SECONDS * EVERY as Real;
            self.fire.tick(&mut self.w, &mut self.h, &self.spec.world, dt);
            self.h.tick(&mut self.w, dt);
        }
        self.steps += 1;
        step(&mut self.w);
        self.fire.watch(&self.w);
    }
}

/// What happened over `seconds`. Times are seconds from the drop.
#[derive(Debug, Default)]
pub struct Story {
    pub leaked: Option<Real>,
    pub lit: Option<Real>,
    pub out: Option<Real>,
    /// First broken beam.
    pub broke: Option<Real>,
    /// The two ends are no longer joined.
    pub in_two: Option<Real>,
    pub burst: Option<Real>,
    /// Yield of the burst, kg of TNT.
    pub blast: Real,
    pub broken: usize,
    /// Of those, beams hot enough to have no strength at all. The rest were overloaded.
    pub melted: usize,
    /// The same two counts when the ends parted.
    pub at_split: (usize, usize),
    /// How far the ends hang below the middle at the end, more than 5 seconds in, m.
    pub droop: Real,
    /// How upright the middle ends: 1 level, 0 on its side.
    pub upright: Real,
    pub hottest: Real,
    pub hottest_wall: Real,
    pub fuel_left: Real,
    pub burned: Real,
    pub hash: u64,
}

pub fn run(spec: CraftSpec, seconds: u32) -> Story {
    let mut c = Craft::new(spec);
    let mut s = Story::default();
    let sag = |w: &World| {
        let y = |i: usize| w.pos[4 * i + 1].y;
        y(6) - 0.5 * (y(0) + y(12))
    };
    let mut settled = 0.0;
    for n in 0..seconds * 60 {
        c.step();
        let now = (n + 1) as Real * STEP_SECONDS;
        let set = |o: &mut Option<Real>, yes: bool| if yes && o.is_none() { *o = Some(now) };
        set(&mut s.leaked, c.fire.leak.is_some());
        set(&mut s.lit, c.fire.lit);
        set(&mut s.out, s.lit.is_some() && !c.fire.lit);
        let mut breaks = 0;
        for e in &c.w.events {
            if e.kind == EVENT_BREAK {
                breaks += 1;
                let k = e.index as usize;
                let t = c.h.temp[c.w.beam_a[k] as usize].max(c.h.temp[c.w.beam_b[k] as usize]);
                s.melted += (ALUMINIUM.share(t) <= 0.0) as usize;
            }
            if e.kind == EVENT_TANK_RUPTURED {
                s.burst = Some(now);
                s.blast = e.value;
            }
        }
        s.broken += breaks;
        set(&mut s.broke, breaks > 0);
        if breaks > 0 && s.in_two.is_none() {
            let p = pieces(&c.w);
            if p[0] != p[48] {
                s.in_two = Some(now);
                s.at_split = (s.broken, s.melted);
            }
        }
        if n == 5 * 60 {
            settled = sag(&c.w);
        }
        s.hottest = c.h.temp.iter().copied().fold(s.hottest, Real::max);
        s.hottest_wall = c.w.fuel.nodes[0].iter().map(|&i| c.h.temp[i as usize]).fold(s.hottest_wall, Real::max);
    }
    s.upright = (c.w.pos[25].y - c.w.pos[24].y) / 0.5;
    s.droop = sag(&c.w) - settled;
    s.fuel_left = c.w.fuel.fuel[0];
    s.burned = c.fire.burned;
    s.hash = state_hash(&c.w);
    s
}
