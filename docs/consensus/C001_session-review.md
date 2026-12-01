---
type: ConsensusReview
consensus_id: C001
consensus_key: session-review-1
title: "Session consensus review"
created: 2026-12-01
brief_sha256: "953f2b306aa11c5426dcfb3dbcffe58d79977c4f417004213583293b81167b05"
status: round-1
outcome: pending
---

# Consensus Review C001: Session consensus review

Agent recommendations are advisory; the developer decision is separate.

## Shared brief

<!-- tri:consensus-brief -->

# Brief: self-collision inside one craft in a real-time node-beam physics engine

You have no repository access. Answer only from this brief.

## The engine

A deterministic node-beam engine for a KSP-like building game (Rust core compiled to WebAssembly, TypeScript host). A craft (vessel) is point-mass nodes joined by beams (stiff trusses with yield and break), grouped into rigid segments and joined by seams, hinges, sliders and wheel joints. Nodes carry a surface radius; the skin is flagged surface nodes and beams plus triangles for hulls. Everything is f64, deterministic (same hash on 1, 2 and 8 threads and in WebAssembly), fixed step (30 to 240 Hz, substeps), islands solved in parallel. Craft-against-craft collision exists: a broad phase (vessel boxes, coarse capsules, sorted cell-key grid) lists surface-feature pairs from DIFFERENT vessels, solved as push-only contacts with friction after the ground each substep. Sleeping segments and rigid bodies exist. Typical craft: 100 to 2,000 nodes, up to 16 craft awake in one benchmark (about 1,900 nodes, 7,700 beams, budget 6 ms native on 4 threads).

## The gap

Nodes and beams of the SAME vessel never collide. This was a deliberate scope cut ("not planned; add only between separate parts of one craft if crumpling looks wrong"). Observed problems: (1) a landing leg that breaks off early falls through the main ship body; (2) on a crash landing a wing with its root broken folds into and passes through the fuselage. Once a piece is cut loose by a break the pieces become separate vessels and collide as different vessels, but while still joined by any beam, hinge or seam they are one vessel and pass through each other. Also relevant: deployable legs and gear on hinges can swing through their own hull, and a craft folding on itself in a crash.

## Constraints

Deterministic by construction (fixed iteration order, only + − × ÷ sqrt), no frame-time dependence, parallel-safe. Cost matters: collision of different craft is already near budget. Parts are generated lattices, not arbitrary meshes; adjacent parts legitimately touch or overlap at seams, mounts and joints, so naive all-pairs self-collision would fight the structure. Craft may have thousands of beams.

## Questions

1. What is the cheapest correct-enough way to prevent a detached-but-still-joined part (leg, wing, tank, engine) from passing through the rest of its own craft? List concrete options and their cost: part-level collision groups (collide only parts that are far apart in the assembly tree, ignore tree-adjacent parts), per-part capsule or convex proxy shapes, collide only surface nodes against skin triangles of non-adjacent parts, enable self-collision only after a break event or a yield threshold (lazy activation), only for named hazard pairs (leg vs hull, wing vs fuselage), restrict to the last N steps after a break, a swept test against the vessel's own hull only for broken or yielded members, and anything better.
2. How do you decide which pairs of the same craft may collide (adjacency exclusion rules, topological distance in the assembly tree or beam graph, rest-pose distance threshold at spawn) so seams and mounts do not fight?
3. How do you keep it deterministic and parallel-safe if the pair list is built each step (the existing craft-craft search is deterministic and sorted)? Can the existing different-vessel pipeline be reused by treating parts as pseudo-vessels for collision purposes only?
4. Expected performance cost with numbers or orders of magnitude, with and without the cheats, for a 1,000-node craft and for 16 craft awake. Which cheats give 90% of the benefit for 10% of the cost?
5. What are the failure modes (jitter at joints, explosions on rest, tunnelling of fast detached pieces, stuck pieces) and how to test for them?
6. Recommend one design and a smallest first slice that fixes the leg and wing cases, and say what you would not build.

Be concrete and critical.

<!-- /tri:consensus-brief -->

## Round 1

<!-- tri:consensus-round round="1" -->

<!-- tri:consensus-response round="1" participant="codex-gpt-6-luna" model="GPT-6-Luna%20(gpt-6-luna%3B%20effort%3Dhigh)" -->
### codex-gpt-6-luna (GPT-6-Luna (gpt-6-luna; effort=high)) — 2026-12-01

## codex-gpt-6-luna — Round 1

### Recommendation

Use **damage-triggered, part-pair self-collision**. Keep the existing collision geometry: test surface nodes of an activated member against skin triangles on eligible parts of the same craft. Use the existing sorted spatial grid to find nearby candidates, then solve contacts in a stable order.

Activate collision when a member’s supporting beam breaks, or when a beam or joint crosses a chosen yield/deformation threshold. Keep it active while the member remains substantially displaced or damaged; do not turn it off solely because a fixed number of steps elapsed. A time window could end while the wing or leg is still folded into the hull.

Filter pairs using part/joint topology: exclude the same part and directly connected mount or seam neighbors by default. Allow explicit hazard pairs such as leg–hull and wing–fuselage. Add a rest-pose overlap check to suppress contacts that would fight intended mounts.

### Reasoning and evidence

**Facts from the brief:** same-vessel features currently never collide; the craft already has surface nodes, skin triangles, a sorted cell-key grid, deterministic contact solving, joints, and break/yield behavior. Typical craft have up to thousands of beams, and cross-craft collision is already near its budget.

**Proposal and assumptions:** the brief does not specify part identifiers or a collision cost profile. I assume generated parts or rigid segments can be mapped to stable IDs and damage events can identify affected members. This makes the first implementation event-driven: intact regions produce no self-collision work, while only nearby eligible parts contribute candidate contacts. It also targets the observed leg and wing cases while reusing existing contact geometry and solver behavior.

### Options and rough cost

These are scaling estimates, not benchmark results. Actual cost depends on surface-feature counts, active parts, and spatial overlap.

| Option | Likely cost | Assessment |
|---|---:|---|
| Naive all-pairs self-collision | O(S²) surface-feature comparisons per craft | Too costly and too many false contacts; for 1,000 features, already about 500,000 unordered pairs before triangle expansion. |
| Part-level groups with tree exclusions | Low filtering overhead; broad phase still needed | Good foundation, but topology distance alone will miss non-neighbors that are close in rest pose. |
| Per-part capsule or convex proxies | Usually small pair lists | Cheap, but coarse shapes can miss a thin wing entering a fuselage or over-block intended motion. Useful later for broad phase, not my first narrow phase. |
| Surface nodes vs. skin triangles of eligible parts | Broad-phase candidates plus local contact work | Best fit to existing data and observed hull penetrations. |
| Activate only after break or yield | Near-zero added work on intact craft; localized work on damaged craft | Highest-value cost control. Use persistent damage/displacement state, not a short timer alone. |
| Named hazard pairs only | Very low pair enumeration | Effective if authored pair data is reliable; brittle as a universal rule and may miss unexpected folding. |
| Last N steps after a break | Bounded cost | Can stop too early while pieces remain interpenetrated; use only as a cleanup cap or fallback. |
| Swept tests for damaged members against own hull | Additional work only for fast activated members | Useful against tunnelling; start with discrete contacts and add only if the spike demonstrates tunnelling. |

### Pair eligibility and determinism

Use stable part IDs and a deterministic eligibility rule:

1. Exclude features on the same part.
2. Exclude direct structural neighbors and mount/seam pairs by default.
3. Exclude pairs whose rest-pose geometry overlaps intentionally, unless that pair is explicitly marked as a hazard.
4. Consider other parts only when they are in the same spatial cells and the relevant member is activated.
5. Permit explicit exceptions for leg–hull and wing–fuselage pairs.

A bounded graph-distance rule can generalize the neighbor exclusion, but it should not be the only filter: graph distance does not say whether two parts are physically close or whether their overlap is intentional. Rest-pose checks are a practical extra guard.

Build candidates with stable part and feature IDs, sort and deduplicate them, then solve in fixed order. Parallelize over independent islands or use the engine’s existing deterministic contact strategy; avoid unordered concurrent contact accumulation. The cross-craft broad phase can be reused for candidate generation, with parts acting as collision-only proxies. I would reuse its grid and ordering machinery, but not represent every part as a full pseudo-vessel unless that fits the existing APIs cleanly.

### Expected cost

Without measurements, absolute milliseconds would be invented. The useful comparison is candidate scale:

- **Naive, one 1,000-feature craft:** roughly 500,000 unordered feature pairs before triangle work. Sixteen such craft would approach 8 million pairs.
- **Filtered, intact craft:** near zero self-contact narrow-phase work, apart from damage-state checks and any broad-phase bookkeeping.
- **Filtered, damaged craft:** cost scales with activated features and nearby eligible parts, rather than the whole craft. As an illustrative target, if activation covers 50–150 surface nodes and overlap leaves 100–1,000 candidates, the work is hundreds to low thousands of contact candidates per affected craft per step—not a measured prediction.
- **Sixteen awake craft:** the event-driven scheme remains cheap if only a few craft or members are damaged. If all craft activate broad self-collision at once, the work can grow substantially; measure that case before enabling it globally.

The likely best return is **damage-triggered activation + topology exclusions + spatial broad phase**. Together they aim to capture most of the leg/wing benefit without paying for all intact parts every step. The “90% benefit for 10% cost” claim is a hypothesis to test, not established evidence.

### Strongest alternative

Use only coarse per-part proxies, activated after damage. That is simpler and likely cheaper. It may be sufficient for broad blocking, but proxy quality risks either missing the exact penetrations in the brief or creating false contacts around mounts. I would choose it if a quick comparison shows it reliably blocks those cases without joint jitter.

### Material risks and tests

- **Joint jitter or rest-pose explosions:** test intact and lightly loaded craft with near-touching seams, mounts, hinges, and sliders; record contact impulses and energy changes.
- **Tunnelling:** launch a detached or yielded leg/wing at increasing speed through the hull. If discrete contacts fail at supported substeps, add swept tests for activated members.
- **Stuck parts or persistent contacts:** test a leg swinging through its range and a wing folding then recovering; check whether contacts release cleanly.
- **Missed contacts:** vary geometry, orientation, and deformation in the leg–hull and wing–fuselage cases, including after a beam break and under yield without break.
- **Nondeterminism:** compare final state hashes across 1, 2, and 8 threads and in WebAssembly for identical scenarios.

### Smallest falsification spike

Implement one damage trigger, one leg–hull and one wing–fuselage eligible pair, the existing grid-based candidate search, stable sorting, and the existing contact solver. Compare against self-collision disabled using the two observed scenarios, plus intact-seam and fast-crossing checks.

**Success:** both parts are blocked from passing through the hull; intact mounts do not acquire persistent contacts or visibly jitter; repeated runs match hashes across supported thread counts.

**Failure:** either case still passes through at supported substeps, intact joints develop persistent contacts or unstable impulses, or hashes diverge. Any of those results would falsify this first slice and justify investigating proxy geometry, more specific filters, or swept contacts.

### What I would not build first

I would not build global all-pairs self-collision, collision among every part by default, a fixed post-break-only time window, or a general swept-contact system before the discrete spike shows which cases need it.

- Works now: a damage-triggered design and falsifiable first spike are specified.
- Not checked: cost estimates and behavior are reasoned from the brief; no implementation or benchmark was run.
- Next: measure the spike against both damage cases and intact joint scenarios.
<!-- /tri:consensus-response -->

<!-- tri:consensus-response round="1" participant="opencode-opencode-go-deepseek-v4-1-flash" model="DeepSeek%204.1%20Flash%20(Go)%20(opencode-go%2Fdeepseek-v4.1-flash)" -->
### opencode-opencode-go-deepseek-v4-1-flash (DeepSeek 4.1 Flash (Go) (opencode-go/deepseek-v4.1-flash)) — 2026-12-01

# Contribution — opencode-opencode-go-deepseek-v4-1-flash

## 0. Verified facts vs assumptions

**Verified from brief:** separate-vessel collision already exists and is deterministic/sorted/parallel-safe (vessel boxes → coarse capsules → sorted cell-key grid → push-only + friction, after ground each substep); parts are generated lattices (nodes, beams, some hull triangles); rigid segments + seams/hinges/sliders/wheels; 100–2,000 nodes, 1,900 nodes / 7,700 beams / 16 craft / 6 ms on 4 threads; same-vessel pairs are entirely unhandled today.

**Assumptions (flag if wrong):** (a) the vessel-vessel contact solve already crosses island boundaries (needed for two vessels in different islands), so a new cross-part contact can reuse that path; (b) every part exposes either hull triangles *or* enough surface nodes+beams to build a capsule skin — many generated parts likely have no triangles; (c) a part's "surface" is a stable, spawn-time set; (d) most flight time has zero breaks, so an idle self-collision pass costs nothing.

---

## 1. Recommendation

**Decompose the vessel into collision *parts* and reuse the existing different-vessel pipeline as if parts were pseudo-vessels, but gate it per-pair and per-contact rather than gluing everything on.**

Four mechanisms, in order of importance:

1. **Part graph + admissible part pairs** (cheap prefilter): parts as vertices, seams/hinges/sliders/wheels/beams as edges. A part-pair is *eligible* only if assembly-graph distance > `D_min` (start `D_min = 0`, i.e. only exclude directly-jointed pairs), then further gated by arming (below).
2. **Joint-region exclusion, not whole-part exclusion.** For every connector between two parts, define an exclusion volume (sphere/box at the anchor, radius = built-in overlap + margin). Individual *contacts* inside it are skipped; the rest of the two parts may still collide. This is the single most important correctness rule — whole-part exclusion is what makes the wing pass through the fuselage.
3. **Arm-on-separation latch.** At spawn, measure each part-pair's surface separation `d0`. If `d0 < clearance`, the pair is *disarmed* (legit rest overlap at a mount). Latch it armed the first time the pair separates beyond `clearance`, or on a break/yield/actuation event. Armed state is monotonic and stored in a part-pair table keyed by sorted part IDs (deterministic). This turns a deployable leg from "permanently excluded because it hinges in the hull" into "excluded only until it first swings clear, then collides everywhere except the hinge volume."
4. **Narrow phase = sphere-vs-capsule (surface beams) and sphere-vs-triangle (hull), push-only + friction, swept for flagged fast members.** Reuse contact solver; add a swept (previous→current) test only for features belonging to a part with an armed/fast/broken flag.

**Lazy activation is a second gate, not the core:** run the self pass for a vessel only when it has an armed or recent-event part pair. Normal flight and the 16-vessel benchmark (no breaks) pay ~0. Crash/deploy pays for one vessel.

**Smallest first slice that fixes both cases:** parts + part graph + joint-region exclusion + arm-on-separation for leg↔hull and wing↔fuselage, surface nodes vs skin (capsule, triangle where present), no CCD yet, lazy-gated. This covers leg-swing, leg-break-still-joined, and wing-root-fold. Actuation (hinge/slider moved) is an arming trigger so deployable gear is covered without a break.

**Would not build (yet):** always-on all-pairs self-collision; per-part convex hulls (low payoff for lattices, new non-determinism risk); topological distance as the *only* filter; a second solver; global CCD; true mesh self-intersection.

---

## 2. Options and cost (question 1)

| Option | Cost | Verdict |
|---|---|---|
| Part-level groups, exclude tree-adjacent parts | tiny pair gen; big false-negative (adjacent wing root vs fuselage excluded) | necessary prefilter, **insufficient alone** |
| Per-part capsule/convex proxy | parts ~tens → hundreds of cheap tests | good *first cull* only; thin/concave parts leak or block |
| Surface nodes vs skin triangles/beams of non-adjacent parts | scales with admitted part-pair surface density; ~10s of ns per narrow test | **the correct narrow phase**; reuse it |
| Lazy activation after break/yield | 0 idle; cost only on events | **highest value/10%-cost** |
| Hazard pairs only (leg↔hull…) | trivial | brittle vs generated lattices; use as *arming tag*, not the geometry |
| Last N steps after break | tiny | useful *budget cap*, not a correctness story |
| Swept hull test for broken/yielded members | per-flagged-feature only | **needed** to stop fast detached tunnelling |
| Joint-region exclusion + arm-on-separation (mine) | one-time `d0` table + per-contact anchor test | **recommended alternative to coarse grouping** |

---

## 3. Pair admission rules (question 2)

- **Graph distance** from BFS over the assembly graph (unweighted; optionally weight by rest length) — prefilter and cost control, not the safety rule.
- **Spawn separation `d0`** between part surfaces (or between their surface-feature sets via the same grid) — decides initial arm state.
- **Arm latch** — pair becomes collidable when it separates past `clearance`, or a break/yield/actuation touches either part. Monotonic, so no rest oscillation between "excluded" and "colliding."
- **Joint-region exclusion** — per contact, skip if both closest points lie in an anchor exclusion volume for any direct connector between the two parts. This is what stops seams/mounts fighting without blinding whole parts.
- **Feature-level skip for coincident skin** — surface features that are coincident at spawn at a mount (e.g. two lattice faces bolted together) are skipped permanently *only inside the joint volume*; elsewhere they collide.

So: seams don't fight because their *interface region* is excluded; a wing doesn't pass through a fuselage because only the root interface is excluded.

---

## 4. Determinism and parallelism (question 3)

**Yes — reuse the different-vessel pipeline by treating parts as pseudo-vessels.** That is the cheapest route to determinism and parallel safety because the existing pipeline is already sorted and island-aware, and it already must solve cross-island contacts (two vessels in different islands).

Rules to preserve determinism:
- Iterate parts by stable ID; generate part pairs in sorted `(i<j)` order; generate feature pairs in sorted `(featureIdA, featureIdB)` order; dedup via sorted key.
- Preallocate one output slot per candidate pair; parallel narrow phase writes slot `k`, never accumulates into shared floats. Then sort contacts by canonical key before solve. Do **not** parallel-accumulate impulses/indexes whose float order would vary.
- Arm-latch and `d0` tables are written only by the owning vessel's pre-pass, in part-ID order — no thread races, no dependence on scheduling.
- Assign each self-contact to the same island/contact pass that already handles cross-vessel contacts; keep its position in the substep order fixed (after ground, deterministic tie-break).
- Keep the lazy-activation *set selection* deterministic: pick active vessels by a stable priority (e.g. event step, then vessel ID), not by wall-clock or thread completion, if you ever budget-cap it.

Risk to call out: if the existing cross-vessel solve accumulates into shared node state in nondeterministic order, reuse inherits that bug; verify with the 1/2/8-thread + wasm hash test before trusting the reuse.

---

## 5. Performance (question 4) — estimates, not measured

Basis: 1,000-node craft ≈ 400–600 surface nodes, ~800–1,200 skin features; 16-craft benchmark ≈ 1,900 nodes total.

- **Idle / normal flight, no breaks (lazy):** ~0 ms added. 16 awake craft → still ~0. **This is the dominant cheat.**
- **One craft active, few admitted part pairs (leg-hull, wing-fuselage):** broad phase reuses the existing grid (shared cost); narrow phase on maybe 200–1,000 candidate sphere-capsule/triangle pairs → **~0.05–0.3 ms** on 4 threads. Well inside 6 ms.
- **One craft fully crumpled (many parts overlapping):** candidate pairs approach local O(n²) in the contact zone; **~1–3 ms**. Acceptable for a single crashing craft.
- **16 craft all crumpling simultaneously (worst, unrealistic):** tens of ms — over budget. Mitigate with a deterministic per-step active-vessel cap, not with always-on.

**90%/10% set:** lazy activation + part-graph prefilter + joint-region exclusion + sphere-capsule/triangle narrow phase + swept test for flagged fast features. That captures the leg and wing cases at near-zero idle cost. Skip: always-on, all-pairs, per-part convex hulls, global CCD.

---

## 6. Failure modes and tests (question 5)

| Failure | Cause | Test |
|---|---|---|
| Jitter at joints | contacts at seam interface | joint exclusion volume; 10k-step rest craft: node drift/K energy below tolerance |
| Explosion on rest | spawn overlap generates huge push | arm-disarm (`d0`), clamp max push velocity, restitution 0; assert no NaN, bounded v |
| Tunnelling of fast detached part | discrete sphere-triangle at high speed | high-speed dropped leg: max penetration between steps < node radius; verify CCD path |
| Stuck/tangled pieces | push-only + deep penetration | penetration slop + relaxation; assert separation recovers over N steps |
| Wing still passes through | whole-part exclusion too coarse | geometric inside/outside test of wing nodes vs fuselage triangles each step |
| Nondeterminism | unordered hash/parallel float accumulation | same state hash on 1/2/8 threads and wasm |
| Perf regression | active pass too broad | 16-vessel benchmark median step time unchanged when no events |
| Limit cycle | two contacts fighting | sleeping threshold; energy must decay |

Add a fuzz scenario: random breaks + random hinge moves, assert no NaN, bounded velocities, no permanent interpenetration.

---

## 7. Strongest alternative

**Always-on, part-level collision with bind-pose exclusion and no lazy gate.** It is simpler (constant workload, no arm-latch state, one code path) and removes the "did we arm it?" reasoning. It loses on cost (every vessel, every step) and on jitter risk at every mount, and it does *not* solve the wing case better — it still needs joint-region exclusion. My design is this alternative plus three cheap refinements (lazy gate, arm-latch, per-contact exclusion). If determinism/profiling shows the arm-latch is error-prone, fall back to always-on **but keep per-contact joint exclusion** — that is the non-negotiable part.

---

## 8. Material risks

- **Reuse assumption (§0a/§0b) is the big one:** if cross-island contact solve is not already deterministic, or if most parts have no triangles, the plan needs sphere-capsule as the primary narrow phase and a determinism fix first.
- **Joint volume tuning:** too small → seam jitter; too large → real collisions near joints missed. Needs a per-connector radius derived from built-in overlap at spawn, not a global constant.
- **Arm-latch correctness:** a part that must collide immediately at spawn without having separated (rare) needs an explicit event tag; otherwise it is a false negative.
- **Budget under mass crumple** is the real perf cliff, not the single leg/wing case.

---

## 9. Confidence

- Architecture (pseudo-vessels + reuse pipeline): **high**.
- Joint-region exclusion as the fix (vs whole-part grouping): **high**.
- Arm-on-separation latch: **medium-high** (small deterministic state, but needs careful event tagging).
- Cost numbers: **medium** — directional only, unmeasured.
- Lazy activation sufficiency for all reported cases: **medium** — needs actuation as a trigger, not just breaks.

---

## 10. Smallest falsifying spike

**Headless Rust, one craft, no rendering.** Implement parts + part graph + joint-region exclusion + arm-latch; sphere-capsule/triangle narrow phase; lazy gate; no CCD. Scenarios: (1) leg hinge swing into hull; (2) break one leg beam, drop; (3) break wing root with torque.

**Success:** in all three, no part node penetrates the hull skin (penetration < node radius) by 0.5 s, with step time increase < 0.5 ms for the one active craft on 4 threads; state hash identical across 1/2/8 threads and wasm; 10k-step rest craft drift < tolerance; idle 16-craft benchmark unchanged.

**Failure (falsifies):** seam jitter or explosion at rest, penetration persists after activation, active craft adds > 2 ms, or nondeterministic hash — any of these sends the design back to always-on + per-contact exclusion, or to sphere-capsule-only narrow phase, before touching the game.
<!-- /tri:consensus-response -->

<!-- tri:consensus-response round="1" participant="claude-claude-haiku-5-5" model="Claude%20Haiku%205.5%20(claude-haiku-5-5%3B%20effort%3Dhigh)" -->
### claude-claude-haiku-5-5 (Claude Haiku 5.5 (claude-haiku-5-5; effort=high)) — 2026-12-01

**Participant:** claude-claude-haiku-5-5 · **Consensus:** C001 · **Round:** 1

**Recommendation in one line:** Treat each rigid segment as a pseudo-vessel for self-collision. Exclude only the surface-feature pairs that touch at spawn, tag each exclusion to the seam or joint that justifies it, and lift the exclusion when that joint breaks or the pair leaves its rest band. Reuse the craft-craft contact pipeline.

**Basis:** I have no repository access. Everything below about the engine comes from the brief. Anything I infer is marked as an assumption.

## Facts (from the brief) vs. assumptions (mine)

**Brief facts, not verified by me:**
- Same-vessel nodes and beams never collide, by deliberate scope cut.
- Observed: a broken-off leg falls through the hull; a wing with a broken root folds through the fuselage.
- Pieces joined by any beam, hinge or seam count as one vessel. Different vessels already collide via a sorted, deterministic broad phase.
- Determinism must hold on 1, 2, 8 threads and WebAssembly. Only + − × ÷ sqrt are allowed.
- Benchmark: up to 16 craft, about 1,900 nodes total (about 120 per craft on average), 6 ms native budget on 4 threads.

**My assumptions:**
- A 1,000-node craft has about 40 segments, about 150 surface nodes and about 400 skin triangles.
- Narrow node-vs-triangle test costs about 30–50 ns natively.
- A beam-connected craft is already one solver island, so self-contacts add no island edges. This needs checking.
- A rest pose exists at spawn to compute rest distances from.
- The existing pipeline can take a pair filter and does not hard-code "different vessel" in its sleep or friction logic. This needs checking.

## Q1. Options and costs

| Option | Fixes leg? | Fixes wing root? | Steady cost | Verdict |
|---|---|---|---|---|
| Tree-distance groups (ignore tree-adjacent parts) | No. The leg stays tree-adjacent to the hull after it breaks, so the pair stays ignored. | No, same reason | ~0 | Reject as primary rule |
| Per-part capsule or convex proxies | Enabler only | Enabler only | Negligible | Use as broad-phase filter |
| Surface nodes vs skin triangles of other segments | Yes, if the pair is not excluded | Yes | Proportional to overlapping proxies | Narrow phase of the recommendation |
| Lazy activation on break or yield | Yes, at the break | Yes, if the root breaks | Zero until an event | Strongest alternative (see below) |
| Named hazard pairs (leg–hull, wing–fuselage) | Yes | Yes | Zero | Fallback for a first demo only; does not generalise to player-built craft |
| Only N steps after a break | Partly | Misses later folding | Zero | Reject |
| Swept test of flagged members vs own skin | Yes, for tunnelling | Yes | Proportional to flagged count | Slice 2, if tunnelling appears |

Topology cannot answer the question that matters: is this mount still the one holding the part? Only live joint state and geometry can.

## Q2. Deciding which same-craft pairs may collide

Use geometry plus live joint state, not static topology:

1. **Spawn-time rest-touch set.** For each cross-segment feature pair whose rest distance is below `r_touch` (a fraction of the surface radius sum plus seam tolerance), store the pair with the ID of the seam or joint that created it. Build it in sorted ID order.
2. **Runtime exclusion.** A stored pair is excluded only while its tagging joint is intact and its current distance stays within a band of its rest distance (`|current − rest| < δ_in`).
3. **Lift with hysteresis.** Lift the exclusion when the tagging joint breaks, or when displacement exceeds `δ_out`, with `δ_out > δ_in` so the pair does not flicker.
4. **Beam-hop rule.** Exclude feature pairs within 2 beam hops across a segment boundary, since those are structural neighbours.

Why this works for both failure cases: the leg's mount seam is tagged. When the mount breaks, the leg–hull exclusion lifts and the leg can collide with the hull. A folded wing leaves its rest band, so its contacts become active even if no joint breaks.

## Q3. Determinism, parallelism and reuse

- Build the pair list each substep from integer-sorted segment and feature IDs. Make pair identity the tuple (segA, featA, segB, featB). Key warm-start impulses on that tuple, not on array index, or stale impulses will be applied to the wrong pairs.
- Apply lift events in the serial phase at substep boundaries so every thread count sees the same event order.
- Broad phase can stay serial (about 40 segment proxies). If parallelised, do it per island with a merge by key.
- Reuse: yes. Treat segments as pseudo-vessels for broad phase, contact generation and friction, and add the exclusion filter in pair generation. Check that sleep and wake logic keys on vessel IDs, because a segment-level pseudo-vessel may wake or sleep the wrong thing.

## Q4. Cost (order-of-magnitude estimates, unmeasured)

Per substep, native, 1,000-node craft, using the assumptions above:

| Variant | Narrow tests per substep | Estimated cost |
|---|---|---|
| All surface × skin, no broad phase | about 60,000 | 2–3 ms |
| Vessel-level broad phase, no exclusion | about 3,000–6,000 | 0.1–0.3 ms |
| Segment proxies + rest-touch exclusion (steady state) | about 0–100 | under 5 µs narrow, plus microseconds broad |
| Event-gated (off until break or yield) | 0 | about 0 |
| Flagged-member swept test, 2–5 members | about 800–2,000 | 30–80 µs |

For the 16-craft benchmark, average craft size is about 120 nodes, so full naive self-collision is small (roughly 10 µs per craft). The stress case is the 1,000-node craft, not the benchmark. Craft-craft cost is not in the brief, so I cannot give self-collision's share of the 6 ms budget.

**90/10:** Rest-touch exclusion with segment proxies removes almost all steady-state narrow tests. That is most of the benefit for little cost. Add the flagged-member test only if tunnelling appears. Event gating is cheapest, but it misses folds with no break.

## Q5. Failure modes and tests

| Failure | Likely cause | Test |
|---|---|---|
| Seam jitter | No hysteresis, so contacts toggle at the band edge | Count seam contact on/off flips per second on a settled craft; expect zero |
| Explosion on rest | Spawn-time overlap larger than `r_touch`, causing violent push-out | 10 s rest test: max speed and kinetic energy must not grow |
| Tunnelling | Detached leg moving fast through a thin hull at a 30 Hz step | Drop test at terminal speed; measure penetration depth |
| Stuck pieces | Active contacts pinch a part between two of its own segments, or a stale exclusion holds a part sunk in the hull | Fold a leg into the hull; it must be pushed out |
| Sleep regression | Self-contacts keep a craft awake, or wake a sleeping segment | Settled craft must sleep within N steps |
| Non-determinism | Thread-order or array-index bugs | Hash at 1, 2, 8 threads and WebAssembly |
| Wrong warm start | Impulses keyed by array index | Compare penetration and energy with warm start on and off |

## Q6. Recommendation and smallest first slice

**Design:** segment pseudo-vessels, spawn-time rest-touch exclusion tagged to joints, hysteresis lift, reusing craft-craft contacts.

**Slice 1** (fixes the leg and wing cases):
1. At spawn, compute cross-segment feature pairs within `r_touch` and tag each with its seam or joint ID. Store sorted.
2. Each substep, generate same-craft, cross-segment pairs, filter by the tagged exclusion, and feed the survivors into the existing narrow phase and friction, keyed by the pair tuple.
3. Lift an exclusion on joint break or when displacement exceeds `δ_out`.
4. Scenario tests: leg break, wing-root break, rest, determinism.

**Slice 2, only if needed:** hinge-tagged exclusion or a hinge angle limit for gear that swings through its own hull.

**Slice 3, only if needed:** swept test for flagged members, for tunnelling.

**I would not build:**
- All-pairs node-to-node self-collision. It is too costly and fights the lattice seams.
- Tree-distance blanket exclusion as the main rule. It hides exactly the partial-mount failure.
- Per-part convex decomposition. It costs authoring time and buys little over surface features.
- Named hazard pairs as the main mechanism.
- Continuous collision detection for every feature.
- A separate self-collision solver. Reuse the existing one.

## Strongest alternative

**Event-gated (lazy) activation:** keep self-collision off until a break or yield event, then activate the pairs near that event. Steady cost is zero, and it avoids always-on contacts that could add solver iterations or disturb sleep.

**Why I did not choose it:** it misses folds and swings with no break (a wing folding within intact beams, gear on a hinge). It also needs the same rest-touch set to know which pairs to activate, so it is a subset of my design. If the spike shows always-on cost is too high, fall back to event gating with the same exclusion set.

## Material risks

- **Tuning `r_touch`, `δ_in` and `δ_out`.** Too large lets real penetration through; too small causes seam jitter or spawn explosions. This is the main risk.
- **Lattice seams with rest distance above threshold** will push apart at spawn. Mitigation: run the rest test before any other.
- **Sleep and island assumptions** may be wrong (see assumptions).
- **The cost share of craft-craft collision** is unknown, so the budget argument is unverified.
- **Pseudo-vessel reuse** may leak vessel-level assumptions into the pipeline.

## Confidence

- Architecture direction (local exclusion, lift on break or fold): **about 0.7**
- Specific thresholds: **about 0.3**; they need tuning
- Cost numbers: **about 0.3**; order of magnitude only
- Determinism plan: **about 0.8**, given the existing sorted pipeline is reused

## Smallest falsifying experiment

Build a headless harness with a 1,000-node test craft (or a reduced generated one), with no UI.

- **A. Leg:** sever the mount beams at t = 1 s while the leg is above the hull. Run 5 s. Measure the maximum penetration of leg surface nodes into hull skin, as a fraction of surface radius.
- **B. Wing root:** crash-rotate the craft with the root beams broken. Measure wing-into-fuselage penetration.
- **C. Rest:** an intact craft resting on the ground for 10 s with no breaks. Measure seam flip rate, maximum speed and kinetic energy.
- **D. Determinism:** hash state after 5 s at 1, 2, 8 threads and in WebAssembly.
- **E. Cost:** native per-substep self-collision time on the 16-craft benchmark and on the 1,000-node craft. Run timed checks through `daxur queue run`, per the IAE timed-run rules.

**Success:** A and B penetration stays under one surface radius and does not grow after 1 s. C shows zero seam flips after settling, with speed and energy not growing. D hashes are identical. E self-collision is under 10% of the frame budget on the 1,000-node craft.

**Failure and what it means:**
- A or B fails even with exclusion lifted: the pseudo-vessel filtering or the pair generation is wrong, which falsifies the core claim.
- C fails: tune hysteresis or `r_touch`. If it cannot be tuned, the rest-touch approach is wrong.
- E fails: switch to event-gated activation (the strongest alternative).
- D fails: the pair keying or event ordering is not deterministic; fix before anything else.
<!-- /tri:consensus-response -->

<!-- tri:consensus-response round="1" participant="agy-gemini-4-hydrogen" model="Gemini%204%20Hydrogen%20(gemini-4-hydrogen-high%3B%20effort%3Dhigh)" -->
### agy-gemini-4-hydrogen (Gemini 4 Hydrogen (gemini-4-hydrogen-high; effort=high)) — 2026-12-01

**Participant:** `agy-gemini-4-hydrogen` (Round 1)

---

### Verified Facts vs. Assumptions

* **Verified Facts (from brief):**
  * Deterministic `f64` node-beam engine (Rust -> WASM + TS host), fixed step 30–240 Hz with substeps, islands solved in parallel, identical hash on 1/2/8 threads and WASM, only `+ - * / sqrt`.
  * Craft = point-mass nodes (with surface radius) joined by beams (yield and break), grouped into rigid segments joined by seams, hinges, sliders, and wheel joints. Skin = flagged surface nodes/beams + hull triangles.
  * Existing craft-craft collision: broad phase (vessel boxes, coarse capsules, sorted cell-key grid) finds surface-feature pairs from different vessels, solved deterministically as push-only contacts with friction after ground each substep. Sleeping segments/bodies exist.
  * Scale & budget: typical craft 100–2,000 nodes; benchmark 16 craft awake (~1,900 nodes, 7,700 beams) in 6 ms native on 4 threads; different-vessel collision is already near budget.
  * Bug causes: same-vessel nodes/beams never collide, so partially broken legs/wings (still attached by any beam, hinge, or seam) and swinging hinged gear pass through their own hull. Parts are generated lattices that overlap legitimately at seams/mounts/joints.
* **Assumptions (explicit):**
  * A 1,000-node craft has ~350–450 surface nodes, ~500–700 surface triangles/beams, ~30–50 parts, and runs ~2–4 substeps per step.
  * Existing different-vessel broad phase skips inserting surface features of a craft into the cell-key grid unless its vessel AABB overlaps another vessel.
  * A single `f64` node-triangle or node-capsule narrow-phase check costs ~40–100 ns on 1 native thread; spatial-hash + exclusion filtering costs ~10–25 ns per candidate pair.
  * "Broken off early" and "root broken" mean a seam/joint is partially compromised (some beams broken/yielded, >=1 beam/hinge still intact), keeping the craft a single vessel.

---

### Recommendation

Adopt **Lazy Dynamic Collision-Group Splitting** (pseudo-vessels created only across broken/yielded boundaries and active joints) **reusing the existing different-vessel pipeline**, paired with **intact-1-hop + spawn-time seam-overlap exclusion** and **per-substep depenetration clamping**.

#### Direct Answers to Brief Questions

1. **Q1 — Options & Cost Comparison:**
   * **Part-level collision groups (ignore tree-adjacent parts):** *Insufficient.* Both observed bugs (wing with partially broken root; hinged leg) involve parts at tree-distance = 1 to the fuselage. Ignoring distance-1 parts leaves both bugs unfixed; including them without finer exclusion fights the seam.
   * **Per-part capsule/convex proxy shapes alone:** *Very cheap (`O(1)` narrow phase), too inaccurate alone.* Great for broad/mid-phase culling (already present as coarse capsules), but capsules either falsely overlap mounts or miss thin wing edges slicing cylindrical hulls.
   * **Surface nodes vs. skin triangles (always-on, non-adjacent parts):** *Accurate for closed hulls, too slow always-on.* Same-craft non-adjacent parts sit centimeters apart every substep, flooding the cell-key grid; also misses open truss-vs-truss legs unless surface beams are tested.
   * **Lazy activation (break / yield / active hinge):** *Near-zero steady-state cost.* Essential, but must split sub-branches at the *compromised* seam/hinge rather than waiting for full disconnection.
   * **Named hazard pairs (`leg vs hull`, `wing vs fuselage`):** *Cheap, too brittle.* Breaks on custom player assemblies (radial tanks, boosters, rovers, multi-stage folds).
   * **Last N steps after break:** *Broken.* Slow dangling folds and unlocked hinges exceed N steps and still clip through.
   * **Swept CCD for broken/yielded members:** *Wrong solver family.* Existing solver is substepped push-only contacts; swept tests don't solve sustained resting contact and duplicate narrow-phase geometry.
   * **Recommended Hybrid:** Lazy collision-group splitting + reused cell-key/coarse-capsule broad phase + surface-node vs. skin-triangle/surface-beam narrow phase + seam-neighborhood exclusion.

2. **Q2 — Adjacency & Seam Exclusion Rules:**
   * Do **not** exclude by `part_tree_distance <= 1` (breaks hinged legs and partially-broken roots).
   * Do **not** exclude by large node-graph hop count `K >= 3` (on a coarse 3-beam landing leg, the foot gets excluded from the hull!).
   * Exclude `(node u, feature F)` iff **either**:
     1. **Runtime 1-hop intact rule:** `u` is currently connected by a **1-hop intact, unyielded** beam or joint pin to any vertex of `F` (prevents a node colliding with its own incident triangles/beams or direct hinge pin), **OR**
     2. **Spawn-time seam-overlap set:** At craft spawn/attach, run one rest-pose broad-phase check and record `(u, F)` into a craft-local sorted exclusion list/hashset if `rest_dist(u, F) < r_u + r_F - tol` **and** `rest_hop_dist(u, F) <= 2` (or `F` lies within a small seam/mount radius of a joint/seam anchor).
   * Why this works: legitimate seam/mount overlaps are frozen out without `O(N^2)` state, non-penetrating stowed legs/wingtips remain collidable, and broken beams stop protecting separated parts.

3. **Q3 — Determinism, Parallelism & Pipeline Reuse:**
   * **Yes, reuse the different-vessel pipeline via collision groups (`collision_group_id`)**, but **do not** make every part a permanent pseudo-vessel (turning 16 craft into ~300+ pseudo-vessels explodes AABB/grid work).
   * **Dynamic splitting:** Flood-fill rigid segments across *intact, unyielded, locked* seams/joints at a deterministic barrier (end of substep/step, canonical `(vessel_id, segment_id, node_id)` order).
     * Intact craft = **1 collision group** (`group_id = vessel_id`).
     * 1 broken/yielded seam or unlocked/moving hinge = **2 collision groups** (the active limb/wing vs. the rest of the craft).
   * **Broad-phase integration:** Enter a craft into the cell-key grid if `(vessel AABB overlaps another vessel) OR (vessel.group_count > 1)`. Replace `vessel_a != vessel_b` with `group_a != group_b`. Only when `vessel_a == vessel_b` run the deterministic exclusion check (`O(1)` skip for different vessels).
   * **Parallelism & determinism:** Keep the existing sorted cell-key grid and canonical contact sort `(min_group, min_feat, max_group, max_feat)`. Because same-vessel contacts only couple nodes already inside that vessel's structural island, they do not merge external islands and stay deterministic across 1/2/8 threads and WASM using only `+ - * / sqrt`.

4. **Q4 — Estimated Performance Cost (Orders of Magnitude):**
   * **No cheats (always-on all-pairs, 1,000-node craft):** ~400 surface nodes x 600 skin features = ~240,000 checks/substep -> **~12–24 ms/substep** (exceeds 6 ms total budget by 2–4x on one craft).
   * **Always-on spatial hash across all parts (no lazy activation):** Tight craft packing puts ~10–30 non-adjacent neighbor features per query -> ~4,000–12,000 candidate pairs/substep on a 1,000-node craft (**~0.3–1.2 ms/substep** 1T; **~1.2–4.8 ms** at 4 substeps). Across 16 awake craft (~750 surface nodes), ~7,500–20,000 candidates/substep (**~0.5–2.0 ms/substep** on 4T), breaking the already near-budget 6 ms limit while craft are intact.
   * **With recommended cheats (lazy group splitting + coarse-capsule mid-phase):**
     * *Intact craft steady state (16 craft):* **< 0.002 ms/substep** (one boolean/group-count check per vessel + hinge-active check).
     * *1,000-node craft with 1 broken wing or deploying leg (30–40 surface nodes):* Coarse capsules cull ~85–95% of the fuselage -> ~50–300 candidate pairs, ~5–30 contacts -> **~0.01–0.05 ms/substep** 1T (**~0.04–0.2 ms** for 4 substeps).
     * *16 craft awake, 4 simultaneously crashing (~300 active nodes):* **~0.05–0.25 ms/substep** on 4 threads (**~0.2–1.0 ms** over 4 substeps).
   * **90/10 Cheats:** (1) Lazy dynamic group splitting (eliminates >95% steady-state cost), (2) Coarse-capsule mid-phase culling (reused), (3) Spawn-time seam-overlap + 1-hop exclusion (avoids runtime graph walks).

5. **Q5 — Failure Modes & Verification Tests:**
   * *Jitter at surviving beams/hinges:* Surviving root beam pulls nodes together while self-contact pushes apart -> *Test:* Break 80% of wing root beams, apply cyclic load, assert contact-impulse variance and nodal KE decay rather than growing or snapping remaining beams.
   * *Explosions on rest / activation pop:* Pre-existing compression overlap at a seam pops violently the instant a beam yields -> *Test:* Compress stacked/mounted parts under 5g, trip one seam yield threshold, assert max separation impulse/velocity spike stays below threshold (mitigate by clamping per-substep depenetration and adding any currently-overlapping low-velocity pair at split time to the craft's exclusion set).
   * *Tunnelling of fast detached/whipping tips:* High crash speed or angular whip skips zero-thickness hull triangles (`|v_rel| * dt_sub > r_node`) -> *Test:* 150 m/s crash landing + fast hinged wing-fold; if tunnelling occurs, add deterministic speculative contact margin `clamp(-v_n * dt_sub, 0, max_margin)` (using only `+ - * / sqrt`).
   * *Stuck pieces (back-face capture / truss scissoring):* Node pushed past hull midplane gets trapped inside; thin leg beam passes between sparse hull nodes -> *Test:* Place broken leg node slightly inside hull skin and verify outward-normal push ejects it; crash an open-truss leg onto a truss boom to verify surface-beam (capsule) coverage.
   * *Thread/WASM divergence:* Hash full kinematic state after crash + hinge deploy on 1, 2, 8 threads and WASM; require exact `f64` hash equality.

6. **Q6 — Smallest First Slice & What Not To Build:**
   * **Smallest First Slice:**
     1. Compute spawn-time `seam_overlap_set` (rest-penetrating pairs within `<= 2` hops of a seam/joint) + `1-hop intact` filter.
     2. Add `collision_group_id` per segment, recomputed via deterministic flood-fill whenever any beam/seam breaks/yields past threshold or a hinge/slider unlocks.
     3. Route craft with `group_count > 1` into the existing sorted cell-key broad phase (`group_a != group_b`), applying the same-vessel exclusion filter and clamped push-only contacts (surface nodes vs. hull triangles + surface-beam capsules).
   * **What NOT to Build:** Continuous swept CCD/TOI narrow phase; permanent per-part pseudo-vessels; hand-authored hazard-pair tables; fixed N-step break timers; `O(N^2)` per-pair dynamic hysteresis tables; intra-segment self-collision for unbroken monolithic parts in slice 1.

---

### Reasoning and Evidence

The brief establishes two tight constraints: (1) different-vessel collision is *already near the 6 ms / 4-thread budget*, and (2) the observed failures occur specifically when a part is *compromised or hinged* while still connected (`>= 1` beam/hinge/seam). Paying continuous self-collision cost on intact rigid/stiff trusses wastes budget where deformation cannot cause self-intersection. Conversely, coarse tree-adjacency filtering fails both primary scenarios because a hinged leg and a partially-broken wing are topologically adjacent (`distance == 1`) to the fuselage. Dynamic flood-fill splitting solves both problems uniformly: intact structures collapse into one collision group (zero cost), while any broken/yielded seam or active joint exposes the detached branch to the exact sorted, deterministic pipeline already built for different vessels.

---

### Strongest Alternative

**Per-Vessel Island-Local Coarse-Capsule Self-Collision (no global cell-key injection):**
When a craft has an active break/hinge, solve self-collision *inside that vessel's parallel island* using only per-segment coarse capsules (plus hull spheres) against non-1-hop segments, instead of injecting pseudo-vessels into the global different-vessel cell-key grid.
* *Why it's strong:* Zero impact on global broad-phase sorting, embarrassingly parallel per island, and `O(1)` narrow phase.
* *Why the recommended design wins:* Coarse capsules alone misrepresent flat wings, hollow bays, and tapered fuselages (causing false snagging or slicing), and duplicating a separate island-local broad/narrow phase violates the brief's goal of reusing the deterministic surface-feature pipeline.

---

### Material Risks

1. **Broad-phase budget spike during multi-craft pileups:** If 8+ craft crash simultaneously and each splits into 15+ groups, pseudo-vessel AABB/cell-key counts spike (~120+ groups) right when different-vessel contacts are also maximal. *Mitigation:* Cap maximum active split groups per craft by merging adjacent intact segments within the same broken sub-branch (each sub-branch = 1 group, not 1 group per segment).
2. **Coarse-meshed or stowed deployable gear:** If a stowed leg starts *physically clipping* its fuselage bay at spawn (within `<= 2` hops or rest-penetrating), the spawn-time exclusion set would permanently disable collision between those specific features even after deployment. *Mitigation:* Require craft spawns to have non-clipping clearances outside `1-hop` joint pins, or bound spawn-time exclusion strictly to `dist_to_seam_anchor < R_seam`.
3. **Unbroken monolithic truss folding:** If a single huge part (with no internal seam/joint) bends >90° plastically without any beam *breaking* or hitting the yield-split threshold, flood-fill across seams alone won't split it. *Mitigation:* Include yielded-beam thresholds in the split-boundary rule so plastic hinges inside a single part also partition into two groups.

---

### Confidence

* **Architecture & Determinism (High):** Dynamic flood-fill collision groups + sorted cell-key reuse + 1-hop/spawn-overlap exclusion directly matches the engine's existing primitives and determinism rules.
* **Exact Frame-Time Headroom (Medium):** Without profiling the existing different-vessel narrow phase and knowing exact surface-triangle counts per craft and substep count per 6 ms budget, the 0.25 ms/substep crash estimate carries ~2x uncertainty.

---

### Smallest Falsifying Experiment / Spike

* **Setup:** Prototype only (1) the spawn-time `1-hop + rest-overlap` exclusion check and (2) `collision_group_id` flood-fill split on a single test vessel with:
  * Scenario A: Landing leg with 1 surviving strut / unlocked hinge swinging at 20–100 m/s into a hull.
  * Scenario B: Wing with 4/5 root beams broken crashing at 50 m/s into fuselage.
  * Scenario C: The 16-craft benchmark (~1,900 nodes, 7,700 beams) with 4 craft crashing simultaneously into terrain.
* **Success Criteria:**
  1. Scenarios A and B produce zero sustained hull pass-through, zero seam-fighting beam snaps at rest, and zero stuck nodes after 3 seconds.
  2. Identical final state hash across 1, 2, 8 threads and WASM.
  3. Scenario C wall-clock step time remains `<= 6.0 ms` on 4 native threads (and steady-state intact 16-craft overhead `< 0.05 ms`).
* **Failure Criteria (falsifies recommendation):**
  * Surviving-root jitter causes >10% premature snapping of remaining intact beams or visible oscillation at rest despite `1-hop + spawn-overlap` exclusion; **OR**
  * Fast broken wings (>50 m/s) tunnel through skin triangles at target substeps without swept CCD; **OR**
  * Scenario C pushes total step time > 6.0 ms due to pseudo-vessel cell-key overhead.
<!-- /tri:consensus-response -->

<!-- tri:consensus-response round="1" participant="claude-claude-opus-5-5" model="Claude%20Opus%205.5%20(claude-opus-5-5%3B%20effort%3Dhigh)" -->
### claude-claude-opus-5-5 (Claude Opus 5.5 (claude-opus-5-5; effort=high)) — 2026-12-01

# C001 · Round 1 · claude-claude-opus-5-5

## Recommendation (short)

**Use lazy, part-level self-collision. Reuse the existing craft-craft pipeline by keying it on `(vessel, part)` instead of `vessel`. Exclude only features that touch each other at rest.**

1. When the craft is assembled, record which features touch which other parts at rest. For each surface node, store the ids of the other parts whose surface features lie within `r_i + r_j + margin` of it in the rest pose. This is usually 0 or 1 part, at most 4, plus an overflow flag.
2. A part becomes **loose** when a beam, seam or hinge member breaks or yields past a plastic threshold, either inside the part or on its boundary with its parent. Once loose, it stays loose until it detaches and becomes a real vessel, or the craft is reset.
3. Each substep, only loose parts generate candidates. Their surface features go into the existing sorted cell-key grid, and they are tested against all surface features of the same vessel that belong to a different part. A pair is dropped if both sides carry each other's part id from step 1. It is also dropped if the node is directly beam-connected to a vertex of the triangle (a 1-hop check of about 6–12 adjacency entries).
4. The surviving pairs go through the same push-only contact and friction path as craft-craft contacts. Because they belong to one vessel, they are solved inside that vessel's island and never merge islands.

Do not use self-collision for deployable legs or gear swinging through the hull. Use hinge angle limits for those.

## Reasoning and evidence

**Facts from the brief:**
- Different-vessel collision already exists. It is deterministic and sorted, uses surface features, and does push-only contacts with friction after the ground.
- Pieces that are fully cut loose already collide correctly.
- Both observed failures (the leg and the wing) happen after a break or yield, on a part that is still joined.
- Seams and mounts overlap at rest.
- The budget is tight: 6 ms for about 1,900 nodes on 4 threads.

**Inferences:**
- Both observed bugs come after damage. Gating on break/yield costs nothing in the common case (intact craft) and targets the exact failures.
- Excluding whole part pairs that are tree-adjacent is wrong. The leg and the hull, and the wing and the fuselage, are tree-adjacent, and those are exactly the pairs that must collide. Exclusion has to happen per feature. Rest-pose proximity is the cheapest per-feature rule that matches "these legitimately touch".
- With exclusion per feature, the leg's mount nodes ignore the hull near the mount, while its foot still collides with the belly. The wing root ignores the fuselage at the root, while the wingtip still collides with the fuselage side.
- Hop distance in the beam graph as the main rule is costly (BFS per pair, or precomputed distance tables). It is also worse at describing real seam overlap, which is geometric. I keep only the 1-hop check as a cheap safety net for seam beams that cross parts.

**Assessment of the listed options:**

| Option | Verdict |
|---|---|
| Part groups, exclude tree-adjacent | ❌ Excludes the hazard pairs themselves |
| Per-part capsule or convex proxy | Strongest alternative (below) |
| Surface nodes vs skin triangles of other parts | ✅ Core narrow phase, reused |
| Lazy activation on break/yield | ✅ Core gate |
| Named hazard pairs | ❌ Brittle; misses crash fold-ups |
| Last N steps after a break | ❌ A dangling leg needs collision for minutes, not N steps |
| Swept test for broken or yielded members only | ⚠️ Only as a tunnelling patch for loose parts (risk 3) |

## Q2: Which pairs may collide

A pair is collidable only if **all** of these hold:
- the two features are in the same vessel but different parts;
- at least one of the two parts is loose;
- they are not mutually rest-near;
- they are not directly beam-connected;
- the pair is not on the ignore-until-separated list.

**Ignore-until-separated list:** when a part becomes loose, pairs that already overlap (because the part deformed before the trigger) are listed and ignored until they separate by a margin. This prevents explosions at activation.

**Hinged parts:** additionally mark every feature within 2 hops of the hinge axis nodes as rest-near to the hinge's other part. Hinge rotation creates new close pairs near the axis that are not in the rest pose.

## Q3: Determinism and parallel safety

- **Grid key:** change the key from `vessel` to `(vessel, part)`, where `part = 0` stands for "whole vessel" when the vessel has no loose parts.
  - Generalise the filter from `va != vb` to: `va != vb || (ga != gb && (loose(ga) || loose(gb)) && !excluded(...))`.
  - Assumption: the vessel-box stage lists a vessel against itself only when it has a loose part.
- **Activation timing:** loose flags are set from break events at the end of a step and take effect on the next step. Break processing is already deterministic, so loose flags never depend on in-step order.
- **Contact order:** sort contacts by `(vessel, partA, featureA, partB, featureB)`.
- **Parallel safety:** self-contacts link nodes of one connected vessel, so they belong to one island. Assumption: a joined vessel is one island, apart from sleeping segments. Any sleeping segment touched by a self-contact must be woken, by the same rule as contacts between craft.
- **Pseudo-vessels:** yes, the existing pipeline can be reused, but only for building the pair list. Do not let pseudo-vessels reach island building, sleeping, or "which vessel owns this piece" logic.

## Q4: Cost (estimates, not measured)

Assumptions:
- A narrow test costs about 20–40 ns native; enumerating and filtering a candidate costs about 2–5 ns.
- About 40% of nodes are surface nodes.
- About 4 substeps per step.

| Scenario | Estimated cost |
|---|---|
| **Always-on**, one 1,000-node craft (≈400 surface nodes, ≈800 triangles, 10–40 candidates per node) | 8k–16k candidates per substep → **≈50–150 µs/substep** single-threaded |
| **Always-on**, 16-craft benchmark (≈1,900 nodes) | **≈0.4–1.2 ms/step ≈ 7–20% of budget**. Every vessel's box overlaps itself, so same-vessel enumeration roughly doubles the grid work. Many contacts also fight seams. |
| **Lazy**, intact craft | **≈0**: one flag check per vessel |
| **Lazy**, per loose part (≈100 nodes, ≈40 surface, both directions) | ≈2–4k candidates → **≈10–20 µs/substep** |
| **Lazy**, worst-case crash: all 16 craft, 1–2 loose parts each | ≈0.3–0.6 ms/step, only on crash frames |

To bound that worst case, cap loose parts per vessel at about 8, chosen deterministically by `(step loosened, part index)`.

**About 90% of the benefit for about 10% of the cost** comes from three things: lazy gating, rest-pose exclusion per feature, and reusing the existing grid and solver. Swept tests, edge-to-edge beam tests and collision within one part account for the rest of the benefit and most of the cost.

## Q5: Failure modes and tests

1. **Jitter at joints.** A rest-near set that is too small fights the remaining joint beams.
   - Test: force every part loose on every catalogue craft and let it idle on the ground for 10 s.
   - Pass: zero self-contacts with impulse above ε, and energy drift no worse than baseline.
2. **Explosion when a part becomes loose.** Pairs that already overlap get a large push.
   - Fix: the ignore-until-separated list from Q2, plus a cap on push-out speed.
   - Test: deform a part, then trigger a break. Peak node speed must stay under 2× the speed before the trigger.
3. **Tunnelling, and getting pushed out the wrong side of thin skins** (wing skins, fast folds at 30 Hz). Push-only contacts that resolve by nearest side push a node that has passed the midplane out through the far side.
   - Fix: store a per-pair side sign, deterministic and keyed by the sorted pair, and use outward normals on closed hulls.
   - Fix: give loose parts only a speculative margin of `|v_rel|·dt`.
   - Test: wing fold at 1×, 3× and 10× normal angular speed, at 30 Hz and at 240 Hz.
4. **Stuck or wedged pieces** (a leg trapped between hull and ground). Ground and self-contacts fight each other.
   - Test: a leg fully broken except one beam, landing.
   - Pass: no node speed above 1 m/s that does not die down, and no oscillation after settling.
5. **Crushed hull makes the rest-near data stale.** I accept this in slice 1.
6. **Determinism.** Every scenario above must give the same hash on 1, 2 and 8 threads and in WebAssembly.

## Q6: Smallest first slice

**Build:**
- the rest-near table per node, computed at assembly;
- the loose flag driven by break/yield events;
- the `(vessel, part)` key and filter in the existing broad phase;
- node-vs-triangle contacts in both directions through the existing solver;
- the ignore-until-separated list.

**Scenarios:**
- leg: break all mount beams but one, and the leg must not pass through the belly;
- wing: break the root spar on one side under load, and the wing must not pass through the fuselage;
- the all-parts-loose idle test from Q5.

**Do not build:**
- always-on self-collision;
- collision within one part (a tank crumpling into itself);
- named hazard pairs;
- activation windows of N steps;
- edge-to-edge beam tests;
- convex decomposition;
- CCD (swept tests) for everything;
- self-collision for deployables (use hinge limits instead).

## Strongest alternative

Automatic proxies per part: an OBB, or 1–3 capsules fitted to each part's lattice, tested against the hull's skin triangles. Contact impulses go back onto the lattice nodes by barycentric weights.

- **Pros:** the cost scales with part count, not node count; there is no tunnelling through thin skins; it is simple to exclude by part pair.
- **Cons:** a wing as a capsule is a poor fit; the lattice deforms but the proxy does not; mapping impulses back to nodes is new solver code; it is still unclear which proxy regions are rest-overlapping at mounts.

I would switch to this only if the spike shows that per-feature exclusion cannot stop seam fights.

## Material risks

- **Rest-pose margin:** too small and seams fight; too large and the mount region passes through.
- **Thin-skin wrong-side resolution at 30 Hz:** the biggest correctness risk.
- **Islands:** the existing contact pipeline may assume that contacts between different vessels merge islands or run in a serial pass. In that case I would need a small separate code path for self-contacts.
- **Wing trigger:** if wing roots yield without breaking, the threshold choice decides whether the wing ever becomes loose.

## Confidence

- About 70% that this slice fixes the leg and wing cases at under 1% cost for intact craft.
- About 50% that it handles fast wing folds at 30 Hz without the side-sign work.

## Falsifying spike (1–2 days)

Implement only the filter and the rest-near table, with every part forced loose (no lazy gating).

1. Run the idle test from Q5 on the full craft catalogue.
   - **Fail:** more than 5% of craft show self-contact impulses or jitter at rest with a margin of 0.5× node radius or less. This would mean the exclusion rule is wrong, and the proxy alternative should be considered.
2. Run the leg and wing scenarios with the lazy gate on.
   - **Pass:** maximum penetration below 0.5× node radius, and identical hashes on 1, 2 and 8 threads and in WebAssembly.
3. Run the 16-craft benchmark.
   - **Pass:** less than 1% extra time with no breaks, and less than 10% extra time with one loose part per craft.
<!-- /tri:consensus-response -->

<!-- tri:consensus-response round="1" participant="codex-gpt-6-astra" model="GPT-6-Astra%20(gpt-6-astra%3B%20effort%3Dhigh)" -->
### codex-gpt-6-astra (GPT-6-Astra (gpt-6-astra; effort=high)) — 2026-12-01

**codex-gpt-6-astra — C001, round 1**

My recommendation is **damage-activated self-collision between stable construction parts, with local attachment exclusions and persistent activation**. Reuse the existing surface-contact pipeline, treating parts as collision proxies while preserving the vessel’s actual solver ownership. Add explicitly enabled pairs for deployable mechanisms.

The critical rule is: **do not permanently exclude whole adjacent parts**. A wing and fuselage are assembly neighbours; so are a leg and its mounting body. Ignoring those pairs would preserve the failures this feature must fix.

**Facts, assumptions and confidence.** The brief establishes that different-vessel surface collision already exists, same-vessel collision is excluded, and some broken structures remain connected. It gives no contact-count measurements, part counts, triangle counts, narrow-phase algorithms or available collision budget. All costs below are estimates of work, not measured timings. I assume generated geometry can retain stable construction-part IDs and attachment-region metadata. Confidence is high in the filtering and ownership design, moderate in its coverage of crumpling, and low in any millisecond prediction without a spike.

1. **Recommended design**

   Give each construction part a stable collision identity, surface-feature list and conservative bounds. A deforming part needs bounds updated from its current geometry; an undeformed rigid proxy cannot represent its damaged shape correctly.

   Maintain two sources of self-collision eligibility:

   - **Damage activation:** a collision-relevant break, or sufficiently large accumulated plastic deformation, activates the affected part against other parts of its vessel. A broken connection activates both sides. Do not require the beam graph to split.
   - **Mechanism activation:** designated moving parts, such as landing gear, collide with their hull throughout deployment.

   Activation persists while those parts exist. Sleeping may suspend work, but must not erase eligibility. A wing can settle briefly and fall into the hull much later.

   For active parts, query a per-part spatial index, reject disallowed feature pairs, and pass the remaining pairs into existing narrow phase and contact solving. Start with existing supported surface primitives. If that narrow phase lacks continuous collision detection, describe the initial slice honestly as discrete collision with a known speed limit.

   This addresses damage **between parts**. Folding within one large generated part requires splitting it into collision regions or allowing selected intra-part contacts; I would defer that extension.

2. **Which pairs may collide**

   Use attachment metadata to identify small, local exclusion regions. For example, the socket and bearing surfaces of a hinge may overlap intentionally, while the remainder of the leg must collide with the hull—even though the hinge remains intact.

   Exclude:

   - Features sharing nodes, and a small local neighbourhood of structurally connected features.
   - Explicit seam, mount and joint overlap regions, while the corresponding attachment condition remains valid.
   - Pairs within an undeforming rigid segment, where relative motion cannot create a new collision.

   Do **not** exclude every pair linked by a beam path. Almost the entire problematic vessel still has such a path.

   Assembly-tree distance is a cheap coarse filter for obviously distant parts, but not a sufficient permission rule. Beam-graph distance is more local, yet changing shortest paths after every break would add complexity and still confuse structural connection with permissible overlap.

   Rest-pose proximity is useful for **discovering candidate attachment exclusions**, provided those exclusions remain local and associated with an attachment. A permanent “these features were close at spawn” rule can disable exactly the contacts needed after failure.

   When an attachment breaks, retire its structural exclusions. Handle pre-existing overlap with bounded correction; where appropriate, arm formerly overlapping contact regions after they separate. Separation-based arming alone is insufficient: a failed mount that never separates would remain invisible forever. Broad, deep assembly overlaps need explicit collision geometry or authored treatment.

3. **Options and their costs**

   | Option | Likely cost and value | Principal limitation |
   |---|---|---|
   | Ignore tree-adjacent parts | Very cheap filtering | Misses wing–fuselage and leg–mount collisions |
   | Per-part capsules | Few primitives per part; cheap bounds and often cheap contacts | Poor hull fit can block intended motion or leave gaps |
   | Per-part convex proxies | Fewer contacts than detailed skin; narrow phase more involved | Concavities and deformation require multiple or updated proxies |
   | Surface nodes against non-adjacent skin triangles | Reuses surface data; efficient with spatial pruning | Adjacency rule can miss target cases; node-only sampling misses some edge crossings |
   | Damage/yield activation | Almost no self-collision queries before activation | Must activate early enough and remain active |
   | Named hazard pairs | Lowest predictable cost for known mechanisms | Cannot cover arbitrary player assemblies or crashes |
   | Last N steps after damage | Caps active duration | Eventually permits interpenetration again; unsuitable as a correctness rule |
   | Swept tests for damaged regions | Limits expensive continuous tests to a subset | Must include both surfaces’ motion; beam-only tests can miss panel collisions |
   | Always-on inter-part surface collision | Broadest coverage among these choices | Persistent broad-phase and contact cost, including undamaged assemblies |

   Capsules are attractive as **conservative broad-phase proxies** and as collision shapes for naturally slender legs. I would not replace an arbitrary deforming fuselage with one convex shape.

   The likely “90% benefit for 10% cost” combination is persistent damage activation, local attachment filtering, and always-on named mechanism pairs. That is a hypothesis about the reported failures, not a measured ratio.

4. **Determinism and parallel safety**

   Parts can be pseudo-vessels **for collision discovery**. They must not become independent solver bodies merely to reuse a different-vessel code path.

   Canonicalise each candidate using stable part and feature IDs; sort and deduplicate. Apply activation and topology changes at fixed substep boundaries. Define tie-breaking for ambiguous closest features and degenerate geometry. Avoid unordered-container iteration, floating-point atomics, or contact reductions whose order changes with worker count.

   Workers may build independent candidate buffers. Merge them into one canonical sequence before solving. Initially solve self-contacts in a fixed order within each affected solver island, while retaining existing parallelism between independent islands.

   If a new contact connects currently separate sleeping segments or solver islands, wake and join their solve ownership before writing impulses. Otherwise “collision-only pseudo-vessels” can introduce simultaneous writes to shared nodes.

   Reusing the existing pipeline is therefore plausible, but requires auditing its assumptions about disjoint vessel node arrays, wake-up, contact caching and island formation. A deterministic broad phase alone does not guarantee a deterministic solve.

5. **Performance expectations**

   For 1,000 nodes, naive unordered node pairs already number **499,500**. With an illustrative 2,000 skin triangles, unfiltered node–triangle enumeration gives **2 million** tests per substep, before beam or edge tests.

   Parts reduce discovery work substantially. With an illustrative 40 parts, there are only **780** unordered part pairs. A spatial index should prune most before detailed testing, though a tightly folded crash may leave many overlapping.

   Suppose one damaged part has 50 surface nodes and the relevant hull region has 500 triangles. Even this restricted case produces **25,000** unfiltered node–triangle tests. A local spatial hierarchy or grid remains necessary. With successful pruning, a useful spike target is hundreds to a few thousand detailed candidate tests and tens of contacts for the leg/wing cases. This is a target, not a forecast.

   Sixteen separate 1,000-node craft mean 16,000 nodes: self-collision enumeration scales approximately with the sum of each craft’s internal work. The naive examples become roughly **8 million node pairs** or **32 million node–triangle tests per substep**. Cross-craft collision adds further work.

   The brief’s actual 16-craft benchmark has only about **1,900 total nodes**, so it must not be treated as sixteen 1,000-node craft. Neither node count alone predicts cost: active damage regions, spatial density, surface resolution and solver contacts dominate.

   The best case is a small increment for bounds maintenance and sparse activated queries. The worst case is every part active in a compact wreck, approaching full self-collision cost. I would not promise compatibility with the existing 6 ms budget without measurements.

6. **Failure modes and tests**

   - **Rest explosions and joint jitter:** test every intended mount overlap, loaded seams and full hinge travel. Check for new contacts or energy growth in unchanged rest fixtures.
   - **Late activation:** damage a wing root under increasing load. Verify activation precedes significant skin crossing. A yield trigger should use persistent deformation state with hysteresis.
   - **Tunnelling:** sweep thin legs and wing edges through moving hull surfaces over the supported speed and timestep range. Discrete node–triangle tests are insufficient for unrestricted speeds; add selective swept primitive tests where the spike proves necessary.
   - **Wrong-side or snagging contacts:** test glancing edges, triangle boundaries, changing normals and initially intersecting surfaces. Stable feature selection and bounded corrections matter.
   - **Stuck pieces:** verify that a fragment can slide out of a pocket and that fully disconnected pieces transfer to ordinary cross-vessel collision without duplicate contacts.
   - **Missed internal folds:** deliberately fold a single-part panel. Record this as unsupported in the first slice, rather than claiming full self-collision.
   - **Parallel divergence:** replay identical damage events on 1, 2 and 8 threads and WebAssembly; compare state hashes and, when diagnosing differences, canonical contact lists.

   Preserve push-only response and distribute reactions to the actual contacted nodes. Contact against a frozen hull proxy would give incorrect momentum exchange.

**Strongest alternative.** Always-on capsule or small convex-proxy collision between parts, with carefully authored attachment exclusions, offers simpler activation semantics and protects undamaged deployables automatically. I would prefer it if generated parts admit a small number of accurate proxies and damaging deformation is limited. The brief’s yielding lattices and crash folding make proxy fidelity its largest risk.

**Smallest falsifying spike.** Implement only stable part IDs, local attachment exclusions, persistent activation on structural break, and reuse of existing narrow phase for activated same-vessel part pairs. Use two fixtures: a leg retained by one connection and a wing retained after root failure. Add an intact overlapping mount as the negative control.

Pass only if, across the supported timestep range and a declared velocity envelope:

- The leg and wing remain blocked by the hull, including at least 10 seconds after the break.
- Maximum penetration remains below a predeclared tolerance tied to local collision thickness.
- The intact mount develops no new self-contact instability.
- Required execution configurations produce matching hashes.
- The existing 16-craft workload remains within its 6 ms native budget; report candidate counts and contact counts alongside time.

Persistent pass-through, a required exclusion that hides most of the wing–hull interface, or budget failure falsifies this particular first slice. Fast crossing failures specifically justify selective continuous tests; they do not justify silently extending a damage timer.

I would not build unrestricted all-feature self-collision, dynamic graph-distance computation, whole-part adjacency bans, or timed collision expiry.

Works now: The brief supports a concrete, bounded proposal; no implementation is claimed.  
Not checked: Geometry compatibility, contact coverage and runtime cost.  
Next: Run the two damage fixtures and intact-mount control against the existing pipeline.
<!-- /tri:consensus-response -->

<!-- /tri:consensus-round -->

## Round 2

### carbon (answer pasted by the developer, condensed here) — 2026-12-01

Carbon is not one of the approved `ae consensus` models. The developer ran it outside the tool on the same brief, with a summary of the other five answers appended, and pasted the answer back. What follows is a condensed record of it, not the verbatim text.

**Recommendation.** Lazy self-collision for active parts only, reusing the existing grid and narrow phase inside the owning vessel's island. Carbon proposes three corrections to the earlier consensus:

1. **Do not make parts top-level pseudo-vessels.** Keep one box per vessel, plus a per-vessel `active_self_parts` list. Only active parts are tested, first against the same vessel's part capsules, and only parts that pass that test put features into the grid. Promoting all parts would mean about 200 boxes and about 19,900 box checks on the benchmark, with intact neighbours overlapping all the time.
2. **Replace the yes/no rest exclusion with two rules.**
   - A live 1-hop exclusion: drop a pair if the two features share a node or are joined by an intact beam, seam or joint. Where a seam beam snaps, the exclusion clears only at that spot.
   - A rest-penetration margin `m_0`, stored per feature pair at spawn (and at sampled hinge and slider poses). Contacts push only on the excess, `max(0, p - m_0)`, and `m_0` drops to zero once the pair separates.

   Carbon's reasoning: lifting a yes/no exclusion when one of six seam beams breaks makes the five intact beams fight the contacts. Keeping the exclusion until the pair separates misses a mount that is crushed deeper without ever separating. The margin covers both cases.
3. **Hinge limits for a part's own socket stop; self-collision for sweeps across parts.** Keep a 1-substep `prev_pos` record of which side of a hull triangle a node was on, so a thin skin cannot flip the push direction at 30 Hz.

**Other points.**
- Surface node against triangle alone misses a leg strut whose beam crosses a hull edge while neither end node touches a face. Include the existing beam-against-beam features.
- Possible cause of the leg bug: the last link snaps after the leg has already swung inside the skin, or the vessel split runs at a step boundary. Check when the split happens.
- Activate a part on a seam break, or on a fold of more than about 10 degrees, not on minor yield. Deactivate it when its segment sleeps or splits off, never on a timer.

**Cost (estimates).** Intact craft cost under 0.01 ms per step. Typical damage (three of 16 craft crashing) costs about 0.10 to 0.30 ms. A 16-ship break-up costs about 0.5 to 1.2 ms. Always-on self-collision with no cheats would cost 3 to 8 ms.

**Tests.**
- Partial seam break with spawn overlap: kinetic energy stays near zero.
- Compression through a broken mount without separation.
- Broken wing at 30 Hz and at 240 Hz stays outside the hull.
- Hinge held at its stops for 1,000 steps: the segment sleeps and the hash is equal on 1, 2 and 8 threads.
- Broken leg sliding down a tessellated wall without snagging on triangle edges.

**Strongest alternative.** Capsule-against-capsule contacts per part, for self-collision only. This is about 5 to 10× cheaper, but it fails on hollow or concave parts.

**Confidence.** 85% in the architecture. 65% that curved hulls will not need triangle-edge smoothing.

**Falsifying spike.** A fuselage, wing and leg craft with `{wing, leg}` forced active, run at 30 Hz and at 240 Hz. Any one of these fails the design:
- intact root beams break from contact fighting;
- the craft costs more than 0.5 ms per step while crashing;
- the wing flips inside the hull or snags.

<!-- tri:consensus-round round="2" -->
<!-- /tri:consensus-round -->

## Outcome

Seven models answered:
- **Simple panel:** hydrogen, luna, haiku and deepseek-flash.
- **Named run, high effort:** Opus 5.5 and Astra.
- **Carbon:** run by the developer outside `ae consensus` and pasted back. It saw a summary of the other five answers, so its answer is not independent.

### Common ground (all seven)

- **No always-on self-collision.** It costs roughly 7 to 20% of the step budget on the 16-craft benchmark (estimated, not measured) and fights seams.
- **Lazy gating.** Only a part that has broken, folded or yielded past a threshold, or is a moving mechanism, collides with the rest of its own craft. Intact craft pay about nothing.
- **No whole-part exclusion between neighbouring parts.** Leg and mount, wing and fuselage are exactly the pairs that failed.
- **Exclusion per feature:** features sharing nodes or joined by one intact hop, plus handling for overlap at rest at seams, mounts and hinge sockets.
- **Reuse the existing pipeline.** Use the grid and narrow phase keyed by `(vessel, part)`, with push-only contacts and friction. Keep solver ownership with the real vessel; self-contacts stay in its island, and any sleeping segment they touch wakes.
- **Determinism.** Apply activation at substep boundaries, sort contacts by stable part and feature ids, and merge worker buffers into one canonical order.
- **Rejected:** a window of the last N steps after a break, named hazard pairs, per-part convex hulls as the narrow phase, and global swept collision.

### Meaningful disagreements

- **Overlap at rest.** Opus keeps a table of what touches at rest; Astra ties exclusions to an attachment and retires them on break. Carbon argues both forms of yes/no exclusion fail: lifting it fights the surviving seam beams, and keeping it hides a mount crushed deeper without separating. Its fix is a rest-penetration margin `m_0`, pushing only on penetration beyond the rest overlap. This settles the earlier disagreement and is adopted in the recommendation below.
- **Deactivation.** Carbon deactivates a part when its segment sleeps. Astra says sleeping may pause the work but must not erase the part's eligibility, because a wing can rest and fall in later. Prefer Astra's version: pause while asleep, keep the flag.
- **Deployable gear.** Opus says use hinge limits. Astra wants collision for named mechanisms. Carbon says use hinge limits for a part's own socket stop and self-collision for sweeps across parts.
- **Thin skins at 30 Hz.** Opus and Carbon rate a push in the wrong direction through a thin skin as the top correctness risk. Carbon puts a cheap `prev_pos` side record in slice 1; the others defer swept tests.
- **Pseudo-vessels.** Carbon warns against promoting every part to a top-level box: keep vessel boxes and add an intra-vessel stage for active parts only. Nobody objected, but most answers described this less precisely.

### Evidence

Nothing has been measured; all cost numbers are estimates. Nobody has checked these points in the code:
- whether the contact path tolerates same-vessel pairs (islands, sleeping, contact caches);
- whether the existing narrow phase includes beam-against-beam features;
- when a vessel split runs relative to substeps.

Carbon notes that the leg bug may come partly from split timing.

### Open questions

- Does the contact pipeline assume that a pair always comes from different vessels?
- Is a per-part break or fold signal available, and what threshold marks a yielded wing root?
- Does a vessel split happen mid-step or at the step boundary?

### Recommendation (not a decision)

First slice:
- tag surface features with `(vessel, part)`;
- keep a per-vessel list of active parts, set on a beam or seam break and kept while the part exists (paused while asleep);
- test active part boxes against same-vessel part boxes, then run the existing grid and narrow phase;
- exclude pairs that share a node or are joined by one intact hop;
- store a rest-penetration margin `m_0` per feature pair at spawn, and zero it on separation;
- add a 1-substep `prev_pos` side record on hull triangles;
- solve the contacts inside the vessel's island.

Test cases:
- a leg held by one beam;
- a wing with a broken root spar, at 30 Hz and at 240 Hz;
- a partial seam break with overlap at spawn;
- a compression through a broken mount;
- an all-parts-active idle test;
- the 16-craft benchmark with and without breaks;
- equal hashes on 1, 2 and 8 threads and in WebAssembly.

Spike targets: under 1% extra time on intact craft, and under 10% with one active part per craft.

Developer decision: pending.

## Panel execution

- carbon: pasted by the developer (outside the tool)

- agy:gemini-4-hydrogen: recorded
- codex:gpt-6-luna: recorded
- claude:claude-haiku-5-5: recorded
- opencode:opencode-go/deepseek-v4.1-flash: recorded
