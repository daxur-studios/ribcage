//! Event-driven support check for one structure. Independent of the stepped world:
//! a template is shared by every intact instance. Only damage needs a working copy.
//! Rows are in construction order. Supports must precede what they carry, so even
//! a closed ring of walls cannot support itself after its foundations disappear.
//! Units are game load points. Two supports share equally, rounding up.

pub mod contacts;
use crate::real::Real;

/// Sample the same core law for a standing solid in a separate local world.
#[no_mangle]
pub extern "C" fn rc_fracture_wave(distance: Real, strength: Real) -> Real {
    if distance >= 0.0 && distance.is_finite() && strength > 0.0 && strength.is_finite() {
        crate::blast::impulse_per_area(distance, strength)
    } else {
        0.0
    }
}

const WIDTH: usize = 8;
const FAILED: usize = 7;

/// One row per member: weight, capacity, minimum supports, two 1-based support
/// indices (0 = absent), accumulated damage, fire damage this tick, failure code.
/// Failure stays latched. 1 = exhausted, 2 = unsupported, 3 = overloaded.
pub fn resolve(rows: &mut [u32]) -> bool {
    if rows.len() % WIDTH != 0 {
        return false;
    }
    for (i, r) in rows.chunks_exact(WIDTH).enumerate() {
        if r[0] == 0
            || r[1] == 0
            || r[3] as usize > i
            || r[4] as usize > i
            || (r[4] != 0 && (r[3] == 0 || r[4] == r[3]))
            || r[2] > u32::from(r[3] != 0) + u32::from(r[4] != 0)
            || (r[2] == 0 && r[3] != 0)
            || r[FAILED] > 3
        {
            return false;
        }
    }
    let n = rows.len() / WIDTH;
    let mut load = vec![0u64; n];
    for r in rows.chunks_exact_mut(WIDTH) {
        r[5] = r[5].saturating_add(r[6]).min(r[1]);
        r[6] = 0;
        if r[FAILED] == 0 && r[5] == r[1] {
            r[FAILED] = 1;
        }
    }
    // A lost support changes both reachability and the load on its siblings.
    // Each retry removes at least one member. Never charge fire twice.
    loop {
        let mut changed = false;
        load.fill(0);
        for i in 0..n {
            let k = i * WIDTH;
            if rows[k + FAILED] != 0 {
                continue;
            }
            let count = supports(rows, k).count();
            if count < rows[k + 2] as usize {
                rows[k + FAILED] = 2;
                changed = true;
            }
        }
        for i in (0..n).rev() {
            let k = i * WIDTH;
            if rows[k + FAILED] != 0 {
                continue;
            }
            let total = load[i] + rows[k] as u64;
            if total > (rows[k + 1] - rows[k + 5]) as u64 {
                rows[k + FAILED] = 3;
                changed = true;
                continue;
            }
            let count = supports(rows, k).count() as u64;
            for parent in supports(rows, k) {
                load[parent] += total.div_ceil(count);
            }
        }
        if !changed {
            return true;
        }
    }
}

fn supports(rows: &[u32], k: usize) -> impl Iterator<Item = usize> + '_ {
    rows[k + 3..k + 5]
        .iter()
        .filter_map(|s| s.checked_sub(1))
        .map(|s| s as usize)
        .filter(|i| rows[i * WIDTH + FAILED] == 0)
}

// Optional scratch buffer, owned for one call by the host. Never retained by
// World or included in its recordings. No change to commands or save formats.
#[no_mangle]
pub extern "C" fn rc_support_new(count: u32) -> *mut u32 {
    if !(1..=4096).contains(&count) {
        return core::ptr::null_mut();
    }
    Box::into_raw(vec![0u32; count as usize * WIDTH].into_boxed_slice()) as *mut u32
}

/// # Safety
/// Use a live rc_support_new pointer and its original member count exclusively.
#[no_mangle]
pub unsafe extern "C" fn rc_support_resolve(p: *mut u32, count: u32) -> u32 {
    resolve(core::slice::from_raw_parts_mut(p, count as usize * WIDTH)) as u32
}

/// # Safety
/// Free each rc_support_new allocation exactly once with its original count.
#[no_mangle]
pub unsafe extern "C" fn rc_support_free(p: *mut u32, count: u32) {
    drop(Box::from_raw(core::ptr::slice_from_raw_parts_mut(
        p,
        count as usize * WIDTH,
    )));
}
