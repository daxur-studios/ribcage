//! World save (plan 024, phase 24.7): the whole core state as bytes, and back.
//!
//! A save is a header and then every field of [`World`] and of each struct inside it, in the
//! order the field lists below give, little-endian, with no padding:
//!
//! | bytes | what |
//! |---|---|
//! | 4 | magic `RCWS` |
//! | 4 | [`SAVE_FORMAT`] |
//! | 4 | [`crate::ffi::ABI_VERSION`] of the build that wrote it |
//! | 8 | [`crate::sim::state_hash`] of the world as saved |
//! | rest | the world |
//!
//! `bool` and `u8` take one byte, `u32` four, `u64` and `f64` eight (`f64` as its bits, so every
//! value comes back bit for bit). A `Vec` is its length as a `u64` and then its items; an
//! `Option` a `0` or a `1` and then the value; an array its items; a tuple its parts in order; the
//! free-slot heaps their slots in ascending order.
//!
//! **Every field is listed.** Each struct's codec is made by [`codec!`], which takes the struct
//! apart and puts it together with no `..`, so a field added to a struct and not added to its list
//! here stops the crate from compiling. The few fields not written are named in the list's `skip`
//! part with the value a loaded world gets and why. Nothing else is left out: warm starts, sleep
//! and park timers, latches, break groups, the deform grid and its patch, the planet, the step
//! counter, the last step's events and the debugging numbers all come back as they were, so a
//! loaded world steps on to exactly the hashes the unbroken run gives.
//!
//! **Versions.** A save is read only by a build of the same ABI. Any other is refused with a
//! message that names both ABI numbers; the version table in `docs/research/consumer-api.md` maps
//! them to package versions. A save also carries its state hash, and a load that does not give the
//! same hash is refused, so a damaged file cannot come back as a different world.

use crate::aero::{Air, Elements};
use crate::fire::{FireSpec, Fires};
use crate::heat::{Heat, HeatMaterial};
use crate::solid::{Hull as SolidHull, Shape};
use crate::solid_contact::{Side, SolidContact, Solids};
use crate::stream::Stream;
use crate::weather::{BlastWind, Breeze, Thermal, Vortex, Weather};
use crate::blast::{Blast, Front, Hit};
use crate::ground_wave::GroundWave;
use crate::explode::Explosives;
use crate::body::SpinForm;
use crate::collide::{Collide, CraftPair, SearchStats};
use crate::crater::Craters;
use crate::estimate::Estimate;
use crate::fuel::Fuel;
use crate::chute::Chutes;
use crate::event::Event;
use crate::hooks::{Hooks, Impact, Splash};
use crate::hull::Hull;
use crate::maths::{Quat, Sym3};
use crate::pack::Pack;
use crate::park::Park;
use crate::planet::Planet;
use crate::pool::Passage;
use crate::planet_ground::{PlanetGround, PlanetPatch};
use crate::real::Vec3;
use crate::sleep::{Sleep, SwitchCheck};
use crate::whole::Whole;
use crate::surface_load::{Erosion, ErosionRow, SurfaceLoad, SurfaceLoads};
use crate::teleport::{Staged, Teleport};
use crate::terrain::{DeformGrid, Terrain};
use crate::vessel::Vessel;
use crate::water::{Water, Wave};
use crate::character::CharSpec;
use crate::wheel::WheelSpec;
use crate::world::World;
use std::cmp::Reverse;
use std::collections::BinaryHeap;

/// The first four bytes of every save.
pub const SAVE_MAGIC: [u8; 4] = *b"RCWS";

/// The layout of the header. Changes only if the header does; the body's layout follows the ABI.
pub const SAVE_FORMAT: u32 = 1;

/// Header bytes before the world.
pub const SAVE_HEADER_BYTES: usize = 20;

/// Reads a save front to back.
pub struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        if self.bytes.len() - self.at < n {
            return Err(format!("save ends early at byte {} (wanted {} more)", self.at, n));
        }
        let s = &self.bytes[self.at..self.at + n];
        self.at += n;
        Ok(s)
    }

    fn left(&self) -> usize {
        self.bytes.len() - self.at
    }
}

/// A value that writes itself into a save and reads itself back.
pub trait Codec: Sized {
    fn put(&self, out: &mut Vec<u8>);
    fn get(r: &mut Reader) -> Result<Self, String>;
}

macro_rules! codec_num {
    ($($t:ty),*) => {$(
        impl Codec for $t {
            fn put(&self, out: &mut Vec<u8>) {
                out.extend_from_slice(&self.to_le_bytes());
            }
            fn get(r: &mut Reader) -> Result<Self, String> {
                Ok(<$t>::from_le_bytes(r.take(std::mem::size_of::<$t>())?.try_into().unwrap()))
            }
        }
    )*};
}
codec_num!(u8, u32, u64, f64);

impl Codec for bool {
    fn put(&self, out: &mut Vec<u8>) {
        out.push(*self as u8);
    }
    fn get(r: &mut Reader) -> Result<Self, String> {
        match r.take(1)?[0] {
            0 => Ok(false),
            1 => Ok(true),
            b => Err(format!("byte {} is {b}, not a bool", r.at - 1)),
        }
    }
}

impl<T: Codec> Codec for Vec<T> {
    fn put(&self, out: &mut Vec<u8>) {
        (self.len() as u64).put(out);
        for x in self {
            x.put(out);
        }
    }
    fn get(r: &mut Reader) -> Result<Self, String> {
        let n = u64::get(r)?;
        // Every item takes at least one byte, so a longer list than bytes left is damage; the
        // check also keeps a bad length from asking for a huge allocation.
        if n > r.left() as u64 {
            return Err(format!("list of {n} items at byte {} is longer than the save", r.at - 8));
        }
        let mut v = Vec::with_capacity(n as usize);
        for _ in 0..n {
            v.push(T::get(r)?);
        }
        Ok(v)
    }
}

impl<T: Codec> Codec for Option<T> {
    fn put(&self, out: &mut Vec<u8>) {
        match self {
            None => out.push(0),
            Some(x) => {
                out.push(1);
                x.put(out);
            }
        }
    }
    fn get(r: &mut Reader) -> Result<Self, String> {
        Ok(if bool::get(r)? { Some(T::get(r)?) } else { None })
    }
}

impl<T: Codec, const N: usize> Codec for [T; N] {
    fn put(&self, out: &mut Vec<u8>) {
        for x in self {
            x.put(out);
        }
    }
    fn get(r: &mut Reader) -> Result<Self, String> {
        let mut v = Vec::with_capacity(N);
        for _ in 0..N {
            v.push(T::get(r)?);
        }
        Ok(v.try_into().unwrap_or_else(|_| unreachable!()))
    }
}

macro_rules! codec_tuple {
    ($($n:ident: $i:tt),*) => {
        impl<$($n: Codec),*> Codec for ($($n,)*) {
            fn put(&self, out: &mut Vec<u8>) {
                $(self.$i.put(out);)*
            }
            fn get(r: &mut Reader) -> Result<Self, String> {
                Ok(($($n::get(r)?,)*))
            }
        }
    };
}
codec_tuple!(A: 0, B: 1);
codec_tuple!(A: 0, B: 1, C: 2, D: 3);

/// A free-slot heap: its slots ascending. Rebuilt, it hands out the same slots in the same order.
impl Codec for BinaryHeap<Reverse<u32>> {
    fn put(&self, out: &mut Vec<u8>) {
        let mut v: Vec<u32> = self.iter().map(|r| r.0).collect();
        v.sort_unstable();
        v.put(out);
    }
    fn get(r: &mut Reader) -> Result<Self, String> {
        Ok(Vec::<u32>::get(r)?.into_iter().map(Reverse).collect())
    }
}

impl Codec for SpinForm {
    fn put(&self, out: &mut Vec<u8>) {
        out.push(match self {
            SpinForm::Explicit => 0,
            SpinForm::Implicit => 1,
            SpinForm::Midpoint => 2,
        });
    }
    fn get(r: &mut Reader) -> Result<Self, String> {
        match r.take(1)?[0] {
            0 => Ok(SpinForm::Explicit),
            1 => Ok(SpinForm::Implicit),
            2 => Ok(SpinForm::Midpoint),
            b => Err(format!("byte {} is {b}, not a spin form", r.at - 1)),
        }
    }
}

/// A struct's codec from its full field list. The `let` with no `..` and the struct literal fail
/// to compile if a field is missing from the list, so no field can be left out by accident.
macro_rules! codec {
    ($ty:ident { $($f:ident),* $(,)? } $(skip { $($s:ident = $e:expr),* $(,)? })?) => {
        impl Codec for $ty {
            fn put(&self, out: &mut Vec<u8>) {
                let $ty { $($f,)* $($($s: _,)*)? } = self;
                $($f.put(out);)*
            }
            fn get(r: &mut Reader) -> Result<Self, String> {
                $(let $f = Codec::get(r)?;)*
                Ok($ty { $($f,)* $($($s: $e,)*)? })
            }
        }
    };
}

codec!(Vec3 { x, y, z });
codec!(Quat { w, x, y, z });
codec!(Sym3 { xx, yy, zz, xy, xz, yz });
codec!(Event { kind, index, step, value });
codec!(WheelSpec { radius, patch, crr, grip_long, grip_lat });
codec!(CharSpec {
    node, gen, foot_first, foot_count, hip, cap_twist, cap_hover, cap_push, tilt_limit, heading,
    speed, dial, up_local, fwd_local, state, cap_steps, timer, leg_count, leg_hip, leg_knee, leg_ankle, leg_offset,
    gait_hip, gait_knee, gait_stride, gait_cap, gait_rate, phase, stuck_t, stuck_x, stuck_on, level_ground, air_cap, landing_speed, hurt_speed, fall_peak, landing_hold,
    seat_state, seat_node, seat_ref, seat_beam, seat_limit, seat_vel,
});
codec!(SwitchCheck { kind, momentum_before, spin_before, energy_before, momentum_after, spin_after, energy_after });
codec!(Estimate {
    on, prev_vel, ext_force, contact, damp_dv, mean_lambda, seam_force, seam_moment, seam_centre,
    seam_ratio, seam_measured, seam_measured_force, seg_ratio,
});
codec!(Sleep {
    on, ever, primed, asleep, live_steps, quiet_steps, damp_left, ratio, ref_measured,
    ref_estimate, settle_left, throttle, near, pushed, flying, flight_ever, flight_rest, air_rest, wet, afloat, checks,
} skip { planes = crate::sleep::PlaneMemo::default(), air = Vec::new(), coasting = Vec::new() });
codec!(Whole { on, kept, speed, force, load } skip { closing = Vec::new() });
codec!(Park { on, ever, still, last, loose_settle, loose_nudge, pending, wake_all } skip { rest = Vec::new(), loose = Vec::new(), crossings = None, air_index = None, groups = Vec::new(), active = Vec::new(), left_out = Vec::new() });
codec!(Pack { ever, list });
codec!(Vessel { ever, of, seg, torn, next, pending, checks });
codec!(Air { ever, rho0, scale_height, wind, sound_speed });
codec!(Breeze { east, north, shear, gust, seed, origin });
codec!(Thermal { base, extent, rise });
codec!(Vortex { base, radius, speed, east, north, start });
codec!(Weather { breeze, thermal, vortex });
codec!(Stream { thruster, radius, reach, own_first, own_count });
codec!(SolidHull { points, normals, planes, start, corners, edges });
codec!(Shape { segment, kind, size, hull, mass, inertia, offset, rot, vel, omega, reach, parked, still, anchor, anchor_rot });
codec!(Side { n0, n1, at });
codec!(SolidContact { high, low, normal, off, soil, mu, key, push, rub });
codec!(Solids { contacts } skip { force = Vec::new(), blast = Vec::new() });
codec!(HeatMaterial { conductivity, flags, strength });
codec!(Heat {
    ever, on, air, sky, exchange, emissivity, water, materials, temp, capacity, soak, area, power, material,
    conductance, share, give, hot, is_hot, wake,
} skip {
    // Read off the beams again at the next tick.
    first = Vec::new(),
    beams = Vec::new(),
    stale = true,
    joules = Vec::new(),
    is_touched = Vec::new(),
});
codec!(FireSpec {
    leak_speed, spark_speed, leak_rate, heat, ignition, cook_off, own_oxidiser, reach, rise, specific_heat, cook_mix,
});
codec!(Fires { ever, spec, leak, lit, sparked, lost, burned, full });
codec!(Elements { kind, node_start, node_count, frame, frame_gen, coef, deflection, node, node_gen, weight });
codec!(Planet { centre, mu, radius, sea_radius, r_min });
codec!(PlanetPatch { face, u0, v0, du, heights, removed, compaction, pending });
codec!(PlanetGround {
    friction, n, heights, cell_material, surf_stiffness, surf_damping, surf_friction,
    surf_bearing, surf_max_depth, surface_ever, patch, meshes,
} skip { volume = None });
codec!(Wave { dx, dz, k, omega, amp, q, period });
codec!(Water { ever, level, density, count, waves });
codec!(Passage { from, to, a, b, gen_a, gen_b, along, area });
codec!(Hull { a, b, c, gen, compartment, volume, edge, edge_gen, opened, flooded, crack, passages });
codec!(CraftPair { kind, a, b, gap, margin, pa, pb, rest, side });
codec!(SearchStats { features, vessel_pairs, coarse_pairs, kept, candidates, pairs, self_pairs, self_filtered });
codec!(Collide {
    ever, node, beam, shape_a, shape_b, shape_radius, shape_vessel, cell_size, ids_stale, pairs,
    stats, contact, touching, ghosts, part, self_mode, rest_kind, rest_a, rest_b, rest_m0,
    rest_joint, rest_new, torn, active, act_pending, fold_nodes, fold_rest, fold_joint, driven,
    fold_min_cos, rest_cross_known, rest_cross_any, side,
} skip { memo = Default::default() });
codec!(Staged { shift, rot, q });
codec!(Teleport { ever, staged, moved, events });
codec!(Impact { vessel_a, vessel_b, node_a, node_b, material, contacts, impulse, speed, point });
codec!(Splash { vessel, node, nodes, entering, speed, point });
codec!(Hooks { impact_speed, impact_impulse, splash_speed, impacts, splashes, overflow, wet });
codec!(DeformGrid { x0, z0, heights, removed, compaction, pending });
codec!(Terrain {
    nx, nz, x0, z0, cell, friction, heights, cell_material, surf_stiffness, surf_damping,
    surf_friction, surf_bearing, surf_max_depth, surface_ever, grid,
} skip { volume = None });
codec!(Hit { id, arrive, duration, taken, first, count });
codec!(Front { centre, yield_kg, radius, reach, vessel, start, nodes, surfaces, beams, gives, shapes, shape_gives, reached, clipped, total, size });
codec!(Blast { fronts, last, wake } skip {
    // The fronts starting this step, for the ground pass: empty between steps.
    craters = Vec::new(),
});
codec!(Explosives { ever, tagged, tnt, rupture_speed, mix_lo, mix_hi, skin, rupture_share, gone, pending_tank, pending_speed, pending_mix } skip {
    // The node-to-tank lookup: rebuilt on first use.
    node_tank = Vec::new(),
    node_place = Vec::new(),
    built_for = None,
});
codec!(Fuel { capacity, fuel, nodes, node_gen, share, base, feed_thruster, feed_flow, feed_tanks, body_refreshes, staged });
codec!(Chutes { plate, first, canopy, lines, packed, tie, open, target, per_step, deploys, pending });
codec!(SurfaceLoad { centre, force, radius_mm });
codec!(Erosion { loose, density, scour, rate, kappa });
codec!(Craters { radius, depth, dig, density });
codec!(ErosionRow { tile_i, tile_j, material, vertices, mass, volume, point, throw });
codec!(SurfaceLoads { ever, list, changed, erosion, craters, rows } skip {
    sunk = Vec::new(),
    // Per-vertex sums, all zero between steps.
    sum_p = Vec::new(),
    sum_pr = Vec::new(),
    sum_t = Vec::new(),
    tau = Vec::new(),
    touched = Vec::new(),
    mat = Vec::new(),
    base = Vec::new(),
    foot = Vec::new(),
    cut = Vec::new(),
    w_p = Vec::new(),
    w_pr = Vec::new(),
    w_t = Vec::new(),
    w_tau = Vec::new(),
    wide = false,
    bound = 0,
});
codec!(GroundWave {
    kind, seed, origin, peak_speed, radius, duration, start_step,
});
codec!(BlastWind {
    origin, start_step, radius, outward_speed, outward_duration,
    inward_speed, rise_speed, column_radius, recovery_duration,
});
codec!(World {
    pos, vel, inv_mass, radius, force, env_force, node_flags, node_gen,
    beam_a, beam_b, rest, rest0, compliance, damping, yield_strain, break_strain, beam_flags,
    last_lambda, beam_group, group_share, group_beams, beam_gen, beam_blast_width, beam_blast_on,
    free_nodes, free_beams,
    events, step_count, max_speed, threads,
    clamped_nodes, self_impulse, aero_mach_clamped, water_drag_capped, buoyancy_lead, terrain,
    thr_tail, thr_head, thr_tail_gen, thr_head_gen, thr_max, thr_throttle,
    thr_gim_ref, thr_gim_ref_gen, thr_gim_limit, thr_gim_rate, thr_gim_target, thr_gim_angle, gimbals_used,
    node_segment, seg_flags, seg_parent, seg_seam, seg_mass, seam_a, seam_b, seam_area, seam_bending,
    node_body, node_offset, struct_damp, struct_damp_on, seg_body, body_flags, body_centre, body_rot,
    body_vel, body_omega, body_mass, body_inertia, body_inv_inertia, body_prev_centre, body_prev_rot,
    max_angular_speed, spin_form,
    joint_nodes, joint_gen, joint_mode, joint_min, joint_max, joint_target, joint_rate, joint_cap,
    joint_zero, joint_angle, joint_torque, joint_peak, joint_locked, joint_lock_angle,
    joint_lock_break, joint_broken, joint_locks_used, joint_kind, joint_slide_zero,
    joint_stiffness, joint_damping, joint_spring_rest, joint_sliders_used, joint_slide_min,
    joint_slide_max, joint_spin_target, joint_spin_cap, joint_unit_break, joint_dead,
    joint_units_used, joint_pin_break, joint_pins_used, joint_hurt_force, joint_hurt_widen, joint_hurt_weak, joint_hurtable, joint_hurt, joint_hurts_used, wheel_nodes, wheel_gen, wheel_spec, chars, characters_used, seats_used, assist_work, seg_triggered,
    est, sleep, whole, park, pack, vessel, air, weather, streams, shapes, solids, heat, planet, planet_ever, planet_ground, planet_ground_ever, water,
    hull, aero_el, collide, aero_force, aero_flow, water_wet, teleport, hooks, fuel, chutes, loads, blast, explode, fire,
    ground_waves, blast_winds,
    debug_keep_forces, debug_force, debug_env_force,
} skip {
    // Empty between command batches.
    changes = Default::default(),
    // Engine telemetry is a local subscription, empty after loading.
    engine_burns = None,
    // A test's command tape: a loaded world starts with none, as a new one does.
    tape = None,
    // The order island tasks start in; changes no bit, so the loaded world takes the default.
    task_order = Default::default(),
    // Threads kept between steps: the loading process starts its own.
    pool = Default::default(),
    // The host supplies the rotating water surface again each step.
    cylinder_sea = None,
    // Restored by the moving-frame host alongside the previous motion.
    cylinder_air = None,
    // Restored by the regional driver before probing or editing weather.
    regions = Vec::new(),
    pressure = Vec::new(),
    weather_skip = 0,
    ground_wave_wake = Vec::new(),
    // The debug energy monitor: not state; a loaded world starts its own.
    energy_monitor = Default::default(),
});

impl World {
    /// The whole world as a save (the layout is in [`crate::save`]).
    pub fn save(&self) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&SAVE_MAGIC);
        SAVE_FORMAT.put(&mut out);
        crate::ffi::ABI_VERSION.put(&mut out);
        crate::sim::state_hash(self).put(&mut out);
        Codec::put(self, &mut out);
        // Optional tail retains ordinary saves byte for byte. Rebuild the BVH on load.
        for (tag, mesh) in [
            (0x3148534du32, self.terrain.as_ref().and_then(|t| t.volume.as_deref())),
            (0x3248534du32, self.planet_ground.as_ref().and_then(|g| g.volume.as_deref())),
        ] {
            if let Some(v) = mesh {
                tag.put(&mut out);
                let start = out.len();
                0u32.put(&mut out);
                v.encode(&mut out);
                let len = (out.len() - start - 4) as u32;
                out[start..start+4].copy_from_slice(&len.to_le_bytes());
            }
        }
        out
    }

    /// A world back from [`World::save`]'s bytes, or why not: another ABI, another header format,
    /// a short or damaged file, or one whose state hash does not come back.
    pub fn load(bytes: &[u8]) -> Result<World, String> {
        let mut r = Reader { bytes, at: 0 };
        if bytes.len() < SAVE_HEADER_BYTES || r.take(4)? != SAVE_MAGIC {
            return Err("not a world save (no RCWS header)".into());
        }
        let format = u32::get(&mut r)?;
        if format != SAVE_FORMAT {
            return Err(format!("save header format {format}; this build reads format {SAVE_FORMAT}"));
        }
        let abi = u32::get(&mut r)?;
        if abi != crate::ffi::ABI_VERSION {
            return Err(format!(
                "save written by ABI {abi}; this build is ABI {} and reads only its own saves. Load it \
                 with the package version that wrote it (see the version table in consumer-api.md)",
                crate::ffi::ABI_VERSION
            ));
        }
        let hash = u64::get(&mut r)?;
        let mut world = <World as Codec>::get(&mut r)?;
        for tag in [0x3148534du32, 0x3248534du32] {
            if !r.bytes[r.at..].starts_with(&tag.to_le_bytes()) { continue; }
            r.take(4)?;
            let n = u32::get(&mut r)? as usize;
            let mesh = crate::static_mesh::Volume::decode(r.take(n)?).ok_or("invalid terrain mesh")?;
            if tag == 0x3148534d {
                world.terrain.as_mut().ok_or("missing flat terrain")?.volume = Some(Box::new(mesh));
            } else {
                world.planet_ground.as_mut().ok_or("missing planet ground")?.volume = Some(Box::new(mesh));
            }
        }
        if r.left() != 0 {
            return Err(format!("{} bytes left over after the world", r.left()));
        }
        let got = crate::sim::state_hash(&world);
        if got != hash {
            return Err(format!("loaded world hashes {got:016x}, the save says {hash:016x}"));
        }
        Ok(world)
    }
}
