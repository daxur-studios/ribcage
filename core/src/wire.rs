//! Islands as bytes (plan 008, phase 8.11): the copy protocol between the browser's simulation
//! worker and its pool workers. WebAssembly in this build has no shared memory (no atomics on
//! stable `wasm32-unknown-unknown`, and `SharedArrayBuffer` needs cross-origin isolation headers
//! the pages do not send), so an island task travels to a pool worker as a copy and its result
//! comes back as one (ER 008, 8.1).
//!
//! A **task** is the settings the solve reads plus the whole prepared island
//! ([`crate::task::prepare_island`] has already found its ground contacts, so the pool worker
//! never needs the terrain). A **reply** is the solve's report plus only the island fields the
//! solve writes; the simulation worker writes them over its own copy of the island and merges as
//! [`crate::sim::finish_step`] always does. The native test `reply_carries_every_written_field`
//! proves the reply list complete: a full pack of an island solved in place equals, byte for byte,
//! a full pack of the same island solved from a copy and unpacked.
//!
//! Layout: little-endian throughout, a magic word and a version, then each field in a fixed order:
//! a list is a `u32` count then its items, a fixed array its items. Floats travel as their bits,
//! so a copy changes no bit.

use crate::body::SpinForm;
use crate::event::Event;
use crate::island::Island;
use crate::joint::JointSpec;
use crate::maths::{Quat, Sym3};
use crate::real::{Real, Vec3};
use crate::solver::SubstepRule;
use crate::task::{solve_prepared, IslandOut, Substeps};

/// First word of a task packet ("RCT1").
pub const TASK_MAGIC: u32 = 0x3154_4352;
/// First word of a reply packet ("RCR1").
pub const REPLY_MAGIC: u32 = 0x3152_4352;

/// Why a packet could not be read. Every one is a bug in the host, never a property of a scene.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WireError {
    BadMagic,
    Short,
    BadValue,
    /// A reply's list length is not the island's.
    Mismatch,
    Trailing,
}

/// A byte writer.
#[derive(Default)]
pub struct Out {
    pub bytes: Vec<u8>,
}

/// A byte reader.
pub struct In<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> In<'a> {
    pub fn new(bytes: &'a [u8]) -> In<'a> {
        In { bytes, at: 0 }
    }
    fn take(&mut self, n: usize) -> Result<&'a [u8], WireError> {
        let end = self.at.checked_add(n).ok_or(WireError::Short)?;
        let s = self.bytes.get(self.at..end).ok_or(WireError::Short)?;
        self.at = end;
        Ok(s)
    }
    fn done(&self) -> Result<(), WireError> {
        if self.at == self.bytes.len() {
            Ok(())
        } else {
            Err(WireError::Trailing)
        }
    }
}

/// One item type that travels.
trait Wire: Sized {
    fn put(&self, o: &mut Out);
    fn get(i: &mut In) -> Result<Self, WireError>;
}

impl Wire for u8 {
    fn put(&self, o: &mut Out) {
        o.bytes.push(*self);
    }
    fn get(i: &mut In) -> Result<u8, WireError> {
        Ok(i.take(1)?[0])
    }
}

impl Wire for u32 {
    fn put(&self, o: &mut Out) {
        o.bytes.extend_from_slice(&self.to_le_bytes());
    }
    fn get(i: &mut In) -> Result<u32, WireError> {
        Ok(u32::from_le_bytes(i.take(4)?.try_into().unwrap()))
    }
}

impl Wire for u64 {
    fn put(&self, o: &mut Out) {
        o.bytes.extend_from_slice(&self.to_le_bytes());
    }
    fn get(i: &mut In) -> Result<u64, WireError> {
        Ok(u64::from_le_bytes(i.take(8)?.try_into().unwrap()))
    }
}

impl Wire for Real {
    fn put(&self, o: &mut Out) {
        o.bytes.extend_from_slice(&self.to_bits().to_le_bytes());
    }
    fn get(i: &mut In) -> Result<Real, WireError> {
        Ok(Real::from_bits(u64::get(i)?))
    }
}

impl Wire for bool {
    fn put(&self, o: &mut Out) {
        o.bytes.push(*self as u8);
    }
    fn get(i: &mut In) -> Result<bool, WireError> {
        match u8::get(i)? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(WireError::BadValue),
        }
    }
}

impl Wire for Vec3 {
    fn put(&self, o: &mut Out) {
        self.x.put(o);
        self.y.put(o);
        self.z.put(o);
    }
    fn get(i: &mut In) -> Result<Vec3, WireError> {
        Ok(Vec3 { x: Real::get(i)?, y: Real::get(i)?, z: Real::get(i)? })
    }
}

impl Wire for Quat {
    fn put(&self, o: &mut Out) {
        self.w.put(o);
        self.x.put(o);
        self.y.put(o);
        self.z.put(o);
    }
    fn get(i: &mut In) -> Result<Quat, WireError> {
        Ok(Quat { w: Real::get(i)?, x: Real::get(i)?, y: Real::get(i)?, z: Real::get(i)? })
    }
}

impl Wire for Sym3 {
    fn put(&self, o: &mut Out) {
        for v in [self.xx, self.yy, self.zz, self.xy, self.xz, self.yz] {
            v.put(o);
        }
    }
    fn get(i: &mut In) -> Result<Sym3, WireError> {
        Ok(Sym3 {
            xx: Real::get(i)?,
            yy: Real::get(i)?,
            zz: Real::get(i)?,
            xy: Real::get(i)?,
            xz: Real::get(i)?,
            yz: Real::get(i)?,
        })
    }
}

impl Wire for JointSpec {
    fn put(&self, o: &mut Out) {
        self.mode.put(o);
        for v in [self.min, self.max, self.target, self.rate, self.cap, self.zero] {
            v.put(o);
        }
        self.locked.put(o);
        self.lock_angle.put(o);
        self.lock_break.put(o);
        self.kind.put(o);
        for v in [self.slide_zero, self.stiffness, self.damping, self.spring_rest] {
            v.put(o);
        }
        for v in [self.slide_min, self.slide_max, self.spin_target, self.spin_cap, self.unit_break] {
            v.put(o);
        }
        self.dead.put(o);
        self.pin_break.put(o);
        self.hurtable.put(o);
        self.hurt_force.put(o);
        self.hurt_widen.put(o);
        self.hurt_weak.put(o);
        self.hurt.put(o);
    }
    fn get(i: &mut In) -> Result<JointSpec, WireError> {
        Ok(JointSpec {
            mode: u32::get(i)?,
            min: Real::get(i)?,
            max: Real::get(i)?,
            target: Real::get(i)?,
            rate: Real::get(i)?,
            cap: Real::get(i)?,
            zero: Real::get(i)?,
            locked: bool::get(i)?,
            lock_angle: Real::get(i)?,
            lock_break: Real::get(i)?,
            kind: u32::get(i)?,
            slide_zero: Real::get(i)?,
            stiffness: Real::get(i)?,
            damping: Real::get(i)?,
            spring_rest: Real::get(i)?,
            slide_min: Real::get(i)?,
            slide_max: Real::get(i)?,
            spin_target: Real::get(i)?,
            spin_cap: Real::get(i)?,
            unit_break: Real::get(i)?,
            dead: bool::get(i)?,
            pin_break: Real::get(i)?,
            hurtable: bool::get(i)?,
            hurt_force: Real::get(i)?,
            hurt_widen: Real::get(i)?,
            hurt_weak: Real::get(i)?,
            hurt: bool::get(i)?,
        })
    }
}

impl Wire for (u32, u32, Real) {
    fn put(&self, o: &mut Out) {
        self.0.put(o);
        self.1.put(o);
        self.2.put(o);
    }
    fn get(i: &mut In) -> Result<(u32, u32, Real), WireError> {
        Ok((u32::get(i)?, u32::get(i)?, Real::get(i)?))
    }
}

impl Wire for crate::solid_contact::SolidContact {
    fn put(&self, o: &mut Out) {
        for s in [&self.high, &self.low] {
            s.n0.put(o);
            s.n1.put(o);
            s.at.put(o);
        }
        self.normal.put(o);
        self.off.put(o);
        self.soil.put(o);
        self.mu.put(o);
        for x in self.key {
            x.put(o);
        }
        self.push.put(o);
        self.rub.put(o);
    }
    fn get(i: &mut In) -> Result<crate::solid_contact::SolidContact, WireError> {
        let mut side = || -> Result<crate::solid_contact::Side, WireError> {
            Ok(crate::solid_contact::Side { n0: u32::get(i)?, n1: u32::get(i)?, at: Vec3::get(i)? })
        };
        let (high, low) = (side()?, side()?);
        Ok(crate::solid_contact::SolidContact {
            high,
            low,
            normal: Vec3::get(i)?,
            off: Real::get(i)?,
            soil: u32::get(i)?,
            mu: Real::get(i)?,
            key: [u32::get(i)?, u32::get(i)?, u32::get(i)?],
            push: Real::get(i)?,
            rub: Vec3::get(i)?,
        })
    }
}

impl Wire for [u32; 6] {
    fn put(&self, o: &mut Out) {
        for v in self {
            v.put(o);
        }
    }
    fn get(i: &mut In) -> Result<[u32; 6], WireError> {
        let mut a = [0u32; 6];
        for v in a.iter_mut() {
            *v = u32::get(i)?;
        }
        Ok(a)
    }
}

impl Wire for [u32; 2] {
    fn put(&self, o: &mut Out) {
        for v in self {
            v.put(o);
        }
    }
    fn get(i: &mut In) -> Result<[u32; 2], WireError> {
        Ok([u32::get(i)?, u32::get(i)?])
    }
}

impl Wire for crate::wheel::WheelSpec {
    fn put(&self, o: &mut Out) {
        for v in [self.radius, self.patch, self.crr, self.grip_long, self.grip_lat] {
            v.put(o);
        }
    }
    fn get(i: &mut In) -> Result<crate::wheel::WheelSpec, WireError> {
        Ok(crate::wheel::WheelSpec {
            radius: Real::get(i)?,
            patch: Real::get(i)?,
            crr: Real::get(i)?,
            grip_long: Real::get(i)?,
            grip_lat: Real::get(i)?,
        })
    }
}

impl Wire for crate::character::CharSpec {
    fn put(&self, o: &mut Out) {
        for v in [self.node, self.gen, self.foot_first, self.foot_count] {
            v.put(o);
        }
        for v in [self.hip, self.cap_twist, self.cap_hover, self.cap_push, self.tilt_limit] {
            v.put(o);
        }
        self.heading.put(o);
        self.speed.put(o);
        self.dial.put(o);
        self.up_local.put(o);
        self.fwd_local.put(o);
        self.state.put(o);
        self.cap_steps.put(o);
        self.timer.put(o);
        self.leg_count.put(o);
        for k in 0..crate::character::MAX_LEGS {
            self.leg_hip[k].put(o);
            self.leg_knee[k].put(o);
            self.leg_ankle[k].put(o);
            self.leg_offset[k].put(o);
        }
        for v in [self.gait_hip, self.gait_knee, self.gait_stride, self.gait_cap, self.gait_rate, self.phase] {
            v.put(o);
        }
        self.stuck_t.put(o);
        self.stuck_x.put(o);
        self.stuck_on.put(o);
        self.level_ground.put(o);
        self.air_cap.put(o);
        self.landing_speed.put(o);
        self.hurt_speed.put(o);
        self.fall_peak.put(o);
        self.landing_hold.put(o);
        self.seat_state.put(o);
        self.seat_node.put(o);
        for k in 0..2 {
            self.seat_ref[k].put(o);
        }
        for k in 0..6 {
            self.seat_beam[k].put(o);
        }
        self.seat_limit.put(o);
        self.seat_vel.put(o);
    }
    fn get(i: &mut In) -> Result<crate::character::CharSpec, WireError> {
        let mut c = crate::character::CharSpec {
            node: u32::get(i)?,
            gen: u32::get(i)?,
            foot_first: u32::get(i)?,
            foot_count: u32::get(i)?,
            hip: Real::get(i)?,
            cap_twist: Real::get(i)?,
            cap_hover: Real::get(i)?,
            cap_push: Real::get(i)?,
            tilt_limit: Real::get(i)?,
            heading: Vec3::get(i)?,
            speed: Real::get(i)?,
            dial: Real::get(i)?,
            up_local: Vec3::get(i)?,
            fwd_local: Vec3::get(i)?,
            state: u32::get(i)?,
            cap_steps: u32::get(i)?,
            timer: u32::get(i)?,
            ..Default::default()
        };
        c.leg_count = u32::get(i)?;
        for k in 0..crate::character::MAX_LEGS {
            c.leg_hip[k] = u32::get(i)?;
            c.leg_knee[k] = u32::get(i)?;
            c.leg_ankle[k] = u32::get(i)?;
            c.leg_offset[k] = Real::get(i)?;
        }
        c.gait_hip = Real::get(i)?;
        c.gait_knee = Real::get(i)?;
        c.gait_stride = Real::get(i)?;
        c.gait_cap = Real::get(i)?;
        c.gait_rate = Real::get(i)?;
        c.phase = Real::get(i)?;
        c.stuck_t = u32::get(i)?;
        c.stuck_x = Vec3::get(i)?;
        c.stuck_on = u32::get(i)?;
        c.level_ground = u32::get(i)?;
        c.air_cap = Real::get(i)?;
        c.landing_speed = Real::get(i)?;
        c.hurt_speed = Real::get(i)?;
        c.fall_peak = Real::get(i)?;
        c.landing_hold = u32::get(i)?;
        c.seat_state = u32::get(i)?;
        c.seat_node = u32::get(i)?;
        for k in 0..2 {
            c.seat_ref[k] = u32::get(i)?;
        }
        for k in 0..6 {
            c.seat_beam[k] = u32::get(i)?;
        }
        c.seat_limit = Real::get(i)?;
        c.seat_vel = Vec3::get(i)?;
        Ok(c)
    }
}

impl<const N: usize> Wire for [Real; N] {
    fn put(&self, o: &mut Out) {
        for v in self {
            v.put(o);
        }
    }
    fn get(i: &mut In) -> Result<[Real; N], WireError> {
        let mut a = [0.0; N];
        for v in a.iter_mut() {
            *v = Real::get(i)?;
        }
        Ok(a)
    }
}

impl Wire for SpinForm {
    fn put(&self, o: &mut Out) {
        let k: u32 = match self {
            SpinForm::Explicit => 0,
            SpinForm::Implicit => 1,
            SpinForm::Midpoint => 2,
        };
        k.put(o);
    }
    fn get(i: &mut In) -> Result<SpinForm, WireError> {
        match u32::get(i)? {
            0 => Ok(SpinForm::Explicit),
            1 => Ok(SpinForm::Implicit),
            2 => Ok(SpinForm::Midpoint),
            _ => Err(WireError::BadValue),
        }
    }
}

impl Wire for Option<crate::planet::Planet> {
    fn put(&self, o: &mut Out) {
        self.is_some().put(o);
        if let Some(p) = self {
            p.centre.put(o);
            for v in [p.mu, p.radius, p.sea_radius, p.r_min] {
                v.put(o);
            }
        }
    }
    fn get(i: &mut In) -> Result<Option<crate::planet::Planet>, WireError> {
        if !bool::get(i)? {
            return Ok(None);
        }
        Ok(Some(crate::planet::Planet {
            centre: Vec3::get(i)?,
            mu: Real::get(i)?,
            radius: Real::get(i)?,
            sea_radius: Real::get(i)?,
            r_min: Real::get(i)?,
        }))
    }
}

impl<T: Wire> Wire for Vec<T> {
    fn put(&self, o: &mut Out) {
        (self.len() as u32).put(o);
        for v in self {
            v.put(o);
        }
    }
    fn get(i: &mut In) -> Result<Vec<T>, WireError> {
        let n = u32::get(i)? as usize;
        // A count can never exceed the bytes left (every item is at least one byte).
        if n > i.bytes.len() - i.at {
            return Err(WireError::Short);
        }
        let mut v = Vec::with_capacity(n);
        for _ in 0..n {
            v.push(T::get(i)?);
        }
        Ok(v)
    }
}

/// Every field of [`Island`], in wire order. Adding a field to `Island` without adding it here
/// fails to compile (the destructuring in [`unpack_island`] names every field).
macro_rules! island_fields {
    ($m:ident) => {
        $m!(
            root, skipped, node_world, pos, vel, inv_mass, force, radius, node_body, offset,
            beam_world, beam_a, beam_b, rest, rest0, compliance, damping, yield_strain,
            break_strain, beam_flags, last_lambda, contact_node, contact_normal, contact_offset,
            contact_material, contact_jn, beam_contact, inner_a, inner_b, beam_contact_normal, beam_contact_offset,
            beam_contact_material, beam_contact_jn, mat_stiffness, mat_damping, mat_friction,
            body_world, body_centre, body_rot, body_vel, body_omega, body_mass, body_inv_mass,
            body_inertia, body_inv_inertia, body_force, body_torque, body_pred_centre,
            body_pred_rot, spin_form, max_angular_speed, planet, hold, joint_world, joint_ends, joint_spec,
            joint_angle, joint_torque, joint_peak, joint_moved, joint_broke, joint_torn, joint_hurt_now, wheel_world, wheel_ends,
            wheel_spec, wheel_contact, wheel_normal, wheel_offset, wheel_material, wheel_jn,
            contact_impulse, damp_dv, mean_lambda, craft_a, craft_b,
            craft_radius, craft_normal, craft_self, craft_jn, craft_mu, craft_recovery, solid, solid_world, node_piece, body_piece, piece_rate,
            piece_anchored, min_omega2, char_world, chars, char_work
        )
    };
}

/// The fields the solve writes, in reply order: what [`crate::island::copy_back`] and the merge
/// read back, plus the contact impulses the estimate reads.
macro_rules! reply_fields {
    ($m:ident) => {
        $m!(
            pos, vel, rest, beam_flags, last_lambda, contact_jn, beam_contact_jn, body_centre,
            body_rot, body_vel, body_omega, body_pred_centre, body_pred_rot, joint_angle,
            joint_torque, joint_peak, joint_moved, joint_broke, joint_torn, joint_hurt_now, wheel_jn, contact_impulse, damp_dv,
            mean_lambda, craft_jn, solid, chars, char_work
        )
    };
}

impl Wire for crate::island::Pressure {
    fn put(&self, o: &mut Out) {
        self.inside.put(o);
        self.outside.put(o);
        self.volume.put(o);
        (self.faces.len() as u32).put(o);
        for face in &self.faces {
            for n in face { n.put(o); }
        }
    }
    fn get(i: &mut In) -> Result<Self, WireError> {
        let (inside, outside, volume) = (Real::get(i)?, Real::get(i)?, Real::get(i)?);
        let mut faces = Vec::new();
        for _ in 0..u32::get(i)? {
            faces.push([u32::get(i)?, u32::get(i)?, u32::get(i)?]);
        }
        Ok(Self { faces, inside, outside, volume, liquid: 0.0 })
    }
}

/// Writes every field of an island.
pub fn pack_island(isl: &Island, o: &mut Out) {
    macro_rules! put_all {
        ($($f:ident),*) => { $( isl.$f.put(o); )* };
    }
    island_fields!(put_all);
    // Optional tail. Ordinary tasks retain their exact packet layout.
    if !isl.beam_t.is_empty() {
        0x3148534du32.put(o); // MSH1
        isl.beam_t.put(o);
    }
    if !isl.pressure.is_empty() {
        let wet = isl.pressure.iter().any(|p| p.liquid > 0.0);
        (if wet { 0x3252_5350u32 } else { 0x3152_5350u32 }).put(o); // PSR2 / PSR1
        isl.pressure.put(o);
        // Preserve dry packets byte for byte. One displacement per chamber.
        if wet {
            for p in &isl.pressure { p.liquid.put(o); }
        }
    }
    if !isl.contact_vel.is_empty() || !isl.beam_contact_vel.is_empty() {
        0x3156_5747u32.put(o); // GWV1
        isl.contact_vel.put(o);
        isl.beam_contact_vel.put(o);
    }
    if !isl.wheel_vel.is_empty() {
        0x3256_5747u32.put(o); // GWV2
        isl.wheel_vel.put(o);
    }
}

/// Reads an island written by [`pack_island`].
pub fn unpack_island(i: &mut In) -> Result<Island, WireError> {
    macro_rules! get_all {
        ($($f:ident),*) => {{
            $( let $f = Wire::get(i)?; )*
            let mut beam_t = Vec::new();
            let mut pressure = Vec::new();
            let mut contact_vel = Vec::new();
            let mut beam_contact_vel = Vec::new();
            let mut wheel_vel = Vec::new();
            while i.done().is_err() {
                let tag = u32::get(i)?;
                match tag {
                    0x3152_5350 | 0x3252_5350 => {
                        let mut chambers: Vec<crate::island::Pressure> = Wire::get(i)?;
                        if tag == 0x3252_5350 {
                            for p in &mut chambers { p.liquid = Real::get(i)?; }
                        }
                        pressure = chambers;
                    }
                    0x3148534d => beam_t = Wire::get(i)?,
                    0x3156_5747 => {
                        contact_vel = Wire::get(i)?;
                        beam_contact_vel = Wire::get(i)?;
                    }
                    0x3256_5747 => {
                        wheel_vel = Wire::get(i)?;
                    }
                    _ => return Err(WireError::Trailing),
                }
            }
            Island { beam_t, pressure, contact_vel, beam_contact_vel, wheel_vel, $( $f ),* }
        }};
    }
    let island = island_fields!(get_all);
    if !island.beam_t.is_empty() && (island.beam_t.len() != island.beam_contact.len()
        || island.beam_t.iter().any(|t| !(0.0..=1.0).contains(t))) {
        return Err(WireError::BadValue);
    }
    if !island.wheel_vel.is_empty() && island.wheel_vel.len() != island.wheel_contact.len() {
        return Err(WireError::BadValue);
    }
    for p in &island.pressure {
        if !p.liquid.is_finite() || p.liquid < 0.0 || (p.volume > 0.0 && p.liquid >= p.volume) {
            return Err(WireError::BadValue);
        }
        if p.faces.is_empty() || p.faces.iter().flatten().any(|&n| n as usize >= island.pos.len()) {
            return Err(WireError::BadValue);
        }
    }
    Ok(island)
}

fn put_substeps(s: Substeps, o: &mut Out) {
    match s {
        Substeps::Rule(rule) => {
            0u32.put(o);
            rule.c.put(o);
            rule.max.put(o);
        }
        Substeps::Fixed(n) => {
            1u32.put(o);
            (0.0 as Real).put(o);
            n.put(o);
        }
    }
}

fn get_substeps(i: &mut In) -> Result<Substeps, WireError> {
    let kind = u32::get(i)?;
    let c = Real::get(i)?;
    let n = u32::get(i)?;
    match kind {
        0 => Ok(Substeps::Rule(SubstepRule { c, max: n })),
        1 => Ok(Substeps::Fixed(n)),
        _ => Err(WireError::BadValue),
    }
}

/// A task packet: the solve's settings and the whole prepared island.
pub fn pack_task(isl: &Island, max_speed: Real, substeps: Substeps, o: &mut Out) {
    o.bytes.clear();
    TASK_MAGIC.put(o);
    max_speed.put(o);
    put_substeps(substeps, o);
    pack_island(isl, o);
}

/// Runs a task packet: unpacks the island, solves it ([`solve_prepared`]) and writes the reply.
/// What a pool worker does; it needs no world and no terrain.
pub fn run_task(task: &[u8], reply: &mut Out) -> Result<(), WireError> {
    let mut i = In::new(task);
    if u32::get(&mut i)? != TASK_MAGIC {
        return Err(WireError::BadMagic);
    }
    let max_speed = Real::get(&mut i)?;
    let substeps = get_substeps(&mut i)?;
    let mut isl = unpack_island(&mut i)?;
    i.done()?;
    let out = solve_prepared(&mut isl, max_speed, substeps);
    pack_reply(&isl, &out, reply);
    Ok(())
}

/// A reply packet: the solve's report and the fields it wrote.
pub fn pack_reply(isl: &Island, out: &IslandOut, o: &mut Out) {
    o.bytes.clear();
    REPLY_MAGIC.put(o);
    (out.events.len() as u32).put(o);
    for e in &out.events {
        e.kind.put(o);
        e.index.put(o);
        e.step.put(o);
        e.value.put(o);
    }
    out.clamped.put(o);
    out.self_impulse.put(o);
    out.frozen.put(o);
    out.substeps.put(o);
    macro_rules! put_all {
        ($($f:ident),*) => { $( isl.$f.put(o); )* };
    }
    reply_fields!(put_all);
}

/// Reads a reply into the island it was made from: the written fields replace the island's own
/// (each list must keep its length), and the report comes back as an [`IslandOut`] without stamps
/// (the simulation worker makes those, as it holds the terrain).
pub fn unpack_reply(reply: &[u8], isl: &mut Island) -> Result<IslandOut, WireError> {
    let mut i = In::new(reply);
    if u32::get(&mut i)? != REPLY_MAGIC {
        return Err(WireError::BadMagic);
    }
    let n = u32::get(&mut i)? as usize;
    if n > reply.len() {
        return Err(WireError::Short);
    }
    let mut events = Vec::with_capacity(n);
    for _ in 0..n {
        events.push(Event {
            kind: u32::get(&mut i)?,
            index: u32::get(&mut i)?,
            step: u64::get(&mut i)?,
            value: Real::get(&mut i)?,
        });
    }
    let clamped = u32::get(&mut i)?;
    let self_impulse = Real::get(&mut i)?;
    let frozen = bool::get(&mut i)?;
    let substeps = u32::get(&mut i)?;
    macro_rules! get_all {
        ($($f:ident),*) => {
            $(
                isl.$f = Wire::get(&mut i)?;
            )*
        };
    }
    reply_fields!(get_all);
    i.done()?;
    if !reply_fits(isl) {
        return Err(WireError::Mismatch);
    }
    Ok(IslandOut {
        solved: true,
        events,
        clamped,
        self_impulse,
        frozen,
        substeps,
        contacts: isl.contact_node.len() as u32,
        beam_contacts: isl.beam_contact.len() as u32,
        stamps: Vec::new(),
    })
}

/// Every list a reply wrote has the length the island's own lists give it.
fn reply_fits(isl: &Island) -> bool {
    let (n, b, bodies, joints) = (isl.node_world.len(), isl.beam_world.len(), isl.body_world.len(), isl.joint_world.len());
    [isl.pos.len(), isl.vel.len()].iter().all(|&l| l == n)
        && (isl.contact_impulse.is_empty() || isl.contact_impulse.len() == n)
        && (isl.damp_dv.is_empty() || isl.damp_dv.len() == n)
        && (isl.mean_lambda.is_empty() || isl.mean_lambda.len() == b)
        && [isl.rest.len(), isl.beam_flags.len(), isl.last_lambda.len()].iter().all(|&l| l == b)
        && isl.contact_jn.len() == isl.contact_node.len()
        && isl.beam_contact_jn.len() == isl.beam_contact.len()
        && isl.wheel_jn.len() == isl.wheel_contact.len()
        && isl.craft_jn.len() == isl.craft_a.len()
        && isl.solid.len() == isl.solid_world.len()
        && isl.chars.len() == isl.char_world.len()
        && [isl.body_centre.len(), isl.body_rot.len(), isl.body_vel.len(), isl.body_omega.len()]
            .iter()
            .chain(&[isl.body_pred_centre.len(), isl.body_pred_rot.len()])
            .all(|&l| l == bodies)
        && [isl.joint_angle.len(), isl.joint_torque.len(), isl.joint_peak.len(), isl.joint_moved.len(), isl.joint_broke.len(), isl.joint_torn.len(), isl.joint_hurt_now.len()]
            .iter()
            .all(|&l| l == joints)
}
