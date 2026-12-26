//! Ground contact finding (plan 003, phases 3.2 and 3.3). Once per step, before the substeps,
//! each island lists the movable nodes and the beam midpoints that may touch the ground during
//! the step and the plane under each. The solve ([`crate::solver::solve_ground_contact`]) then holds each contact against
//! that plane for every substep of the step.
//!
//! Each contact also keeps the material of the cell under it (plan 007, phase 7.1), read at the
//! same place and time as the plane, and the island takes a copy of the surface table.
//!
//! A pure function of the island buffer and the terrain, so it can run on a worker thread with
//! the island's solve later.

use crate::body::NO_BODY;
use crate::island::Island;
use crate::real::Real;
use crate::planet::gravity_at;
use crate::terrain::Ground;
use crate::STEP_SECONDS;

/// Extra gap, in metres, under which a node gets a contact even if its speed and gravity alone
/// would not bring it to the ground this step: the margin's fixed skin.
pub const CONTACT_SKIN: Real = 0.01;

/// Fills the island's contact arrays for this step, in ascending packed node order.
///
/// A movable node gets a contact when its gap to the ground (distance above the plane under it,
/// minus its radius) is under `|v| · Δt + ½ · |g| · Δt² + CONTACT_SKIN`: as far as it could
/// travel in one step at its present speed under gravity, plus a skin. Beams can still pull a
/// node further than that; the next step catches it, and the push removes any new overlap at
/// once. Pinned nodes get no contact (the ground cannot move them). The plane is taken under the
/// node's position at the step's start and kept for the whole step.
pub fn find_contacts(isl: &mut Island, ground: Ground) {
    find_contacts_with_waves(isl, ground, &[], 0);
}

/// [`find_contacts`] with optional active ground waves. When `waves` is empty, `contact_vel` and
/// `beam_contact_vel` stay empty and zero extra work is done.
pub fn find_contacts_with_waves(
    isl: &mut Island,
    ground: Ground,
    waves: &[crate::ground_wave::GroundWave],
    step: u64,
) {
    isl.contact_node.clear();
    isl.contact_normal.clear();
    isl.contact_offset.clear();
    isl.contact_material.clear();
    isl.beam_t.clear();
    let mut site = crate::terrain_mesh::Site::from(ground);
    isl.contact_vel.clear();
    isl.beam_contact.clear();
    isl.beam_contact_normal.clear();
    isl.beam_contact_offset.clear();
    isl.beam_contact_material.clear();
    isl.beam_contact_vel.clear();
    // Replacement rock stays static. Keep contact velocities aligned with the
    // ordinary moving ground when an island touches both in the same tick.
    let has_waves = !waves.is_empty();
    // The surface table for this step (plan 007, phase 7.1). A hard row (rock, or never written)
    // keeps stiffness zero and the terrain's friction, so rock contacts read exactly what they did.
    // The sphere (phase 20.3) is all hard rock with its one friction.
    (isl.mat_stiffness, isl.mat_damping, isl.mat_friction) = ground.materials();
    let dt = STEP_SECONDS;
    // A body that carries a wheel (phase 14.3) meets the ground as the wheel's circle, not as
    // its rim nodes: its riders get no node or beam-midpoint ground contact.
    let wheeled = crate::wheel::wheel_bodies(isl);
    let on_wheel = |isl: &Island, i: usize| {
        let b = isl.node_body.get(i).copied().unwrap_or(NO_BODY);
        b != NO_BODY && wheeled[b as usize]
    };
    for i in 0..isl.pos.len() {
        // A rider (phase 5.3) gets its contact as a riding endpoint of its body.
        if isl.inv_mass[i] == 0.0 && !isl.rides(i) {
            continue;
        }
        if on_wheel(isl, i) {
            continue;
        }
        let p = isl.pos[i];
        if let Some(s) = &mut site {
            let speed = isl.vel[i].length();
            let margin = speed * dt + 0.5 * gravity_at(&isl.planet, p).length() * dt * dt + CONTACT_SKIN;
            let r = isl.radius[i];
            let outside = s.visit(p, p, r, margin, false, |plane, _| {
                isl.contact_node.push(i as u32);
                isl.contact_normal.push(plane.normal);
                isl.contact_offset.push(plane.offset);
                isl.contact_material.push(crate::terrain::ROCK);
                if has_waves { isl.contact_vel.push(crate::real::Vec3::ZERO); }
            });
            if outside.is_none() { continue; }
        }
        let surface = ground.surface_at(p);
        let plane = surface.plane;
        let (g_disp, gv) = if has_waves {
            crate::ground_wave::sample_waves_motion(waves, p, step)
        } else {
            (crate::real::Vec3::ZERO, crate::real::Vec3::ZERO)
        };
        let offset = if has_waves { plane.offset + plane.normal.dot(g_disp) } else { plane.offset };
        let gap = (plane.normal.dot(p) - offset) - isl.radius[i];
        let g_margin = if has_waves { gv.length() * dt } else { 0.0 };
        let margin = isl.vel[i].length() * dt + g_margin + 0.5 * gravity_at(&isl.planet, p).length() * dt * dt + CONTACT_SKIN;
        if gap < margin {
            isl.contact_node.push(i as u32);
            isl.contact_normal.push(plane.normal);
            isl.contact_offset.push(offset);
            isl.contact_material.push(surface.material);
            if has_waves {
                isl.contact_vel.push(gv);
            }
        }
    }
    // Beam midpoints (phase 3.3), after all node contacts, in ascending beam order. The same
    // test as for a node, with the midpoint's position and speed and the smaller end radius.
    // A beam between two pinned nodes cannot be pushed and gets none.
    // Under a planet a body's inner beams follow (phase 20.3, [`Island::inner_a`]).
    for k in 0..isl.contact_beams() {
        let (a, b) = isl.beam_ends(k);
        let (a, b) = (a as usize, b as usize);
        if isl.inv_mass[a] == 0.0 && !isl.rides(a) && isl.inv_mass[b] == 0.0 && !isl.rides(b) {
            continue;
        }
        if on_wheel(isl, a) && on_wheel(isl, b) {
            continue;
        }
        let p = (isl.pos[a] + isl.pos[b]) * 0.5;
        let v = (isl.vel[a] + isl.vel[b]) * 0.5;
        let radius = if isl.radius[a] < isl.radius[b] { isl.radius[a] } else { isl.radius[b] };
        let (p, v, fraction) = if let Some(s) = &mut site {
            let speed = isl.vel[a].length().max(isl.vel[b].length());
            let margin = speed * dt + 0.5 * gravity_at(&isl.planet, p).length() * dt * dt + CONTACT_SKIN;
            let r = radius;
            let outside = s.visit(isl.pos[a], isl.pos[b], r, margin, false, |plane, t| {
                isl.beam_contact.push(k as u32);
                isl.beam_t.push(t);
                isl.beam_contact_normal.push(plane.normal);
                isl.beam_contact_offset.push(plane.offset);
                isl.beam_contact_material.push(crate::terrain::ROCK);
                if has_waves { isl.beam_contact_vel.push(crate::real::Vec3::ZERO); }
            });
            let Some(t) = outside else { continue };
            if t == 0.5 { (p, v, t) } else {
                (isl.pos[a] + (isl.pos[b] - isl.pos[a]) * t,
                 isl.vel[a] + (isl.vel[b] - isl.vel[a]) * t, t)
            }
        } else { (p, v, 0.5) };
        let surface = ground.surface_at(p);
        let plane = surface.plane;
        let (g_disp, gv) = if has_waves {
            crate::ground_wave::sample_waves_motion(waves, p, step)
        } else {
            (crate::real::Vec3::ZERO, crate::real::Vec3::ZERO)
        };
        let offset = if has_waves { plane.offset + plane.normal.dot(g_disp) } else { plane.offset };
        let gap = (plane.normal.dot(p) - offset) - radius;
        let g_margin = if has_waves { gv.length() * dt } else { 0.0 };
        let margin = v.length() * dt + g_margin + 0.5 * gravity_at(&isl.planet, p).length() * dt * dt + CONTACT_SKIN;
        if gap < margin {
            isl.beam_contact.push(k as u32);
            isl.beam_contact_normal.push(plane.normal);
            isl.beam_contact_offset.push(offset);
            isl.beam_contact_material.push(surface.material);
            if site.is_some() { isl.beam_t.push(fraction); }
            if has_waves {
                isl.beam_contact_vel.push(gv);
            }
        }
    }
    if isl.beam_t.iter().all(|&t| t == 0.5) { isl.beam_t.clear(); }
    crate::wheel::find_wheel_contacts_with_waves(isl, ground, waves, step);
}
