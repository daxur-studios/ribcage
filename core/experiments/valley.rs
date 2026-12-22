//! Standalone ER 033 lab. One WASM instance per model. No World or package ABI changes.
//! Square metre cells, solid perimeter. All three models read the same bed and gate.
use std::cell::RefCell;

// The standalone grid retains its original single precision.
mod real { pub type Real = f32; }
#[path = "../src/pipe.rs"]
mod pipe;

const N: usize = 128;
const LEN: usize = N * N;
const DT: f32 = 1.0 / 30.0;
const G: f32 = 9.81;
const DRY: f32 = 0.00001;

// On a one-metre face the yield stress divided by density has the
// same units as the rate of change of discharge. Precompute once per step.
struct Lava {
    drag: f32,
    yield_loss: f32,
}

struct Field {
    bed: Vec<f32>,
    h: Vec<f32>,
    // Signed volume rates at east and south faces (A, B), cell velocities (C).
    x: Vec<f32>,
    z: Vec<f32>,
    // Scratch space. Every pass reads the old depth until all transfers are known.
    dh: Vec<f32>,
    dx: Vec<f32>,
    dz: Vec<f32>,
    // A standing wall seals all four faces of each occupied dry cell.
    solid: Vec<u8>,
}

impl Field {
    fn new() -> Self {
        let zeros = || vec![0.; LEN];
        Self {
            bed: zeros(),
            h: zeros(),
            x: zeros(),
            z: zeros(),
            dh: zeros(),
            dx: zeros(),
            dz: zeros(),
            solid: vec![0; LEN],
        }
    }

    // Diffusive spreading forgets the last flow. Virtual pipes retain it and
    // accelerate the moving column according to the difference in free surfaces.
    fn rate(&self, i: usize, j: usize, old: f32, pipes: bool, dt: f32, lava: Option<&Lava>) -> f32 {
        let a = self.bed[i] + self.h[i];
        let b = self.bed[j] + self.h[j];
        let head = (a - b).clamp(-self.h[j], self.h[i]);
        if !pipes {
            return 0.24 * head / DT;
        }
        if self.solid[i] | self.solid[j] != 0 {
            return 0.;
        }
        let column = (a.max(b) - self.bed[i].max(self.bed[j])).max(0.);
        if let Some(lava) = lava {
            if column <= DRY {
                return 0.;
            }
            // Solve viscous drag implicitly, so even a millimetre of lava
            // can stop without reversing. Yield consumes momentum down to
            // zero. From rest the threshold is rho * g * depth * |slope|.
            let push = old + dt * G * head * column;
            let yielded = (push.abs() - lava.yield_loss).max(0.).copysign(push);
            let h2 = column * column;
            return (yielded * h2 / (h2 + lava.drag)).clamp(-16. * self.h[j], 16. * self.h[i]);
        }
        pipe::rate(old, DT, G, head, column, self.h[i], self.h[j])
    }

    fn spread(&mut self, pipes: bool, gate: &Gate, dt: f32, lava: Option<&Lava>) {
        for i in 0..LEN {
            let x = i % N;
            if x + 1 < N && (self.h[i] > 0. || self.h[i + 1] > 0.) && !gate.blocks(i) {
                self.x[i] = self.rate(i, i + 1, self.x[i], pipes, dt, lava);
            } else {
                self.x[i] = 0.;
            }
            if i + N < LEN && (self.h[i] > 0. || self.h[i + N] > 0.) {
                self.z[i] = self.rate(i, i + N, self.z[i], pipes, dt, lava);
            } else {
                self.z[i] = 0.;
            }
        }
        if pipes {
            // Each donor owns its outgoing faces, including negative flows on
            // neighbours' faces. Scale all four together before anyone receives.
            for i in 0..LEN {
                if self.h[i] == 0. {
                    continue;
                }
                let west = i % N != 0;
                let north = i >= N;
                let out = self.x[i].max(0.) + self.z[i].max(0.)
                    - if west { self.x[i - 1].min(0.) } else { 0. }
                    - if north { self.z[i - N].min(0.) } else { 0. };
                if out * dt > self.h[i] {
                    let scale = self.h[i] / (out * dt);
                    if self.x[i] > 0. {
                        self.x[i] *= scale;
                    }
                    if self.z[i] > 0. {
                        self.z[i] *= scale;
                    }
                    if west && self.x[i - 1] < 0. {
                        self.x[i - 1] *= scale;
                    }
                    if north && self.z[i - N] < 0. {
                        self.z[i - N] *= scale;
                    }
                }
            }
        }
        for i in 0..LEN {
            let west = if i % N != 0 { self.x[i - 1] } else { 0. };
            let north = if i >= N { self.z[i - N] } else { 0. };
            self.h[i] = (self.h[i] + dt * (west - self.x[i] + north - self.z[i])).max(0.);
        }
    }

    // Rusanov flux. Reconstruct both depths above the higher bed and subtract
    // each side's own hydrostatic pressure so an uneven, still lake stays still.
    fn face<const EAST: bool>(&mut self, i: usize, j: usize) {
        let (a, b) = (self.h[i], self.h[j]);
        if a == 0. && b == 0. {
            return;
        }
        let step = self.bed[j] - self.bed[i];
        let l = (a - step.max(0.)).max(0.);
        let r = (b + step.min(0.)).max(0.);
        let (u, v) = if EAST {
            (self.x[i], self.x[j])
        } else {
            (self.z[i], self.z[j])
        };
        let speed = (u.abs() + (G * l).sqrt()).max(v.abs() + (G * r).sqrt());
        let left = 0.5 * l * (u + speed);
        let right = 0.5 * r * (v - speed);
        let q = left + right;
        let fx = left * self.x[i] + right * self.x[j];
        let fz = left * self.z[i] + right * self.z[j];
        self.dh[i] -= q;
        self.dh[j] += q;
        self.dx[i] -= fx;
        self.dx[j] += fx;
        self.dz[i] -= fz;
        self.dz[j] += fz;
        let pressure = 0.25 * G * (l * l - r * r);
        let normal = if EAST { &mut self.dx } else { &mut self.dz };
        normal[i] += pressure;
        normal[j] += pressure;
    }

    fn shallow(&mut self, gate: &Gate) {
        // Two half steps. In this fixture |u| <= 16 m/s and h < 12 m, giving
        // dt * (max x signal + max z signal) < 1 on the one-metre grid.
        const SUB: f32 = DT * 0.5;
        for _ in 0..2 {
            self.dh.fill(0.);
            self.dx.fill(0.);
            self.dz.fill(0.);
            for i in 0..LEN {
                if i % N != N - 1 && !gate.blocks(i) {
                    self.face::<true>(i, i + 1);
                }
                if i + N < LEN {
                    self.face::<false>(i, i + N);
                }
            }
            for i in 0..LEN {
                let h = self.h[i];
                let next = (h + SUB * self.dh[i]).max(0.);
                self.h[i] = next;
                if next < DRY {
                    self.x[i] = 0.;
                    self.z[i] = 0.;
                    continue;
                }
                let drag = 1. / (next + SUB * (0.12 * next + 0.006));
                let u = (h * self.x[i] + SUB * self.dx[i]) * drag;
                let v = (h * self.z[i] + SUB * self.dz[i]) * drag;
                // Slip at solid faces, no velocity into a dry cliff or the dam.
                let x = i % N;
                self.x[i] = if (u > 0.
                    && (x == N - 1 || gate.blocks(i) || self.bed[i + 1] >= self.bed[i] + next))
                    || (u < 0.
                        && (x == 0 || gate.blocks(i - 1) || self.bed[i - 1] >= self.bed[i] + next))
                {
                    0.
                } else {
                    u.clamp(-16., 16.)
                };
                self.z[i] = if (v > 0. && (i + N >= LEN || self.bed[i + N] >= self.bed[i] + next))
                    || (v < 0. && (i < N || self.bed[i - N] >= self.bed[i] + next))
                {
                    0.
                } else {
                    v.clamp(-16., 16.)
                };
            }
        }
    }
}

struct Gate {
    wall: usize,
    start: usize,
    end: usize,
}
impl Gate {
    fn blocks(&self, i: usize) -> bool {
        i % N == self.wall && !(self.start..self.end).contains(&(i / N))
    }
}

thread_local! { static FIELD: RefCell<Field> = RefCell::new(Field::new()); }

// Fixed-length buffers stay allocated throughout the lifetime of this instance.
#[no_mangle]
pub extern "C" fn obstacles() -> *mut u8 {
    FIELD.with_borrow_mut(|f| f.solid.as_mut_ptr())
}

#[no_mangle]
pub extern "C" fn buffer(index: u32) -> *mut f32 {
    FIELD.with_borrow_mut(|f| match index {
        0 => f.bed.as_mut_ptr(),
        1 => f.h.as_mut_ptr(),
        2 => f.x.as_mut_ptr(),
        _ => f.z.as_mut_ptr(),
    })
}

#[no_mangle]
pub extern "C" fn advance(model: u32, wall: usize, start: usize, end: usize) {
    let gate = Gate { wall, start, end };
    FIELD.with_borrow_mut(|f| match model {
        0 => f.spread(false, &gate, DT, None),
        1 => f.spread(true, &gate, DT, None),
        _ => f.shallow(&gate),
    });
}

// Lab only. The caller supplies SI material properties and a fixed timestep.
#[no_mangle]
pub extern "C" fn advance_lava(
    wall: usize,
    start: usize,
    end: usize,
    dt: f32,
    density: f32,
    viscosity: f32,
    strength: f32,
) {
    let gate = Gate { wall, start, end };
    let lava = Lava {
        drag: dt * 3. * viscosity / density,
        yield_loss: dt * strength / density,
    };
    FIELD.with_borrow_mut(|f| f.spread(true, &gate, dt, Some(&lava)));
}
