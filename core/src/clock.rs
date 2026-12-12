//! A wall clock for the benchmark's profile of a step (plan 008, B3 follow-up). It times, never
//! decides: nothing it returns reaches the state, the hash or any branch of the simulation. In
//! WebAssembly (no clock in this build) every lap is 0.

/// Nanoseconds since it was started or last lapped.
pub struct Stopwatch {
    #[cfg(not(target_arch = "wasm32"))]
    t: std::time::Instant,
}

impl Stopwatch {
    pub fn start() -> Self {
        Stopwatch {
            #[cfg(not(target_arch = "wasm32"))]
            t: std::time::Instant::now(),
        }
    }

    /// Nanoseconds since the start or the last lap, and starts the next lap.
    pub fn lap(&mut self) -> u64 {
        #[cfg(not(target_arch = "wasm32"))]
        {
            let now = std::time::Instant::now();
            let n = now.duration_since(self.t).as_nanos() as u64;
            self.t = now;
            n
        }
        #[cfg(target_arch = "wasm32")]
        {
            0
        }
    }
}

/// Nanoseconds spent in the structural damping pass (Plan 013's E7, phase 13.7): its pieces found
/// when an island is packed, and the pass itself in each island task. A process-wide sum the step
/// reads and clears for its profile; with several worlds stepping at once it mixes them, so only
/// a benchmark that steps one world reads it. Not state.
pub static DAMP_NANOS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Adds a lap to [`DAMP_NANOS`].
pub fn add_damp(nanos: u64) {
    DAMP_NANOS.fetch_add(nanos, std::sync::atomic::Ordering::Relaxed);
}
