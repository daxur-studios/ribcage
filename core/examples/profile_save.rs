//! Profile a saved world with no more input, in release mode on one thread.
//! cargo run --release --example profile_save -- <save> [steps] > steps.csv
//! Compare the final hash with the original run before interpreting any timings.
use beam_core::collide::NO_PART;
use beam_core::event::{EVENT_BREAK, EVENT_SPLIT};
use beam_core::sim::{state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::world::World;
use std::collections::BTreeSet;
use std::time::Instant;

fn main() {
    let mut args = std::env::args().skip(1);
    let bytes = std::fs::read(args.next().expect("need a world save")).expect("read save");
    let steps: usize = args.next().map_or(100, |s| s.parse().expect("step count"));
    let mut w = World::load(&bytes).expect("load save");
    w.threads = 1;
    println!("step,total_us,search_us,solve_us,build_us,substeps,candidates,filtered,pairs,self_pairs,active_parts,breaks,splits,hash");
    for _ in 0..steps {
        let t = Instant::now();
        let stats = step_with_rule(&mut w, SubstepRule::DEFAULT);
        let total = t.elapsed().as_micros();
        let p = stats.profile;
        let s = w.craft_search_stats();
        // Distinct active vessel/part combinations at step end, after any splits.
        let parts: BTreeSet<_> = (0..w.node_count())
            .filter(|&i| w.node_alive(i) && w.collide.node_act(i) && w.collide.part_of(i) != NO_PART)
            .map(|i| (w.node_vessel(i), w.collide.part_of(i)))
            .collect();
        let events = |kind| w.events.iter().filter(|e| e.kind == kind).count();
        println!(
            "{},{total},{},{},{},{},{},{},{},{},{},{},{},{:016x}",
            w.step_count,
            p.search / 1000,
            p.tasks / 1000,
            p.build / 1000,
            stats.max_substeps,
            s.candidates,
            s.self_filtered,
            s.pairs,
            s.self_pairs,
            parts.len(),
            events(EVENT_BREAK),
            events(EVENT_SPLIT),
            state_hash(&w),
        );
    }
}
