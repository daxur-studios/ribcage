//! Phase 8.4: the contact search. The broad phase (vessel boxes, coarse capsules, cell keys) must
//! drop nothing: on random scenes the list equals a brute-force all-pairs search exactly, in
//! order. Scenes are seeded here, not in the core.

use beam_core::collide::*;
use beam_core::real::{Real, Vec3};
use beam_core::sim::{state_hash, step_with_rule};
use beam_core::solver::SubstepRule;
use beam_core::vessel::NO_VESSEL;
use beam_core::world::{BeamSpec, World};

/// SplitMix64: the tests' own random numbers.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    /// Uniform in `[lo, hi)`.
    fn range(&mut self, lo: Real, hi: Real) -> Real {
        lo + (hi - lo) * ((self.next() >> 11) as Real / (1u64 << 53) as Real)
    }

    fn below(&mut self, n: u32) -> u32 {
        (self.next() % n as u64) as u32
    }

    fn chance(&mut self, p: Real) -> bool {
        self.range(0.0, 1.0) < p
    }

    fn vec(&mut self, h: Real) -> Vec3 {
        Vec3::new(self.range(-h, h), self.range(-h, h), self.range(-h, h))
    }
}

const SPEC: BeamSpec = BeamSpec { rest: 1.0, compliance: 1e-8, damping: 0.0, yield_strain: 1.0, break_strain: 2.0 };

/// One craft of a scene, as data, so it can be spawned in any order.
#[derive(Clone)]
struct Craft {
    pos: Vec<Vec3>,
    vel: Vec<Vec3>,
    radius: Vec<Real>,
    pinned: Vec<bool>,
    node_flag: Vec<bool>,
    beams: Vec<(u32, u32)>,
    beam_flag: Vec<bool>,
    /// Beams (local index) deleted after spawning; may split the craft.
    cut: Vec<u32>,
    /// A coarse capsule: local axis nodes and radius.
    shape: Option<(u32, u32, Real)>,
}

fn random_craft(rng: &mut Rng, centre: Vec3) -> Craft {
    let n = 3 + rng.below(8) as usize;
    let size = rng.range(0.3, 1.5);
    let fast = rng.chance(0.4);
    let drift = if fast { rng.vec(6.0) } else { Vec3::ZERO };
    let mut c = Craft {
        pos: Vec::new(),
        vel: Vec::new(),
        radius: Vec::new(),
        pinned: Vec::new(),
        node_flag: Vec::new(),
        beams: Vec::new(),
        beam_flag: Vec::new(),
        cut: Vec::new(),
        shape: None,
    };
    let pinned_craft = rng.chance(0.1);
    for _ in 0..n {
        c.pos.push(centre + rng.vec(size));
        let pinned = pinned_craft || rng.chance(0.05);
        c.vel.push(if pinned { Vec3::ZERO } else { drift + rng.vec(if fast { 1.0 } else { 0.3 }) });
        c.radius.push(rng.range(0.03, 0.25));
        c.pinned.push(pinned);
        c.node_flag.push(rng.chance(0.75));
    }
    for i in 1..n as u32 {
        c.beams.push((rng.below(i), i));
    }
    for _ in 0..rng.below(n as u32) {
        let (a, b) = (rng.below(n as u32), rng.below(n as u32));
        if a != b {
            c.beams.push((a, b));
        }
    }
    c.beam_flag = c.beams.iter().map(|_| rng.chance(0.6)).collect();
    if rng.chance(0.15) {
        c.cut.push(rng.below(c.beams.len() as u32));
    }
    if rng.chance(0.6) {
        // The farthest pair of nodes carries the axis; the radius holds every sphere, or (one
        // time in three) a bit less, so some features lie outside it.
        let (mut best, mut ab) = (-1.0, (0, 1));
        for i in 0..n {
            for j in i + 1..n {
                let d = (c.pos[i] - c.pos[j]).length();
                if d > best {
                    best = d;
                    ab = (i as u32, j as u32);
                }
            }
        }
        let (a, b) = (c.pos[ab.0 as usize], c.pos[ab.1 as usize]);
        let mut r: Real = 0.0;
        for i in 0..n {
            let t = closest_on_segment(c.pos[i], a, b);
            let d = (c.pos[i] - (a + (b - a) * t)).length() + c.radius[i];
            r = r.max(d);
        }
        let r = if rng.chance(0.33) { r * 0.8 } else { r * 1.01 };
        c.shape = Some((ab.0, ab.1, r));
    }
    c
}

fn random_scene(seed: u64) -> Vec<Craft> {
    let mut rng = Rng(seed);
    let k = 2 + rng.below(7);
    let spread = rng.range(0.5, 1.0) * (1.0 + 0.6 * k as Real);
    (0..k).map(|_| {
        let centre = rng.vec(spread);
        random_craft(&mut rng, centre)
    }).collect()
}

/// Spawns the crafts in `order`; returns the world and, per craft, its first node and beam.
fn spawn(crafts: &[Craft], order: &[usize]) -> (World, Vec<(u32, u32)>) {
    let mut w = World::new();
    let mut base = vec![(0, 0); crafts.len()];
    let mut cuts = Vec::new();
    let mut shapes = Vec::new();
    let mut node_flags = Vec::new();
    let mut beam_flags = Vec::new();
    for &ci in order {
        let c = &crafts[ci];
        let (n0, b0) = (w.node_count(), w.beam_count());
        base[ci] = (n0, b0);
        for i in 0..c.pos.len() {
            let h = w.add_node(c.pos[i], if c.pinned[i] { 0.0 } else { 1.0 }, c.radius[i]);
            w.vel[h.index as usize] = c.vel[i];
            node_flags.push(c.node_flag[i]);
        }
        for (k, &(a, b)) in c.beams.iter().enumerate() {
            w.add_beam(n0 + a, n0 + b, SPEC);
            beam_flags.push(c.beam_flag[k]);
        }
        cuts.extend(c.cut.iter().map(|&k| b0 + k));
        if let Some((a, b, r)) = c.shape {
            shapes.push((n0 + a, n0 + b, r, ci as u32));
        }
    }
    set_flags(&mut w, false, &node_flags);
    set_flags(&mut w, true, &beam_flags);
    for (a, b, r, part) in shapes {
        w.add_coarse_shape(a, b, r, part).expect("a valid shape");
    }
    // Cut in a fixed order whatever the spawn order: by craft, then local beam.
    let mut cut_global: Vec<(usize, u32)> = Vec::new();
    for (ci, c) in crafts.iter().enumerate() {
        for &k in &c.cut {
            cut_global.push((ci, base[ci].1 + k));
        }
    }
    let _ = cuts;
    for (_, k) in cut_global {
        if w.beam_alive(k) {
            w.delete_beam(k);
        }
    }
    (w, base)
}

fn set_flags(w: &mut World, beams: bool, flags: &[bool]) {
    for (chunk, start) in flags.chunks(24).zip((0..).step_by(24)) {
        let mut m = 0u32;
        for (k, &on) in chunk.iter().enumerate() {
            if on {
                m |= 1 << k;
            }
        }
        assert!(w.set_collide(beams, start, &[m]));
    }
}

/// Every feature against every other, no broad phase: the reference.
fn brute_force(w: &World) -> Vec<CraftPair> {
    let mut feats: Vec<(bool, u32, u32)> = Vec::new(); // (capsule, index, vessel)
    for i in 0..w.node_count() {
        if w.node_alive(i) && w.collide.node_flag(i) && w.node_vessel(i) != NO_VESSEL {
            feats.push((false, i, w.node_vessel(i)));
        }
    }
    for k in 0..w.beam_count() {
        let (a, b) = (w.beam_a[k as usize], w.beam_b[k as usize]);
        if w.beam_alive(k) && w.collide.beam_flag(k) && w.node_alive(a) && w.node_alive(b) && w.node_vessel(a) != NO_VESSEL {
            feats.push((true, k, w.node_vessel(a)));
        }
    }
    let mut out = Vec::new();
    for i in 0..feats.len() {
        for j in i + 1..feats.len() {
            let (f, g) = (feats[i], feats[j]);
            if f.2 == g.2 {
                continue;
            }
            let (kind, a, b) = canonical(f.0, f.1, g.0, g.1);
            if !pair_allowed(w, kind, a, b) {
                continue;
            }
            let (gap, margin, pa, pb) = measure_pair_points(w, kind, a, b);
            if gap < margin {
                out.push(CraftPair { kind, a, b, gap, margin, pa, pb, rest: 0.0, side: Vec3::ZERO });
            }
        }
    }
    out.sort_by(|p, q| (p.kind, p.a, p.b).cmp(&(q.kind, q.a, q.b)));
    out
}

fn same(found: &[CraftPair], want: &[CraftPair], what: &str) {
    assert_eq!(found.len(), want.len(), "{what}: pair count");
    for (p, q) in found.iter().zip(want) {
        assert_eq!((p.kind, p.a, p.b), (q.kind, q.a, q.b), "{what}: pair");
        assert_eq!((p.gap.to_bits(), p.margin.to_bits()), (q.gap.to_bits(), q.margin.to_bits()), "{what}: gap");
        let bits = |v: beam_core::real::Vec3| [v.x.to_bits(), v.y.to_bits(), v.z.to_bits()];
        assert_eq!((bits(p.pa), bits(p.pb)), (bits(q.pa), bits(q.pb)), "{what}: points");
    }
}

fn vessel_of_feature(w: &World, capsule: bool, i: u32) -> u32 {
    if capsule { w.node_vessel(w.beam_a[i as usize]) } else { w.node_vessel(i) }
}

#[test]
fn two_hundred_random_scenes_match_brute_force_in_order_at_every_cell_size() {
    let (mut total, mut culled, mut coarse, mut covered) = (0usize, 0u64, 0u64, 0u64);
    for seed in 0..200u64 {
        let crafts = random_scene(0x8_4000 + seed);
        let (mut w, _) = spawn(&crafts, &(0..crafts.len()).collect::<Vec<_>>());
        let stats = w.find_craft_pairs();
        let want = brute_force(&w);
        same(w.craft_pairs(), &want, &format!("seed {seed}"));
        for p in w.craft_pairs() {
            let (ca, cb) = (p.kind == PAIR_CAPSULE_CAPSULE, p.kind != PAIR_SPHERE_SPHERE);
            assert_ne!(vessel_of_feature(&w, ca, p.a), vessel_of_feature(&w, cb, p.b), "seed {seed}: one vessel");
            assert!(p.gap < p.margin);
        }
        for size in [0.5, 2.0, 0.13, 7.0] {
            w.set_cell_size(size);
            w.find_craft_pairs();
            same(w.craft_pairs(), &want, &format!("seed {seed}, cell {size} m"));
        }
        total += want.len();
        let f = stats.features as u64;
        culled += f * f.saturating_sub(1) / 2 - stats.candidates as u64;
        coarse += stats.coarse_pairs as u64;
        covered += (stats.features - stats.kept) as u64;
    }
    println!("200 scenes: {total} pairs, {culled} feature pairs never measured, {coarse} coarse pairs, {covered} features dropped by a coarse shape");
    assert!(total > 400, "the scenes should touch often enough to test something ({total})");
    assert!(covered > 0, "some features should be dropped at level 2");
}

#[test]
fn very_long_beams_fit_the_grid_to_themselves_and_find_the_same_pairs() {
    // Two crossed mats of 60 m beams (plan 041, 41.2), one sinking into the other.
    let mut w = World::new();
    for mat in 0..2u32 {
        for i in 0..400u32 {
            let (x, z) = ((i % 20) as Real * 60.0, (i / 20) as Real * 60.0);
            let shift = mat as Real * 23.0;
            let n = w.add_node(Vec3::new(x + shift, mat as Real * 9.0, z + shift), 1.0, 5.0).index;
            w.vel[n as usize] = Vec3::new(0.0, mat as Real * -30.0, 0.0);
            if i % 20 != 0 {
                w.add_beam(n - 1, n, SPEC);
            }
            if i >= 20 {
                w.add_beam(n - 20, n, SPEC);
            }
        }
    }
    let beams = w.beam_count() as usize;
    set_flags(&mut w, true, &vec![true; beams]);
    let stats = w.find_craft_pairs();
    let want = brute_force(&w);
    assert!(want.len() > 400, "the mats cross ({})", want.len());
    same(w.craft_pairs(), &want, "fitted cell");
    w.set_cell_size(1.0);
    w.find_craft_pairs();
    same(w.craft_pairs(), &want, "1 m cell");
    println!("{beams} beams, {} pairs, {} candidates", want.len(), stats.candidates);
}

#[test]
fn cruising_together_does_not_fill_the_grid_with_false_contacts() {
    let mut w = World::new();
    // The two rows are a metre apart. World-speed boxes at 75 m/s overlap
    // along their entire length. Only the last node is approaching the other row.
    for i in 0..128u32 {
        let p = Vec3::new((i % 64) as Real * 0.1, 3.0 + (i / 64) as Real, 0.0);
        w.add_node(p, 1.0, 0.04);
        w.vel[i as usize] = Vec3::new(0.0, if i == 127 { -60.0 } else { 0.0 }, 75.0);
        if i % 64 != 0 {
            w.add_beam(i - 1, i, SPEC);
        }
    }
    set_flags(&mut w, false, &[true; 128]);
    let stats = w.find_craft_pairs();
    let want = brute_force(&w);
    assert!(!want.is_empty());
    same(w.craft_pairs(), &want, "coasting");
    assert!(stats.candidates <= 64, "more than one node's worth of candidates: {stats:?}");
}

#[test]
fn fast_fragments_match_brute_force_after_a_split() {
    // Most of the aircraft still travels together. A few pieces peel away at very
    // different velocities. Large boxes share many cells, including clamped cells.
    for drift in [75.0, -180.0, 500.0] {
        let mut w = World::new();
        let mut cuts = Vec::new();
        for i in 0..256u32 {
            let p = Vec3::new(1_100_000.0 + (i % 16) as Real * 0.2, 3.0, (i / 16) as Real * 0.21);
            w.add_node(p, 1.0, 0.095);
            w.vel[i as usize] = Vec3::new((i % 3) as Real, 0.0, if i % 37 == 0 { -drift } else { drift });
            if i != 0 {
                let k = w.add_beam(i - 1, i, SPEC).index;
                if [1, 19, 92, 241].contains(&i) {
                    cuts.push(k);
                }
            }
        }
        set_flags(&mut w, false, &[true; 256]);
        set_flags(&mut w, true, &[true; 255]);
        w.find_craft_pairs();
        assert!(w.craft_pairs().is_empty());
        for k in cuts {
            w.delete_beam(k);
        }
        // A deletion alone updates vessel IDs at step end. Resend the flags so the
        // search refreshes them immediately, before any integration or solving.
        set_flags(&mut w, false, &[true; 256]);
        w.find_craft_pairs();
        assert_ne!(w.node_vessel(0), w.node_vessel(1));
        let want = brute_force(&w);
        assert!(!want.is_empty());
        for (threads, cell_size) in [(1, 1.0), (2, 0.1), (8, 10.0)] {
            w.threads = threads;
            w.set_cell_size(cell_size);
            w.find_craft_pairs();
            same(w.craft_pairs(), &want, "fast fragments");
        }
    }
}

#[test]
fn a_pair_just_under_the_margin_is_in_and_just_over_is_out() {
    for (gap, listed) in [(0.0099, true), (0.0101, false), (-0.05, true)] {
        let mut w = World::new();
        w.add_node(Vec3::new(0.0, 1.0, 0.0), 1.0, 0.1);
        w.add_node(Vec3::new(0.2 + gap, 1.0, 0.0), 1.0, 0.1);
        set_flags(&mut w, false, &[true, true]);
        w.find_craft_pairs();
        assert_eq!(w.craft_pairs().len(), listed as usize, "gap {gap}");
        if listed {
            let p = w.craft_pairs()[0];
            assert_eq!((p.kind, p.a, p.b), (PAIR_SPHERE_SPHERE, 0, 1));
            assert_eq!(p.margin, CONTACT_SKIN_FOR_TEST);
        }
    }
    // Closing speed widens the margin by |Δv| Δt: 3 m/s over 1/60 s is 5 cm more.
    let mut w = World::new();
    w.add_node(Vec3::new(0.0, 1.0, 0.0), 1.0, 0.1);
    w.add_node(Vec3::new(0.2 + 0.055, 1.0, 0.0), 1.0, 0.1);
    w.vel[1] = Vec3::new(-3.0, 0.0, 0.0);
    set_flags(&mut w, false, &[true, true]);
    w.find_craft_pairs();
    assert_eq!(w.craft_pairs().len(), 1);
    w.vel[1] = Vec3::ZERO;
    w.find_craft_pairs();
    assert_eq!(w.craft_pairs().len(), 0);
}

const CONTACT_SKIN_FOR_TEST: Real = beam_core::contact::CONTACT_SKIN;

#[test]
fn nothing_pairs_inside_one_vessel() {
    // One tangled craft: every feature overlaps others, all in one vessel.
    let mut rng = Rng(0x0e55e1);
    let mut c = random_craft(&mut rng, Vec3::new(0.0, 1.0, 0.0));
    c.cut.clear();
    c.node_flag.iter_mut().for_each(|f| *f = true);
    c.beam_flag.iter_mut().for_each(|f| *f = true);
    let (mut w, _) = spawn(&[c], &[0]);
    w.find_craft_pairs();
    assert!(w.craft_pairs().is_empty());
    assert!(!brute_force(&w).is_empty() || w.craft_search_stats().features > 0);
}

#[test]
fn spawn_order_gives_the_same_pairs_up_to_renaming() {
    let mut tested = 0;
    for seed in 0..200u64 {
        let crafts = random_scene(0x8_4100 + seed);
        let n = crafts.len();
        let forward: Vec<usize> = (0..n).collect();
        let mut rng = Rng(seed);
        let mut shuffled = forward.clone();
        for i in (1..n).rev() {
            shuffled.swap(i, rng.below(i as u32 + 1) as usize);
        }
        let (mut a, base_a) = spawn(&crafts, &forward);
        let (mut b, base_b) = spawn(&crafts, &shuffled);
        a.find_craft_pairs();
        b.find_craft_pairs();
        // Rename b's indices to a's: same craft, same local index.
        let rename = |i: u32, beam: bool| {
            let ci = (0..n).filter(|&c| if beam { base_b[c].1 <= i } else { base_b[c].0 <= i })
                .max_by_key(|&c| if beam { base_b[c].1 } else { base_b[c].0 })
                .unwrap();
            if beam { i - base_b[ci].1 + base_a[ci].1 } else { i - base_b[ci].0 + base_a[ci].0 }
        };
        let mut mapped: Vec<(u32, u32, u32, Real)> = b
            .craft_pairs()
            .iter()
            .map(|p| {
                let (ca, cb) = (p.kind == PAIR_CAPSULE_CAPSULE, p.kind != PAIR_SPHERE_SPHERE);
                let (kind, x, y) = canonical(ca, rename(p.a, ca), cb, rename(p.b, cb));
                (kind, x, y, p.gap)
            })
            .collect();
        mapped.sort_by(|p, q| (p.0, p.1, p.2).cmp(&(q.0, q.1, q.2)));
        let want = a.craft_pairs();
        assert_eq!(mapped.len(), want.len(), "seed {seed}");
        for (m, p) in mapped.iter().zip(want) {
            assert_eq!((m.0, m.1, m.2), (p.kind, p.a, p.b), "seed {seed}");
            // Renaming can swap which capsule the segment test takes first: the gap may differ in
            // the last bit, never more.
            assert!((m.3 - p.gap).abs() <= 1e-12, "seed {seed}: gap {} against {}", m.3, p.gap);
        }
        tested += want.len();
    }
    assert!(tested > 300, "{tested}");
}

#[test]
fn the_step_lists_the_pairs_and_counts_them() {
    let mut checked = 0;
    for seed in 0..20u64 {
        let crafts = random_scene(0x8_4200 + seed);
        let order: Vec<usize> = (0..crafts.len()).collect();
        let (mut probe, _) = spawn(&crafts, &order);
        let (mut w, _) = spawn(&crafts, &order);
        // Random craft spawn deep inside each other, which phase 8.7 ghosts (their pairs leave the
        // list); a recovery cap no overlap here is deeper than one step of keeps every pair listed.
        w.collide.contact = Some((0.5, 1.0e6));
        probe.find_craft_pairs();
        let stats = step_with_rule(&mut w, SubstepRule::DEFAULT);
        assert_eq!(stats.craft_pairs as usize, probe.craft_pairs().len());
        // The step searched the state it started from: the same pairs as the probe.
        same(&w.craft_pairs().to_vec(), probe.craft_pairs(), "step");
        checked += stats.craft_pairs;
    }
    assert!(checked > 0);
}

#[test]
fn a_world_with_no_collide_data_searches_nothing() {
    let mut w = World::new();
    w.add_node(Vec3::new(0.0, 1.0, 0.0), 1.0, 0.1);
    w.add_node(Vec3::new(0.1, 1.0, 0.0), 1.0, 0.1);
    let before = state_hash(&w);
    let stats = step_with_rule(&mut w, SubstepRule::DEFAULT);
    assert_eq!((stats.craft_pairs, stats.search_nanos), (0, 0));
    assert!(w.craft_pairs().is_empty() && !w.vessel.ever);
    let mut x = World::new();
    x.add_node(Vec3::new(0.0, 1.0, 0.0), 1.0, 0.1);
    x.add_node(Vec3::new(0.1, 1.0, 0.0), 1.0, 0.1);
    assert_eq!(state_hash(&x), before);
}

#[test]
fn scenes_with_collide_data_step_alike_on_1_and_8_threads() {
    for seed in 0..6u64 {
        let crafts = random_scene(0x8_4300 + seed);
        let run = |threads: u32| {
            let (mut w, _) = spawn(&crafts, &(0..crafts.len()).collect::<Vec<_>>());
            w.threads = threads;
            let mut pairs = Vec::new();
            for _ in 0..30 {
                step_with_rule(&mut w, SubstepRule::DEFAULT);
                pairs.extend(w.craft_pairs().iter().map(|p| (p.kind, p.a, p.b, p.gap.to_bits())));
            }
            (state_hash(&w), pairs)
        };
        assert_eq!(run(1), run(8), "seed {seed}");
    }
}

#[test]
fn a_spawn_after_the_first_step_gets_its_own_vessel_before_the_search() {
    let crafts = random_scene(0x8_4400);
    let (mut w, _) = spawn(&crafts[..1], &[0]);
    step_with_rule(&mut w, SubstepRule::DEFAULT);
    // A second craft right on top of the first: without fresh ids it would share vessel 0 (or
    // have none) and pair with nothing.
    let mut c = crafts[0].clone();
    c.cut.clear();
    let n0 = w.node_count();
    for i in 0..c.pos.len() {
        w.add_node(c.pos[i] + Vec3::new(0.01, 0.0, 0.0), 1.0, c.radius[i]);
    }
    for &(a, b) in &c.beams {
        w.add_beam(n0 + a, n0 + b, SPEC);
    }
    let flags = vec![true; w.node_count() as usize];
    set_flags(&mut w, false, &flags);
    let stats = step_with_rule(&mut w, SubstepRule::DEFAULT);
    assert!(stats.craft_pairs > 0);
    assert!(w.events.iter().any(|e| e.kind == beam_core::event::EVENT_SPLIT));
    assert_ne!(w.node_vessel(0), w.node_vessel(n0));
}
