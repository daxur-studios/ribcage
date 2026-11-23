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
