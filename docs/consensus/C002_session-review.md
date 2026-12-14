---
type: ConsensusReview
consensus_id: C002
consensus_key: session-review-2
title: "Session consensus review"
created: 2026-12-10
brief_sha256: "316b38d19409c83645af6b17e456ba0846e8269e385814723cdc6f81941e015d"
status: round-1
outcome: synthesized
---

# Consensus Review C002: Session consensus review

Agent recommendations are advisory; the developer decision is separate.

## Shared brief

<!-- tri:consensus-brief -->

# Decision: should a node-beam game physics engine adopt anything from a neural cloth solver?

You have no repository access. Judge only on the summary below; say explicitly where you would need to see code or numbers before trusting a conclusion. You are advising one developer; recommend, do not decide.

## Engine A — "ribcage" (the one being built)

Real-time node-beam physics engine for a KSP-like building game. Rockets, planes, rovers, buildings are built from parts and flex, bend and break under load. Rust core compiled to WebAssembly, drawn by Three.js. Apache-2.0, public. About 70% through a 24-milestone roadmap.

Facts:
- Model: node = point mass (3 translational DOF, no orientation); beam = one distance constraint with compliance, damping, yield strain, break strain; rigid bodies = box/cylinder/capsule with full inertia, grouped segments; hull triangles for buoyancy only.
- Solver: semi-implicit Euler + XPBD in the "small steps" form (few iterations, many substeps). Substep count per island, 4-32, typically 17. Beams swept twice per substep. Position-level push-only contacts with friction; separation/recovery speed capped at 2 m/s.
- Material: linear elastic axial spring plus a yield force cap with perfectly plastic return mapping of rest length (no hardening), then break at total engineering strain. No continuum constitutive tensor, no Poisson ratio, no bending stiffness (bending emerges from lattice geometry).
- Determinism: f64, only + - * / sqrt in fixed order, no FMA, own sin/cos/atan2, ascending packed index order, islands as pure functions committed by island index, FNV-1a hash over raw bits. Proven bit-identical on 1, 2 and 8 threads and in WebAssembly. Multiplayer is the stated north star; the determinism hash is pinned by tests everywhere.
- Cost: 2,880 nodes / 11,136 beams / 8 islands at 17 substeps = 6.3-9.9 ms per 60 Hz step native, 8.8 ms in wasm/Node. 16 hoppers 24 ms on 1 thread, ~3x faster on 8.
- Platform: zero crate dependencies, CPU only (std::thread::scope over islands); wasm build is single-threaded because thread::spawn panics there. GPU is used only for rendering, never physics. GameplayGPU ball fluids were deliberately rejected because readback is late and non-deterministic.
- No ML, no tensors, no ONNX anywhere in the core.
- Still missing from v1: explosions, gimbal/RCS/parachutes, self-collision inside a craft, characters.

## Engine B — "NeDO-Web-Sim" (the external repository)

A browser port of the Neural Deformable Optimizer (NeDO, Zhou et al. 2026, Apache-2.0 research repo `zhojyu/nedo`). WebGPU compute in handwritten WGSL, no ML runtime dependency; weights are bundled (114K parameters for the deformable net, 0.22 MB in fp16).

Facts:
- What it simulates: cloth (membrane stretch/area + dihedral bending + Rayleigh strain-rate damping), volumetric soft bodies (Stable Neo-Hookean tetrahedra, C1 soft Jacobian barrier, tet anti-inversion truncation), compound rigid bodies with penalty joints and two-way rigid-deformable coupling.
- **What the network actually is:** not a material model and not a one-shot simulator. Each substep predicts gravity/inertial target, computes the gradient of a classical incremental potential (elasticity + contacts + stitches), and the GNN predicts a descent direction plus a per-group step scale from 9 features (raw gradient, previous gradient, previous update, all RMS-normalised). It is a learned iterative solver replacing the Newton/VBD/XPBD inner loop, minimising the same incremental potential as implicit Euler. Material feel still comes from hand-set mu, bulk, bending and contact stiffness.
- Trained fully unsupervised (the potential is the training loss), 500K steps, 48 minutes on one RTX 4090, on 15 single-layer garments and 56 human motion sequences. Generalises without retraining to multi-layer garments, unseen stitching energies, plasticity, volumetric bodies, tearing and topology change.
- Reported results: at 1/300 s steps and 5 iterations, 45.4K triangles at effective 65 fps; residual two orders lower than VBD and four orders lower than Newton in the same wall-clock time; converges per-iteration like Newton but faster in wall clock; penetration-free via Divide-and-Truncate (DAT) contact, which truncates displacement so a pair cannot pass through rather than pushing after overlap.
- Cost: 2.3 ms per substep for 2,138 vertices with 41 kinematic colliders on desktop hardware. WebGPU required; there is a tiny CPU reference backend kept only for parity tests and meshes under ~200 vertices.
- Determinism: not offered. GPU float atomics/reductions, fp16 network inference, and driver-dependent transcendentals vary between vendors and revisions. The port does use element-centric zero-atomic gradient computation with a static CSR gather.
- Scope limits of that repo: no structural failure (no stress-based break of a frame), no aerodynamics, no buoyancy, no planets, no fuel/staging, no multithreading story outside the GPU.

## Developer's preliminary conclusions (challenge these)

1. The neural network would not help ribcage in its core. Ribcage's crafts are hundreds to a few thousand nodes; its cost centre is contact, islands, failure and game physics, not solver convergence at high DOF. A learned optimizer's win shows up at tens of thousands of stiff triangles.
2. Ribcage's material model is deliberately discontinuous (yield cap, plastic return mapping, hard break). An unsupervised learned optimizer is trained on smooth differentiable potentials, so plasticity and breakage are out of distribution by construction.
3. GPU fp16 inference would destroy the bit-identical hash that every test and the multiplayer goal rest on.
4. Two non-neural ideas from that repo are worth taking: (a) DAT-style contact truncation, deterministic and pure geometry, fits thin fast impacts; (b) a GPU deformable "side-car" for cosmetic cloth (parachute canopies, flags, character clothing) driven one-way from the CPU sim and never read back, preserving determinism.
5. NeDO's headline numbers lean on GPU batching and fp16 as much as on the network; the same net on a CPU XPBD loop would lose most of the advantage.

## Questions

1. Do you agree that a learned iterative solver is the wrong tool for a small-DOF node-beam engine whose bottleneck is contact and failure logic? If not, describe the concrete case where it wins.
2. Is the argument about discontinuities (yield, plastic flow, break) fatal, or is there a defensible way to train or apply a learned step across them?
3. Which of the two transferable ideas is worth real effort for version 1, and which should wait? Is a DAT-style truncation genuinely implementable in a deterministic f64 CPU solver without changing the pinned hash, given plastic flow runs between substeps?
4. What is the strongest argument *for* adopting the GPU side-car, and what is its most likely failure mode in a game where the sim is authoritative and replayable?
5. What would you want measured in a two-day spike before committing to any of this, and what result would make you abandon it?

<!-- /tri:consensus-brief -->

## Participants

Three cheap-tier models answered this review. They were called by `ae` through `ae ask --models hydrogen,luna,haiku --effort high`, not through `ae consensus run`: these aliases are approved for `ae ask` and the cheap panel, and `ae consensus run` rejects them as unapproved. Each model saw only the frozen brief above, so the three answers are independent of each other and of the developer's preliminary conclusions beyond what the brief argues.

- **hydrogen** (round 1): answer recorded by `ae ask`; saw only the frozen brief (independent).
- **luna** (round 1): answer recorded by `ae ask`; saw only the frozen brief (independent).
- **haiku** (round 1): answer recorded by `ae ask`; saw only the frozen brief (independent).

None of them had repository access. All three said so unprompted and named the measurements they would need.

## Round 1

<!-- tri:consensus-round round="1" -->

<!-- tri:consensus-response round="1" participant="agy-gemini-4-hydrogen" model="Gemini%204%20Hydrogen%20(agy%3Agemini-4-hydrogen%3B%20effort%3Dhigh)" -->
### hydrogen (Gemini 4 Hydrogen (agy:gemini-4-hydrogen; effort=high)) - 2026-12-10

**Recommendation:** Keep the neural solver out of `ribcage`’s core, defer the GPU cloth side-car until after v1, and consider **only** DAT-style contact truncation for v1 if self-collision or thin-part tunneling actually shows up under 17 substeps. With ~70% of your roadmap done and `8.8 ms` already spent per 60 Hz step in single-threaded Wasm, protecting your deterministic `f64` core and finishing v1 gameplay features beats adopting WebGPU compute right now.

---

### 1. Small-DOF core & solver fit (Q1 — Conclusions #1 & #5)
**Mostly agree, with one correction to Conclusion #1:** `ribcage` is not immune to solver convergence pain just because crafts are 300–3,000 nodes. High-stiffness, high-mass-ratio rockets (heavy tanks on light trusses) are classic XPBD stiffness bottlenecks—which is likely why you already run ~17 substeps and sweep beams twice.

Even so, a learned iterative solver is the wrong tool here:
- **CPU Wasm budget mismatch:** NeDO’s `2.3 ms per substep` for `2,138` vertices runs on desktop WebGPU in `fp16`. `ribcage` runs an entire 17-substep, `2,880`-node frame in `8.8 ms` on single-threaded Wasm. Running GNN message passing per iteration on CPU `f64` without GPU batching (Conclusion #5) would blow past a 16.6 ms frame.
- **Formulation mismatch:** NeDO preconditions a global incremental-potential gradient; `ribcage` runs semi-implicit Euler + XPBD distance constraints with push-only position contacts.
- **Concrete case where it *would* win:** Massive, stiff, high-mass-ratio structures (e.g., 5,000+ node megastructures or long flexible chains) where local XPBD turns rubbery unless you push to 50+ substeps—*if* you were willing to move physics to GPU compute and give up bit-exact cross-platform determinism.

**Missing info:** A profile breakdown of your `6.3–9.9 ms` frame (XPBD beam sweeps vs. contact/broadphase vs. island/plasticity logic), and whether high-mass-ratio rockets currently go spongy at 17 substeps.

---

### 2. Discontinuities: yield, plastic flow, and break (Q2 — Conclusion #2)
**Conclusion #2 is overstated—not fatal by construction.** Notice that `NeDO-Web-Sim` explicitly *"generalises without retraining to ... plasticity, volumetric bodies, tearing and topology change."*

Why it isn’t fatal:
- The GNN does not learn the constitutive law or differentiate through fracture thresholds. At each substep, classical physics computes $\nabla E$ on the **current** fixed topology and current plastic rest lengths; the network only maps `(grad, prev_grad, prev_update)` to a descent direction and step scale for that smooth inner solve.
- Across discontinuities, standard operator splitting works: hold topology and plastic rest lengths fixed inside the inner iterations, reset per-node optimizer history (`prev_grad`, `prev_update`) on nodes whose beams yield/break, and apply plastic return mapping and fracture between substeps (which you already do).

**The real blocker is determinism and platform, not discontinuities:** `fp16` inference, GPU reductions, and driver transcendentals break your pinned FNV-1a hash and multiplayer goal (Conclusion #3), and single-threaded Wasm rules out GPU-like throughput.

**Missing info:** Whether NeDO’s tearing test resets history features on split vertices, and how much convergence degrades on the exact frame a discontinuity fires.

---

### 3. Transferable ideas for v1 & hash impact (Q3 — Conclusion #4)
**Prioritization:**
- **Worth considering for v1 (conditional): DAT-style contact truncation.** You still need **craft self-collision** and **parachutes** for v1. If push-only contacts tunnel when thin beams or fast parts collide inside a craft, a geometric displacement clamp fits your position-level substep loop cleanly.
- **Should wait until post-v1: GPU deformable side-car.** With explosions, gimbal/RCS, parachutes, self-collision, and characters still unbuilt—and Wasm currently single-threaded with GPU strictly for rendering—adding a WebGPU compute pipeline is non-core scope risk. (Parachute drag/deployment physics must stay on CPU anyway; visual canopies can use a cheap CPU mesh or vertex shader first.)

**Can DAT preserve determinism and the pinned hash?**
- **Bit-identical determinism across 1/2/8 threads & Wasm: Yes**, if implemented in `f64` using only `+ - * / sqrt`, processed in your existing canonical ascending packed-index order per island.
- **Without changing the pinned hash: No.** Any contact rule that changes node positions on impact will change the raw-bit FNV-1a hash whenever truncation triggers. Existing collision tests will require updating pinned golden hashes.
- **Interaction with between-substep plastic flow:** It won’t break determinism, because plastic return mapping still runs deterministically after the substep. However, clamping displacement to prevent pass-through can leave connected beams at higher end-of-substep strain, potentially altering *when* yield or break triggers—so it requires material/impact re-tuning.

**Missing info:** Whether `Three.js` in `ribcage` uses WebGL2 or `WebGPURenderer` (if WebGL2, a WebGPU side-car cannot share buffers cleanly without CPU readback), and whether self-collision actually tunnels at 17 substeps.

---

### 4. GPU side-car: strongest upside vs. most likely failure mode (Q4)
- **Strongest argument *for*:** Zero-CPU-cost visual richness. On single-threaded Wasm (`8.8 ms` already used for 2,880 nodes), offloading 500–2,000-vertex parachute canopies, flags, or character capes to one-way GPU cloth gives believable secondary motion without stealing CPU physics budget or touching the deterministic hash.
- **Most likely failure mode in an authoritative, replayable game:** **Visual/state desync across authority, replays, and render backends:**
  1. *Gameplay–visual divergence:* A cosmetic GPU parachute or tether can clip through craft parts or flutter differently from CPU drag/collision forces, making players misread snags or clearances.
  2. *Replay / rewind / late-join breakage:* GPU cloth holds un-hashed, un-snapshotted history. Seeking in a replay, pausing/rewinding, or joining multiplayer mid-flight will pop or diverge cloth state, and headless/server tests won't match client visuals.

---

### 5. Two-day spike & abandon criteria (Q5)
Scope the spike primarily to **DAT-style contact truncation** (1.5 days), plus at most a half-day check if you are tempted by the side-car:

1. **DAT contact spike (1.5 days)**
   - **Measure:** Native & single-threaded Wasm step time on your `2,880`-node benchmark + a thin-beam self-collision crash scene; pass-through/tunneling count vs. current push-only contacts (at 17 and at 8 substeps); false-positive yield/break counts on non-destructive landings; bit-identity across 1/2/8 threads and Wasm.
   - **Abandon if:** Wasm step overhead exceeds ~15–20% without letting you drop substeps, **or** existing push-only contacts at 17 substeps already prevent tunneling at realistic v1 speeds, **or** clamping strains causes spurious plastic yield/fracture on survivable impacts.

2. **Optional WebGPU side-car feasibility check (0.5 day)**
   - **Measure:** Whether your `Three.js` setup already runs `WebGPURenderer` (zero-copy buffer sharing) and cloth GPU time on a mid-range laptop GPU (not an RTX 4090).
   - **Abandon if:** `Three.js` is on WebGL2 (forcing CPU readback or a renderer migration), or WebGPU browser/driver support excludes part of your target audience.

<!-- /tri:consensus-response -->

<!-- tri:consensus-response round="1" participant="codex-gpt-6-luna" model="GPT-6-Luna%20(codex%3Agpt-6-luna%3B%20effort%3Dhigh)" -->
### luna (GPT-6-Luna (codex:gpt-6-luna; effort=high)) - 2026-12-10

## Recommendation

I’d keep NeDO out of ribcage’s authoritative solver for v1. I’d test contact truncation only if profiling shows fast impacts or penetration are a real problem. I’d defer the GPU side-car until the game has a clear need for cosmetic deformables.

### 1. Learned solver

I agree given the stated workload, but I’d want an engine profile before trusting the claim that contact and failure logic dominate. The supplied timing gives total step cost, not a breakdown.

A learned iterative solver could win if ribcage adds a much larger, stiff deformable subsystem—tens of thousands of interacting elements, for example—and profiling shows solver convergence dominates its cost. That is a different workload from the current node-beam craft.

### 2. Yield, plasticity and breakage

The discontinuities are a serious fit problem, but not automatically fatal. A learned step could operate within a fixed material state while the existing code handles yield, plastic return mapping and breakage between solver phases. Alternatively, training could include those transitions and their state variables.

Either approach needs evidence that it handles transitions reliably. The summary doesn’t establish that NeDO’s reported generalization covers ribcage’s yield and break rules.

### 3. Contact truncation and cosmetic cloth

DAT-style truncation is plausible as a deterministic f64 CPU operation, but it changes contact outcomes. It would not preserve the existing pinned hash for affected simulations; the hash and expected results would need deliberate updates. Plastic flow between substeps also matters: changing the contact displacement changes beam strains, which can change yielding or breakage. The update order and material results need testing.

I’d give truncation a small version 1 spike if profiling or gameplay reports point to tunneling or poor thin-object impacts. I’d defer the GPU cloth side-car: it adds a separate rendering and platform path, and the summary gives no v1 requirement for it.

### 4. GPU side-car

Its strongest case is adding rich cloth motion without adding deformable-physics cost to the authoritative simulation. If it is strictly one-way and never feeds forces or state back, GPU nondeterminism need not affect gameplay.

The likely failure mode is visual replay mismatch: the same authoritative replay may produce different cloth motion across GPU vendors, drivers or runs. A related risk is accidental coupling—especially for a parachute whose shape or drag matters to gameplay.

### 5. Two-day spike

I’d measure:

- **Current cost breakdown** on representative craft: contacts, beams, failure logic, islands and other work, on native and wasm.
- **Contact behavior and cost** for fast impacts on thin geometry: penetration, tunneling, separation speed and any effects on yield or breakage.
- **A deterministic CPU truncation prototype** against the current contact path, using fixed f64 operation order and repeat runs. Expect changed hashes where behavior changes; check that each new result is stable across supported thread counts and wasm.
- **If the side-car remains under consideration**, a small visual prototype’s performance and replay variability on target browsers and GPUs.

I’d abandon truncation for v1 if the current solver already handles the troublesome impacts, or if the fix causes unacceptable performance or material-behavior changes. I’d abandon the side-car if target-platform availability or replay-visible variation makes it unsuitable for the game’s presentation.

I’d still want actual profiles, target hardware, and representative impact cases before treating any of these recommendations as settled.

Works now: recommendation and spike criteria are laid out.
Not checked: engine profiles, target hardware, and contact cases were not supplied.
Next: use those measurements to decide whether to prototype contact truncation.

<!-- /tri:consensus-response -->

<!-- tri:consensus-response round="1" participant="claude-claude-haiku-5-5" model="Claude%20Haiku%205.5%20(claude%3Aclaude-haiku-5-5)" -->
### haiku (Claude Haiku 5.5 (claude:claude-haiku-5-5)) - 2026-12-10

**Bottom line:** I mostly agree with your conclusions 1, 2, 4 and 5. I'd push back on how you framed 3, and on what is worth taking from NeDO. Everything below is from your summary, so the profile and the substep and stiffness numbers would need checking before you rely on them.

**1. Learned solver for ribcage's core?**
Agreed for v1. Your substepping (17 substeps, few iterations) already buys convergence cheaply, so a learned step has to beat simply adding substeps at equal residual. Also, "the bottleneck is contact and failure logic" is asserted, not measured. Where it could win: very high stiffness ratios that push islands to 32 substeps and still don't converge, or crafts or scenes in the 10⁴+ node range. You'd need the stiffness distribution of real crafts and the per-phase profile to decide.

**2. Is the discontinuity argument fatal?**
Not fatal, but it limits the scope. Keep the yield return mapping and the break as deterministic projection and event code outside the network, and gate the learned step to beams well inside the elastic range, with a classical XPBD fallback near yield. A learned direction also isn't guaranteed to decrease the energy, so you need that fallback anyway. Training on softened yield (e.g. a smooth approximation) is possible, but then you ship a different material. The decisive number is the fraction of beam-steps near yield in typical play. If failure, the interesting dynamics, mostly happen there, the learned step's benefit mostly disappears.

**3. Which transferable idea, and is DAT deterministic without changing the hash?**
- **DAT truncation:** Implementable deterministically in f64 with fixed ordering and your own sqrt. But "without changing the pinned hash" can't hold for any behaviour change: any change to contact resolution alters trajectories in contact scenes. Treat it as a versioned solver change, with the version in the hash or replay format, and re-pin deliberately. Its position in the substep also has to be fixed relative to the plastic return mapping and break, for example: beam sweep (elastic, plastic, break), then truncation, then push-only contacts. Check the interaction with the 2 m/s recovery cap for stacking jitter.
- **GPU side-car:** Visual only, so it can wait until a feature needs it.
- **Priority:** Neither belongs in v1 core. DAT is worth doing only if playtests show tunnelling in thin parts at impact speeds. The side-car waits for canopies or flags. Parachute drag must stay on the CPU sim, because it affects gameplay.

**Challenge to conclusion 3:** The fp16 and GPU problem is real, but the blocker is policy more than arithmetic. A CPU f64 reimplementation of a 114K-parameter network, with fixed matmul order and no FMA, could in principle be deterministic. What rules it out today is your zero-dependency, no-ML-in-core stance, plus the cost of maintaining a model artifact inside the hashed path.

**4. Strongest case for the side-car, and its likely failure**
- **For:** It leaves the authoritative sim untouched and deterministic, reuses GPU hardware you already use for rendering, and gives cloth visuals without adding CPU cost or hash surface. One-way data flow is easy to enforce.
- **Most likely failure:** Visual drift that players read as physics bugs. The cloth trails the last-frame node positions, so a canopy visibly lags or hangs through a broken attachment, worse on slow GPUs.
- **Also likely:** Scope creep. The first time someone reads side-car state back for collision or drag, the invariant is gone.
- **Also:** A WebGPU path and a CPU fallback that look different, and golden-image tests that need tolerance because the side-car is excluded from the hash.
- **On the network:** For flags and canopies, a plain GPU mass-spring is probably enough. The learned solver adds a WebGPU requirement and 0.22 MB of weights, with no determinism benefit. The idea worth taking is the architecture, not NeDO's network.

**5. Two-day spike**
1. **Per-phase profile** of current scenes (beam solve, contact, islands, failure, hashing, wasm overhead). Drop the learned-solver track if beam solve is under about 40% of step time.
2. **Convergence curve:** residual and output change at 8, 17 and 32 substeps on real crafts. If 17 to 32 changes nothing measurable, the solver is converged and there is no room for a better one.
3. **Tunnelling count:** thin-part penetration deeper than beam radius at impacts in fast scenarios. Drop DAT if this is negligible.
4. **DAT prototype:** cost per substep, and which scenes change hash. Check for stacking jitter.
5. **Side-car:** GPU frame cost at target cloth vertex count on minimum target hardware, and worst CPU-to-render position error at 60 Hz with interpolation. Abandon if visible lag appears or the cost is over about 1 ms on minimum hardware.

**Abandon the learned-solver track** if no realistic scene is solver-bound, or if making it work requires a non-zero-dependency runtime in the core.

**Two checks on your numbers:**
- Ribcage is about 0.4–0.6 ms per substep (6.3–9.9 ms ÷ 17) for 2,880 nodes, CPU, with beams. NeDO is 2.3 ms per substep for 2,138 vertices with colliders, on GPU, with tets. These aren't comparable, so the "loses advantage on CPU" claim needs the net's per-iteration CPU cost measured.
- I'd need to see the profile breakdown, the target craft size and player count, whether tunnelling has actually been observed, and the minimum hardware target before any of this is decided.

<!-- /tri:consensus-response -->

<!-- /tri:consensus-round -->

## Round 2

<!-- tri:consensus-round round="2" -->
<!-- /tri:consensus-round -->

## Outcome

Three cheap-tier models answered (hydrogen, luna, haiku), all independent, none with repository access. They converge more than the developer's preliminary conclusions did: the panel rejects two of the five conclusions as stated, while agreeing with all four of the final recommendations, with different appetite for timing.

### Common ground (all three)

- **No learned solver in the core for version 1.** Unanimous. Nobody proposed a realistic scene where a GNN step beats our current 17-substep XPBD inside a 16 ms browser frame.
- **The cost claim was asserted, not measured.** All three asked for a per-phase profile before accepting "contact and failure logic is the bottleneck". This is the panel's single strongest correction: the argument for *not* needing a better solver currently rests on an unmeasured premise.
- **Discontinuities are not fatal — the framing was too strong.** All three reject conclusion 2 as written. Yield, plastic return mapping and break can stay as deterministic projection and event code *between* solver phases, with the learned step restricted to the elastic interior and a classical fallback near yield. Hydrogen and haiku independently describe the same operator splitting, which ribcage already does physically.
- **Determinism and platform are the real blocker.** Not the maths. Either fp16 GPU inference and vendor-dependent transcendentals (hydrogen, luna), or a model artifact and a non-zero-dependency runtime inside the hashed path (haiku's reframing of conclusion 3 as policy, not arithmetic).
- **DAT truncation changes the pinned hash — deliberate re-pin, not "tested against the existing hash".** All three correct conclusion 4(a) on this point. It is implementable deterministically in f64 with fixed ordering; it is not hash-neutral, and clamping also shifts end-of-substep strains, so it can move *when* yield and break fire.
- **Side-car waits.** Post-v1, feature-driven (canopies, flags), strictly one-way, parachute drag stays on the CPU. For canopies and flags a plain mass-spring is probably enough; the transferable idea is the architecture, not NeDO's network.
- **Same failure mode named for the side-car:** visual drift players read as physics bugs, worse on slow GPUs, plus replay/late-join desync and accidental coupling back into gameplay.

### Meaningful disagreements

- **How soon DAT is worth doing.** Hydrogen leans yes for v1, because self-collision and parachutes are still unbuilt and thin fast parts are exactly where push-only contacts fail. Haiku says neither idea belongs in v1 core and DAT only follows observed tunnelling in playtests. Luna sits between: a small spike if profiling or playtests point at penetration. The panel is unanimous only on the condition, not the timing.
- **Where a learned solver would win.** Hydrogen names high-stiffness, high-mass-ratio rockets as an XPBD bottleneck *already present* at our scale (heavy tanks on light trusses, which is plausibly why islands pick 17 substeps). Luna and haiku set the bar at a different workload entirely: a much larger stiff deformable subsystem, or 10⁴+ nodes. Hydrogen's version is the uncomfortable one, because it is a shape of craft we already build.
- **What would settle the solver question.** Haiku gives two cheap falsifiers: a per-phase profile (drop the track if beam solve is under ~40% of step time) and a convergence curve at 8/17/32 substeps (if 17→32 changes nothing measurable, there is no convergence headroom for a learned step to exploit). Hydrogen and luna ask for the profile but do not propose a decision threshold.

### Evidence

Nothing here was measured, and the panel says so in every answer. Concretely still unchecked:

- the per-phase split of the 6.3–9.9 ms native and 8.8 ms wasm step: beam sweeps, contacts and broadphase, islands, plastic flow and failure, hashing, aero/buoyancy;
- whether real crafts actually saturate `MAX_SUBSTEPS` (32) on stiffness or mass ratio, and whether they look spongy there;
- whether thin parts tunnel today at 17 substeps, in self-collision or on impact;
- whether the rendering side runs WebGL2 or `WebGPURenderer`, which decides whether a future side-car can share buffers without readback;
- the fraction of beam-steps spent near yield in typical play, which haiku correctly identifies as the number that decides whether a learned step would have any elastic interior left to optimise;
- whether NeDO's tearing path resets optimiser history on split vertices (hydrogen), which is the only place in that repo where our break semantics might actually be mirrored.

Two numbers in the brief were compared unfairly, and haiku caught it: ribcage's 6.3–9.9 ms is a whole 17-substep frame including contact, islands, failure and game physics, while NeDO's 2.3 ms is one 1/300 s substep of gradient plus network on GPU. Per substep the two are roughly 0.4–0.6 ms versus 2.3 ms, which does not support conclusion 5's "loses most of the advantage" as stated — that claim needs the network's per-iteration CPU cost measured, not inferred.

### Recommendation (not a decision)

1. **Keep the neural solver out of the core.** The panel's own reasoning makes this safe: the only regime where it wins is one we do not have yet, and getting there would require a differentiable material model and a model artifact inside the hash path.
2. **Buy the two cheap measurements before any code.** A per-phase step profile and a convergence curve at 8, 17 and 32 substeps on two real crafts (a tall staged rocket and a long flexible chain). Both are instrumentation work, not solver work, and they answer hydrogen's and haiku's threshold questions directly.
3. **Then, only if the profile or playtests show it, run the DAT spike** as a versioned solver change with its own hash baseline: truncation placed after beam sweep and plastic flow, before push-only contacts, f64, fixed order. Abandon on the panel's stated criteria — over ~15–20% wasm step overhead without dropping substeps, no observed tunnelling, or spurious yield/break on survivable impacts.
4. **Defer the side-car** until canopies or flags exist, and treat it as a one-way visual mass-spring with a WebGPU path and a CPU fallback. Do not adopt NeDO's network for it; adopt the shape of its coupling.

### Corrections to the developer's preliminary conclusions

- Conclusion 1 stands as a recommendation but its premise is unmeasured; hydrogen's high-mass-ratio case is a real exception to "small DOF means no convergence problem".
- Conclusion 2 is overstated. Not out of distribution by construction; out of distribution only if the learned step is allowed to operate across the discontinuity.
- Conclusion 3 stands, with haiku's sharper wording: the blocker is our zero-dependency, no-ML-in-core policy and the cost of a hashed model artifact, not an impossibility proof.
- Conclusion 4 stands for the side-car as a *shape*, not a dependency; for DAT it needs the hash re-pin corrected.
- Conclusion 5 needs the CPU per-iteration measurement before it is a claim rather than a guess.

Developer decision: pending.

## Panel execution

- The three models were called by `ae` through `ae ask --models hydrogen,luna,haiku --effort high` (independent, brief only). They are not approved for `ae consensus run`, which rejected them; that is why this review has no `ae consensus run` transcript.
- agy:gemini-4-hydrogen: recorded via `ae ask`, 7,436 characters.
- codex:gpt-6-luna: recorded via `ae ask`, 3,904 characters.
- claude:claude-haiku-5-5: recorded via `ae ask`, 5,472 characters.
- No round 2 was run. Synthesis above is the coordinator's reading, not a further model call.
