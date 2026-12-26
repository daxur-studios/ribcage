//! Air (plan 006): the world's air settings, the aero elements and the pass that turns them into force.
//!
//! Phase 6.1 added the settings and the density function. Phase 6.2 adds the aero **elements** (flat
//! arrays on [`Elements`], layout rule 3), the commands that build them, the body-station formula
//! as a pure function ([`station_force`]) and the pass ([`apply_aero`]) that evaluates every element
//! once per step and pushes the result onto its nodes through [`World::add_env_force`] (rule 7, the
//! environment door). Settings and elements enter the state hash only once they exist, so a world
//! that never sent an air or element command hashes as before.
//!
//! Density is `ρ0 · exp(-y / H)` with the core's own [`crate::maths::exp`] (a library `exp` differs
//! between platforms). Gravity stays flat. Only add, subtract, multiply, divide and square root
//! appear here; the transcendentals are the core's own.
//!
//! **Station axis and flow.** `x̂` runs tail to nose; `u = wind - v` is the air velocity the element
//! sees; `ua = u·x̂`. A craft flying nose first has `ua < 0`. The axial terms use the axial dynamic
//! pressure `½ ρ ua²` (full `q` at zero angle of attack, nothing at 90°), the normal terms the full
//! `q`. The reference area of the plan's `C_N` cancels (`q A_ref C_N` is `q (A_b sin 2α cos(α/2) +
//! η C_dc A_p sin² α)`), so no reference area is stored.

use crate::maths::{atan2, cos, exp, sin, PI};
use crate::real::{Real, Vec3};
use crate::world::World;

/// Sea-level air density in kg/m³ ([`Air::default`]).
pub const DEFAULT_RHO0: Real = 1.225;
/// Density scale height in metres ([`Air::default`]); zero means constant density.
pub const DEFAULT_SCALE_HEIGHT: Real = 8500.0;
/// Speed of sound in m/s ([`Air::default`]).
pub const DEFAULT_SOUND_SPEED: Real = 340.0;

/// The air the world sits in. Read by [`apply_aero`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Air {
    /// `CMD_SET_AIR` has run at least once: the settings are hashed from then.
    pub ever: bool,
    /// Sea-level density, kg/m³ (zero or more).
    pub rho0: Real,
    /// Scale height, metres (zero or more); zero means constant density `rho0`.
    pub scale_height: Real,
    /// Wind velocity, m/s.
    pub wind: Vec3,
    /// Speed of sound, m/s (above zero).
    pub sound_speed: Real,
}

impl Default for Air {
    fn default() -> Air {
        Air {
            ever: false,
            rho0: DEFAULT_RHO0,
            scale_height: DEFAULT_SCALE_HEIGHT,
            wind: Vec3::ZERO,
            sound_speed: DEFAULT_SOUND_SPEED,
        }
    }
}

impl Air {
    /// Air density at height `y` metres: `rho0 · exp(-y / H)`, or `rho0` when `H` is zero.
    pub fn density(&self, y: Real) -> Real {
        if self.scale_height == 0.0 {
            self.rho0
        } else {
            self.rho0 * exp(-y / self.scale_height)
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Elements (phase 6.2)
// ---------------------------------------------------------------------------------------------

/// Element kind: body station (axial drag, slender-body lift, crossflow drag, base pressure).
/// Coefficients: `[A_front, C_A, A_base, A_plan, C_base, 0]`.
pub const AERO_STATION: u32 = 1;
/// Element kind: wing strip (phase 6.4). Coefficients: `[S, A, C_D0, tau, C_f, 0]` (strip area,
/// the whole wing's aspect ratio, profile drag, flap effectiveness, spanwise friction). Frame:
/// `[trailing edge, leading edge, span root, span tip]`, all four required.
pub const AERO_STRIP: u32 = 2;
/// Element kind: plate (phase 6.5; an airbrake or flap). Coefficients: `[A, C_f, side, 0, 0, 0]` (full
/// area, friction coefficient, and [`BLAST_ONE_SIDED`] in slot 2 for a wall that takes a blast only
/// from the side its normal points to; the air ignores slot 2). Frame: two edges `[a0, a1, b0, b1]`, all four required; the normal
/// is `(a1 - a0) x (b1 - b0)`. The deflection slot is the **deploy fraction** (0 folded flat to 1
/// fully out) and scales `A`; a plate folded to 0 gives no force.
pub const AERO_PLATE: u32 = 3;
/// Element kind: loose drag (plan 034, phase 34.8), for people, boxes and debris. Coefficients:
/// `[drag area, 0, 0, 0, 0, 0]` (C_d times frontal area, m²), the same from every side, so it needs no
/// frame. Its force never takes more than half its relative speed in a step.
pub const AERO_DRAG: u32 = 4;
/// Plate slot 2 (phase 22.2): the plate is one face of a closed wall and takes a blast only when
/// the centre is on the side its normal `A × B` points to. Zero (the default) takes it from either
/// side, as a thin airbrake or a wing does.
pub const BLAST_ONE_SIDED: Real = 1.0;
/// Normal-force coefficient of a plate: `1.2 sin a (1 + 0.67 cos a)`, slope 2 at zero, 1.2 broadside.
pub const PLATE_CN: Real = 1.2;
/// Oswald efficiency of the strip's induced drag.
pub const OSWALD: Real = 0.8;
/// Stall blend starts and ends at these angles of attack (radians): 14 and 24 degrees.
pub const STALL_START: Real = 14.0 * PI / 180.0;
pub const STALL_END: Real = 24.0 * PI / 180.0;
/// Above this Mach number an element is counted in `World::aero_mach_clamped`.
pub const MACH_COUNT: Real = 0.85;
/// The Prandtl-Glauert factor is held at its value for this Mach number.
pub const MACH_HOLD: Real = 0.7;
/// A frame slot with no node.
pub const NO_FRAME: u32 = u32::MAX;
/// Slot 5 is the optional connectivity policy for all three kinds. It already travels in
/// commands, hashes and saves. Zero preserves the behaviour of pre-existing recordings.
pub const REQUIRE_CONNECTED: Real = 1.0;
/// Crossflow efficiency factor `η` in the station's normal coefficient.
pub const ETA: Real = 0.7;
/// Crossflow drag coefficient `C_dc` of a cylinder in the station's normal coefficient.
pub const C_DC: Real = 1.2;

/// The aero elements, one flat array per field (layout rule 3). Indices are stable; a dead node
/// makes its element inert (every node and frame node keeps the generation it had when it was
/// declared), never moves another element into its slot.
#[derive(Clone, Debug, Default)]
pub struct Elements {
    pub kind: Vec<u32>,
    /// Range into [`Self::node`] / [`Self::node_gen`] / [`Self::weight`]; elements own their ranges
    /// in order, so nodes can only be appended to the newest element.
    pub node_start: Vec<u32>,
    pub node_count: Vec<u32>,
    /// Frame nodes (station: tail, nose; the others [`NO_FRAME`]).
    pub frame: Vec<[u32; 4]>,
    pub frame_gen: Vec<[u32; 4]>,
    /// Coefficients, one array per slot (meaning per kind, see the kind constants).
    pub coef: [Vec<Real>; 6],
    /// Control deflection (strips) or deploy fraction (plates); unused by stations.
    pub deflection: Vec<Real>,
    pub node: Vec<u32>,
    pub node_gen: Vec<u32>,
    pub weight: Vec<Real>,
}

/// A body station's coefficients.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Station {
    /// Frontal area, m².
    pub a_front: Real,
    /// Axial drag coefficient on the frontal area.
    pub c_axial: Real,
    /// Base area (slender-body term and base pressure), m².
    pub a_base: Real,
    /// Plan area (crossflow term), m².
    pub a_plan: Real,
    /// Base-pressure coefficient; zero means no base is declared.
    pub c_base: Real,
}

/// The force of a body station on its body, newtons. `axis` is the unit vector tail to nose, `u`
/// the air velocity the station sees (wind minus its velocity), `rho` the density. `base_on` says
/// the base pressure acts (the station has a base and no thruster on it is firing).
///
/// Axial: `½ρ ua² (A_f C_A + A_b C_base)` along the axial flow (`sign(ua) x̂`). Normal:
/// `q (A_b sin 2α cos(α/2) + η C_dc A_p sin² α)` along the crossflow, `α = atan2(|u_perp|, -ua)`,
/// the angle between `u` and `-x̂`. Own `sin`, `cos`, `atan2`; no library transcendentals.
pub fn station_force(c: &Station, axis: Vec3, u: Vec3, rho: Real, base_on: bool) -> Vec3 {
    let speed2 = u.dot(u);
    if !(speed2 > 0.0) {
        return Vec3::ZERO;
    }
    let ua = u.dot(axis);
    let perp = u - axis * ua;
    let q = 0.5 * rho * speed2;
    let qa = 0.5 * rho * ua * ua;
    let sign: Real = if ua > 0.0 {
        1.0
    } else if ua < 0.0 {
        -1.0
    } else {
        0.0
    };
    let base = if base_on { c.a_base * c.c_base } else { 0.0 };
    let mut f = axis * (sign * qa * (c.a_front * c.c_axial + base));
    let pl = perp.length();
    if pl > 0.0 {
        let alpha = atan2(pl, -ua);
        let s = sin(alpha);
        let cn = c.a_base * sin(2.0 * alpha) * cos(0.5 * alpha) + ETA * C_DC * c.a_plan * s * s;
        f = f + perp * (q * cn / pl);
    }
    f
}

/// A wing strip's coefficients.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Strip {
    /// Strip area, m².
    pub s: Real,
    /// Aspect ratio of the whole wing.
    pub aspect: Real,
    /// Profile drag coefficient.
    pub cd0: Real,
    /// Flap effectiveness: effective angle is `alpha + tau * deflection`.
    pub tau: Real,
    /// Spanwise friction coefficient.
    pub cf: Real,
}

/// Lift and drag coefficients of a strip at effective angle `alpha_e` (radians) and Mach `mach`:
/// `(C_L, C_D)`. Slope `a = 2πA / (2 + sqrt(4 + A²β²))`, `β = sqrt(1 - min(M, 0.7)²)`; attached
/// `C_L = a α`, flat plate `C_L = 2 sin α cos α`, `C_D = 2 sin² α`; the two blend with
/// `smoothstep((|α| - 14°) / 10°)`; drag is `C_D0 + (1 - w) C_L² / (π e A) + w C_D,fp`.
pub fn strip_coefficients(c: &Strip, alpha_e: Real, mach: Real) -> (Real, Real) {
    let m = if mach < MACH_HOLD { mach } else { MACH_HOLD };
    let beta = (1.0 - m * m).sqrt();
    let a = c.aspect;
    let slope = 2.0 * PI * a / (2.0 + (4.0 + a * a * beta * beta).sqrt());
    let (s, co) = (sin(alpha_e), cos(alpha_e));
    let t = ((if alpha_e < 0.0 { -alpha_e } else { alpha_e }) - STALL_START) / (STALL_END - STALL_START);
    let t = if t < 0.0 { 0.0 } else if t > 1.0 { 1.0 } else { t };
    let w = t * t * (3.0 - 2.0 * t);
    let cl = (1.0 - w) * slope * alpha_e + w * 2.0 * s * co;
    let cd = c.cd0 + (1.0 - w) * cl * cl / (PI * OSWALD * a) + w * 2.0 * s * s;
    (cl, cd)
}

/// The force of a wing strip, newtons. `chord` runs trailing to leading edge and `span` root to
/// tip (both unit, `chord` orthogonal to `span`), `u` is the air velocity the strip sees, `rho`
/// the density, `sound` the speed of sound, `deflection` the control deflection in radians.
/// Simple sweep: lift and drag come from the chordwise part `u_p = u - (u·ŝ) ŝ`; the spanwise part
/// adds friction `q_s S C_f` along itself. Normal `n̂ = ĉ × ŝ`, `α = atan2(u_p·n̂, -u_p·ĉ)`.
pub fn strip_force(c: &Strip, chord: Vec3, span: Vec3, u: Vec3, rho: Real, sound: Real, deflection: Real) -> Vec3 {
    let speed2 = u.dot(u);
    if !(speed2 > 0.0) {
        return Vec3::ZERO;
    }
    let normal = chord.cross(span);
    let us = u.dot(span);
    let up = u - span * us;
    let up2 = up.dot(up);
    let mut f = Vec3::ZERO;
    if up2 > 0.0 {
        let upl = up2.sqrt();
        let alpha = atan2(up.dot(normal), -up.dot(chord)) + c.tau * deflection;
        let mach = speed2.sqrt() / sound;
        let (cl, cd) = strip_coefficients(c, alpha, mach);
        let qp = 0.5 * rho * up2;
        f = f + span.cross(up) * (qp * c.s * cl / upl) + up * (qp * c.s * cd / upl);
    }
    if us != 0.0 && c.cf > 0.0 {
        let sign: Real = if us > 0.0 { 1.0 } else { -1.0 };
        f = f + span * (sign * 0.5 * rho * us * us * c.s * c.cf);
    }
    f
}

/// A plate's coefficients.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Plate {
    /// Full area, m².
    pub area: Real,
    /// Friction coefficient of the flow along the plate.
    pub cf: Real,
}

/// Normal-force coefficient of a plate at angle `alpha` (radians, 0 to pi/2) between the flow and
/// the plate: `1.2 sin(a) (1 + 0.67 cos(a))`.
pub fn plate_cn(alpha: Real) -> Real {
    PLATE_CN * sin(alpha) * (1.0 + 0.67 * cos(alpha))
}

/// The force of a plate, newtons. `normal` is the unit plate normal (either sign), `u` the air
/// velocity, `rho` the density, `deploy` the deploy fraction (clamped to 0..1 here too).
/// Normal force `q A d C_N` along the normal on the downstream side (the side `u` points to),
/// where `q = ½ρ|u|²`, `alpha = atan2(|u·n|, |u_t|)`; friction `½ρ |u_t| u_t A d C_f` along the
/// plate's tangential flow `u_t`. Own `sin`, `cos`, `atan2`.
pub fn plate_force(c: &Plate, normal: Vec3, u: Vec3, rho: Real, deploy: Real) -> Vec3 {
    let speed2 = u.dot(u);
    let d = if deploy < 0.0 { 0.0 } else if deploy > 1.0 { 1.0 } else { deploy };
    if !(speed2 > 0.0) || !(d > 0.0) {
        return Vec3::ZERO;
    }
    let un = u.dot(normal);
    let ut = u - normal * un;
    let utl = ut.length();
    let q = 0.5 * rho * speed2;
    let area = c.area * d;
    let mut f = Vec3::ZERO;
    if un != 0.0 {
        let alpha = atan2(if un < 0.0 { -un } else { un }, utl);
        let sign: Real = if un > 0.0 { 1.0 } else { -1.0 };
        f = f + normal * (sign * q * area * plate_cn(alpha));
    }
    if utl > 0.0 && c.cf > 0.0 {
        f = f + ut * (0.5 * rho * utl * area * c.cf);
    }
    f
}

impl World {
    pub fn aero_element_count(&self) -> u32 {
        self.aero_el.kind.len() as u32
    }

    /// Adds an element of `kind` with its coefficients; frame and nodes follow in later records
    /// (until both exist it is inert). `None` for an unknown kind or a coefficient that is not a
    /// finite number of zero or more.
    pub fn add_aero_element(&mut self, kind: u32, coef: [Real; 6]) -> Option<u32> {
        if !(AERO_STATION..=AERO_DRAG).contains(&kind) || coef.iter().any(|c| !(c.is_finite() && *c >= 0.0)) {
            return None;
        }
        let e = &mut self.aero_el;
        e.kind.push(kind);
        e.node_start.push(e.node.len() as u32);
        e.node_count.push(0);
        e.frame.push([NO_FRAME; 4]);
        e.frame_gen.push([0; 4]);
        for k in 0..6 {
            e.coef[k].push(coef[k]);
        }
        e.deflection.push(0.0);
        Some(e.kind.len() as u32 - 1)
    }

    /// Appends a weighted node to the **newest** element. `false` (nothing changed) when `element`
    /// is not the newest, the node is not live, or the weight is not a finite number above zero.
    pub fn add_aero_node(&mut self, element: u32, node: u32, weight: Real) -> bool {
        let n = self.aero_el.kind.len() as u32;
        if n == 0 || element != n - 1 || !self.aero_node_ok(node) || !(weight > 0.0 && weight.is_finite()) {
            return false;
        }
        let gen = self.node_gen[node as usize];
        let e = &mut self.aero_el;
        e.node.push(node);
        e.node_gen.push(gen);
        e.weight.push(weight);
        e.node_count[element as usize] += 1;
        self.park.air_index = None;
        true
    }

    /// Sets an element's frame nodes (`NO_FRAME` for an unused slot). `false` (nothing changed) when
    /// the element does not exist, a given node is not live, or the first two (a station's tail and
    /// nose) are missing or the same.
    pub fn set_aero_frame(&mut self, element: u32, frame: [u32; 4]) -> bool {
        if element >= self.aero_element_count() {
            return false;
        }
        if frame[0] == NO_FRAME || frame[1] == NO_FRAME || frame[0] == frame[1] {
            return false;
        }
        if frame.iter().any(|&f| f != NO_FRAME && !self.aero_node_ok(f)) {
            return false;
        }
        // A strip (span pair) and a plate (second edge) need all four frame nodes, and the
        // second pair must differ.
        let kind = self.aero_el.kind[element as usize];
        if (kind == AERO_STRIP || kind == AERO_PLATE)
            && (frame[2] == NO_FRAME || frame[3] == NO_FRAME || frame[2] == frame[3])
        {
            return false;
        }
        let gen = frame.map(|f| if f == NO_FRAME { 0 } else { self.node_gen[f as usize] });
        self.aero_el.frame[element as usize] = frame;
        self.aero_el.frame_gen[element as usize] = gen;
        true
    }

    /// Sets a strip's control deflection (radians, any finite value) or a plate's deploy fraction
    /// (0 to 1). `false` (nothing changed) for an unknown element, a station (it has none), a value
    /// that is not finite, or a plate fraction outside 0..1 (rejected, not clamped, so a bad
    /// script shows). Acts from the next step.
    pub fn set_aero_deflection(&mut self, element: u32, value: Real) -> bool {
        if element >= self.aero_element_count() || !value.is_finite() {
            return false;
        }
        match self.aero_el.kind[element as usize] {
            AERO_STRIP => {}
            AERO_PLATE if (0.0..=1.0).contains(&value) => {}
            _ => return false,
        }
        self.aero_el.deflection[element as usize] = value;
        true
    }

    fn aero_node_ok(&self, i: u32) -> bool {
        i < self.node_count() && self.node_alive(i)
    }

    fn aero_node_live(&self, i: u32, gen: u32) -> bool {
        self.aero_node_ok(i) && self.node_gen[i as usize] == gen
    }

    /// A torn surface has no single pose or velocity. Use the last completed split check,
    /// including orientation-only nodes. A whole surface on detached debris still works.
    /// The common unsplit case needs no extra node reads or per-step allocation.
    fn aero_spans_vessels(&self, e: usize) -> bool {
        if !self.vessel.ever || self.aero_el.coef[5][e] != REQUIRE_CONNECTED {
            return false;
        }
        let el = &self.aero_el;
        let start = el.node_start[e] as usize;
        let end = start + el.node_count[e] as usize;
        let nodes = &el.node[start..end];
        let Some(&first) = nodes.first() else { return false };
        let owner = self.node_vessel(first);
        let frame = el.frame[e];
        let used = if frame[2] != NO_FRAME && frame[3] != NO_FRAME { 4 } else { 2 };
        nodes[1..].iter().chain(&frame[..used]).any(|&i| i != NO_FRAME && self.node_vessel(i) != owner)
    }

    // Parked elements cannot fly or respond until the park pass wakes them.
    // Skip only if all load-bearing nodes are parked, even across a split.
    fn weather_parked(&self, e: usize, skips: bool) -> bool {
        if !self.park.on || !(skips || self.weather.enabled()) { return false; }
        let el = &self.aero_el;
        let s = el.node_start[e] as usize;
        el.node[s..s + el.node_count[e] as usize].iter().all(|&n| self.node_parked(n))
    }

    /// An element's first node, the dynamic pressure `½ ρ |u|²` it sees now, Pa, and the density
    /// `ρ` there, kg/m³, from the weighted node height and velocity and the wind (the same inputs as [`apply_aero`]); `None`
    /// for an inert element (a dead node, no weight). Read by the in-flight rule (phase 6.7) at
    /// the start of a step, before the air pass, so it uses `vel` as the step starts with it.
    pub(crate) fn aero_dynamic_pressure(&self, e: usize, wind: &impl AirField) -> Option<(u32, Real, Real)> {
        let el = &self.aero_el;
        let (s, n) = (el.node_start[e] as usize, el.node_count[e] as usize);
        if n == 0 || self.weather_parked(e, wind.skips_parked()) || self.aero_spans_vessels(e) {
            return None;
        }
        let (mut wsum, mut py, mut pos, mut vel) = (0.0 as Real, 0.0 as Real, Vec3::ZERO, Vec3::ZERO);
        for k in s..s + n {
            let (i, w) = (el.node[k], el.weight[k]);
            if !self.aero_node_live(i, el.node_gen[k]) {
                return None;
            }
            wsum += w;
            py += w * self.pos[i as usize].y;
            pos = pos + self.pos[i as usize] * w;
            vel = vel + self.vel[i as usize] * w;
        }
        if !(wsum > 0.0) {
            return None;
        }
        // Phase 20.2 (D7): with a planet, density reads the altitude of the weighted position.
        let height = if self.cylinder_air.is_some() { self.air_height(pos * (1.0 / wsum)) }
            else if self.planet.is_some() { self.air_height(pos / wsum) } else { py / wsum };
        // Same weighted point and rounding as element_state, including on flat worlds.
        let air = wind.at(pos * (1.0 / wsum), self.air, el.node[s]);
        let rho = air.density(height);
        let u = air.wind - vel * (1.0 / wsum);
        let q = 0.5 * rho * u.length_squared();
        if q.is_finite() { Some((el.node[s], q, rho)) } else { None }
    }

    /// Whether any firing thruster has an end among the element's nodes.
    fn thruster_fires_on(&self, e: usize, firing: &[(u32, u32)]) -> bool {
        let el = &self.aero_el;
        let (s, n) = (el.node_start[e] as usize, el.node_count[e] as usize);
        for &(tail, head) in firing {
            for k in s..s + n {
                if el.node[k] == tail || el.node[k] == head {
                    return true;
                }
            }
        }
        false
    }
}

/// Adds the air force of every element, in ascending element order, from the positions and
/// velocities the step starts with, through [`World::add_env_force`] split over the element's
/// nodes by weight (normalised here, so the weights need not sum to one). Elements with a dead
/// node, no frame, no nodes, no air or no airspeed give nothing; a non-finite result is dropped.
/// Called once per step after thrust and before the estimate reads the forces.
///
/// A rider node's world velocity at the start of the step is its body's `V + ω × r`: the island
/// solve ends by writing exactly that into `vel` for every rider (`solver.rs`, "Riders follow their
/// bodies"), so the pass reads `vel` as it is.
pub fn apply_aero(world: &mut World) {
    if world.weather.enabled() || !world.blast_winds.is_empty() || !world.streams.is_empty() {
        let field = world.wind_field();
        let wind = |p: Vec3| field.velocity(p);
        let jets = world.jets(&wind);
        if !jets.is_empty() {
            return apply_aero_in(world, &crate::stream::Blown { air: &wind, jets: &jets });
        }
        return apply_aero_in(world, &wind);
    }
    let wind = world.air.wind;
    apply_aero_in(world, &|_: Vec3| wind);
}

// The flight latch and the force pass must read the same gas at the same point.
pub(crate) trait AirField {
    /// The gas at `p` for an element whose first node is `node`, so a craft can be left out of the
    /// wind its own engine blows.
    fn at(&self, p: Vec3, base: Air, node: u32) -> Air;
    fn regional(&self) -> bool { false }
    /// Whether parked elements are passed over, because whatever could push them wakes them first.
    fn skips_parked(&self) -> bool { false }
    /// The part of the wind blown by engines (`crate::stream`).
    fn stream(&self, _p: Vec3, _node: u32) -> Vec3 { Vec3::ZERO }
}

impl<F: Fn(Vec3) -> Vec3> AirField for F {
    fn at(&self, p: Vec3, base: Air, _node: u32) -> Air { Air { wind: self(p), ..base } }
}

pub(crate) fn apply_aero_in(world: &mut World, wind: &impl AirField) {
    let count = world.aero_el.kind.len();
    world.aero_force.clear();
    world.aero_force.resize(count, Vec3::ZERO);
    world.aero_flow.clear();
    world.aero_flow.resize(count, Vec3::ZERO);
    world.water_wet.clear();
    world.water_wet.resize(count, 0.0);
    if count == 0 {
        return;
    }
    let firing = world.firing_thrusters();
    let air = world.air;
    let wet_on = world.water_present();
    for e in 0..count {
        if world.weather_parked(e, wind.skips_parked()) {
            // The following water pass still needs its own wetted fraction.
            if wet_on { world.water_wet[e] = world.wetted_fraction(e); }
            continue;
        }
        let Some(st) = world.element_state(e) else { continue };
        // The wetted fraction (plan 007, phase 7.6): the air acts on the dry part only. A dry
        // element multiplies by exactly 1, so a world with no water steps bit for bit as before.
        let wet = if wet_on { world.wetted_fraction(e) } else { 0.0 };
        world.water_wet[e] = wet;
        if !(wet < 1.0) {
            continue;
        }
        if !wind.regional() && air.rho0 == 0. { continue; }
        let first = world.aero_el.node[world.aero_el.node_start[e] as usize];
        let air = wind.at(st.pos, air, first);
        let rho = air.density(st.py);
        if !(rho > 0.0) {
            continue;
        }
        let velocity = air.wind;
        let u = velocity - st.vel;
        if world.park.on
            && (world.gust_can_move(rho, velocity) || crate::stream::pushes(rho, velocity, wind.stream(st.pos, first)))
        {
            let el = &world.aero_el;
            let s = el.node_start[e] as usize;
            for &n in &el.node[s..s + el.node_count[e] as usize] {
                // A standalone apply_aero call can precede park_size.
                if let Some(still) = world.park.still.get_mut(n as usize) { *still = 0; }
            }
        }
        let base_on = !world.thruster_fires_on(e, &firing);
        let Some((mut f, mach)) = world.element_force(e, u, rho, air.sound_speed, base_on) else { continue };
        if mach {
            world.aero_mach_clamped += 1;
        }
        if wet > 0.0 {
            f = f * (1.0 - wet);
        }
        // Chute drag distinguishes shared motion from a light canopy's swing (plan 034).
        f = crate::chute::cap(world, e, f, u).0;
        world.aero_force[e] = f;
        world.aero_flow[e] = u;
        world.spread_element_force(e, f, st.wsum);
    }
}

/// Speed of sound in water, m/s: the strip's Mach stub never acts in water.
pub const WATER_SOUND_SPEED: Real = 1480.0;

/// The weighted state of an element at the start of the step.
#[derive(Clone, Copy, Debug)]
pub struct ElementState {
    /// Sum of the weights (above zero).
    pub wsum: Real,
    /// Weighted mean position and velocity.
    pub pos: Vec3,
    pub vel: Vec3,
    /// The height the air density reads: with no planet the weighted mean `y` (summed apart from
    /// `pos`, so the air pass reads exactly what it always did); with a planet the altitude of
    /// `pos` above the ground radius, or the local height from a cylindrical wall.
    pub py: Real,
}

impl World {
    /// The thrusters firing now, as (tail, head) node pairs.
    pub(crate) fn firing_thrusters(&self) -> Vec<(u32, u32)> {
        let mut firing: Vec<(u32, u32)> = Vec::new();
        for t in 0..self.thr_tail.len() {
            if self.thr_throttle[t] > 0.0 && self.thruster_nodes_live(t) {
                firing.push((self.thr_tail[t], self.thr_head[t]));
            }
        }
        firing
    }

    /// Whether water can act: `CMD_SET_WATER` has run with a density above zero.
    pub fn water_present(&self) -> bool {
        self.water.ever && self.water.density > 0.0
    }

    /// The weighted state of element `e`, or `None` when it is inert (a dead node, no frame, no
    /// nodes, weights not above zero, or nodes belonging to separate pieces).
    pub fn element_state(&self, e: usize) -> Option<ElementState> {
        let el = &self.aero_el;
        let (s, n) = (el.node_start[e] as usize, el.node_count[e] as usize);
        let frame = el.frame[e];
        let loose = el.kind[e] == AERO_DRAG;
        if n == 0 || (!loose && (frame[0] == NO_FRAME || frame[1] == NO_FRAME)) || self.aero_spans_vessels(e) {
            return None;
        }
        let fg = el.frame_gen[e];
        let mut live = loose || (self.aero_node_live(frame[0], fg[0]) && self.aero_node_live(frame[1], fg[1]));
        // A second pair (slots 2 and 3, both set) adds its direction to the first, so a tapered
        // body can name two opposite wall lines whose sideways parts cancel (plan 006, phase 6.3).
        if frame[2] != NO_FRAME && frame[3] != NO_FRAME {
            live = live && self.aero_node_live(frame[2], fg[2]) && self.aero_node_live(frame[3], fg[3]);
        }
        let (mut wsum, mut py, mut pos, mut vel) = (0.0 as Real, 0.0 as Real, Vec3::ZERO, Vec3::ZERO);
        for k in s..s + n {
            let (i, w) = (el.node[k], el.weight[k]);
            if !self.aero_node_live(i, el.node_gen[k]) {
                return None;
            }
            wsum += w;
            py += w * self.pos[i as usize].y;
            pos = pos + self.pos[i as usize] * w;
            vel = vel + self.vel[i as usize] * w;
        }
        if !live || !(wsum > 0.0) {
            return None;
        }
        let inv = 1.0 / wsum;
        let pos = pos * inv;
        let py = if self.planet.is_some() || self.cylinder_air.is_some() { self.air_height(pos) } else { py / wsum };
        Some(ElementState { wsum, pos, vel: vel * inv, py })
    }

    /// The wetted fraction of element `e` (plan 007, phase 7.6): `Σ w_i clamp(d_i / 2r_i + ½, 0, 1)
    /// / Σ w_i`, with `d_i` the depth of node `i` below the surface over it and `r_i` its radius (a
    /// node of no radius is wet below the surface and dry above). Zero with no water.
    pub fn wetted_fraction(&self, e: usize) -> Real {
        if !self.water_present() {
            return 0.0;
        }
        let el = &self.aero_el;
        let (s, n) = (el.node_start[e] as usize, el.node_count[e] as usize);
        let (mut wsum, mut wet) = (0.0 as Real, 0.0 as Real);
        for k in s..s + n {
            let (i, w) = (el.node[k] as usize, el.weight[k]);
            let p = self.pos[i];
            // Phase 20.5: on a planet, the depth under the round sea.
            let d = match self.curved_depth(p) {
                Some(d) => d,
                None => self.water.height(p.x, p.z, self.step_count) - crate::planet::altitude(&self.planet, p),
            };
            let r = self.radius[i];
            let f = if r > 0.0 {
                let t = d / (2.0 * r) + 0.5;
                if t < 0.0 { 0.0 } else if t > 1.0 { 1.0 } else { t }
            } else if d > 0.0 {
                1.0
            } else {
                0.0
            };
            wsum += w;
            wet += w * f;
        }
        if wsum > 0.0 { wet / wsum } else { 0.0 }
    }

    /// The reduced mass of element `e`'s weighted point, `1 / Σ (w_i / W)² / m_i`, kg: the mass the
    /// element's force moves when it is split by weight. Infinite when every node is pinned, zero
    /// with no weight.
    pub fn element_reduced_mass(&self, e: usize) -> Real {
        let el = &self.aero_el;
        let (s, n) = (el.node_start[e] as usize, el.node_count[e] as usize);
        let mut wsum = 0.0;
        for k in s..s + n {
            wsum += el.weight[k];
        }
        if !(wsum > 0.0) {
            return 0.0;
        }
        let mut inv = 0.0;
        for k in s..s + n {
            let f = el.weight[k] / wsum;
            inv += f * f * self.inv_mass[el.node[k] as usize];
        }
        if inv > 0.0 { 1.0 / inv } else { Real::INFINITY }
    }

    /// The force element `e` feels in a medium of density `rho` and sound speed `sound` flowing at
    /// `u` past it, with the base pressure allowed when `base_allowed`; and whether a strip was
    /// above the Mach count. `None` for a degenerate frame or a non-finite result.
    pub fn element_force(&self, e: usize, u: Vec3, rho: Real, sound: Real, base_allowed: bool) -> Option<(Vec3, bool)> {
        let el = &self.aero_el;
        if el.kind[e] == AERO_DRAG {
            // Explicit drag on a light node would overshoot in fast air.
            let most = 0.5 * self.element_reduced_mass(e) * crate::STEP_HZ as Real;
            let f = u * (0.5 * rho * el.coef[0][e] * u.length()).min(most);
            return if f.is_finite() { Some((f, false)) } else { None };
        }
        let frame = el.frame[e];
        let pair = frame[2] != NO_FRAME && frame[3] != NO_FRAME;
        let at = |k: usize| self.pos[frame[k] as usize];
        if el.kind[e] == AERO_PLATE {
            if !pair {
                return None;
            }
            let mut normal = (at(1) - at(0)).cross(at(3) - at(2));
            let nl = normal.length();
            if !(nl > 0.0) || !nl.is_finite() {
                return None;
            }
            normal = normal * (1.0 / nl);
            let plate = Plate { area: el.coef[0][e], cf: el.coef[1][e] };
            let f = plate_force(&plate, normal, u, rho, el.deflection[e]);
            return if f.is_finite() { Some((f, false)) } else { None };
        }
        if el.kind[e] == AERO_STRIP {
            if !pair {
                return None;
            }
            // Chord trailing to leading edge, span root to tip; the chord is made orthogonal to
            // the span, so twisting the leading-edge node tilts the chord about the span axis.
            let mut span = at(3) - at(2);
            let sl = span.length();
            if !(sl > 0.0) || !sl.is_finite() {
                return None;
            }
            span = span * (1.0 / sl);
            let mut chord = at(1) - at(0);
            chord = chord - span * chord.dot(span);
            let cl = chord.length();
            if !(cl > 0.0) || !cl.is_finite() {
                return None;
            }
            chord = chord * (1.0 / cl);
            let mach = u.length() > MACH_COUNT * sound;
            let strip = Strip {
                s: el.coef[0][e],
                aspect: el.coef[1][e],
                cd0: el.coef[2][e],
                tau: el.coef[3][e],
                cf: el.coef[4][e],
            };
            if !(strip.aspect > 0.0) {
                return None;
            }
            let f = strip_force(&strip, chord, span, u, rho, sound, el.deflection[e]);
            return if f.is_finite() { Some((f, mach)) } else { None };
        }
        let mut d = at(1) - at(0);
        if pair {
            d = d + (at(3) - at(2));
        }
        let len = d.length();
        if !(len > 0.0) || !len.is_finite() {
            return None;
        }
        let station = Station {
            a_front: el.coef[0][e],
            c_axial: el.coef[1][e],
            a_base: el.coef[2][e],
            a_plan: el.coef[3][e],
            c_base: el.coef[4][e],
        };
        let base_on = base_allowed && station.c_base > 0.0;
        let f = station_force(&station, d * (1.0 / len), u, rho, base_on);
        if f.is_finite() { Some((f, false)) } else { None }
    }

    /// Splits force `f` over element `e`'s nodes by weight through [`World::add_env_force`].
    pub(crate) fn spread_element_force(&mut self, e: usize, f: Vec3, wsum: Real) {
        let (s, n) = (self.aero_el.node_start[e] as usize, self.aero_el.node_count[e] as usize);
        for k in s..s + n {
            let (i, w) = (self.aero_el.node[k], self.aero_el.weight[k]);
            self.add_env_force(i, f * (w / wsum));
        }
    }
}

/// Water drag on every element (plan 007, phase 7.6), in ascending element order, after buoyancy.
///
/// Each element is evaluated by the same formula as in air ([`World::element_force`]) with the
/// water's density, the water's sound speed (so the Mach stub never acts) and no base pressure,
/// against `u = orbital − v̄`: the orbital velocity of the water at the element's weighted point
/// and depth, minus the element's weighted velocity. The force is scaled by the wetted fraction the
/// air pass found, then **capped**: the impulse of one step may not exceed half the momentum that
/// would stop the relative flow, `|F| Δt ≤ ½ m_e |u|`, with `m_e` the element's reduced mass
/// ([`World::element_reduced_mass`]). A capped force keeps its direction and is counted in
/// `World::water_drag_capped`. The force is added to `aero_force[e]` and split over the nodes by
/// weight through [`World::add_env_force`].
pub fn apply_water_drag(world: &mut World) {
    let count = world.aero_el.kind.len();
    if count == 0 || !world.water_present() {
        return;
    }
    let rho = world.water.density;
    let step = world.step_count;
    for e in 0..count {
        let wet = world.water_wet[e];
        if !(wet > 0.0) {
            continue;
        }
        let Some(st) = world.element_state(e) else { continue };
        // Phase 20.5: a planet's round sea is still, so the water there does not move.
        let orbital = if let Some(sea) = world.cylinder_sea {
            sea.sample(st.pos).2
        } else if world.planet.is_some() {
            Vec3::ZERO
        } else {
            let depth = world.water.height(st.pos.x, st.pos.z, step) - crate::planet::altitude(&world.planet, st.pos);
            world.water.sample(st.pos.x, st.pos.z, depth, step).velocity
        };
        let u = orbital - st.vel;
        let Some((f, _)) = world.element_force(e, u, rho, WATER_SOUND_SPEED, false) else { continue };
        let mut f = f * wet;
        let me = world.element_reduced_mass(e);
        let limit = 0.5 * me * u.length() / crate::STEP_SECONDS;
        let fl = f.length();
        if fl > limit {
            f = f * (limit / fl);
            world.water_drag_capped += 1;
        }
        if !f.is_finite() {
            continue;
        }
        world.aero_force[e] = world.aero_force[e] + f;
        if !(wet < 0.5) {
            world.aero_flow[e] = u;
        }
        world.spread_element_force(e, f, st.wsum);
    }
}
