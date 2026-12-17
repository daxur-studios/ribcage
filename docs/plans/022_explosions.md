---
type: Plan
title: Explosions
description: Milestone 16 - a blast command with a stated impulse law and a travelling front, from a hand grenade to a nuclear bomb, damage that comes from the solver breaking beams, tanks that sometimes explode and sometimes only burst, craters in the ground, blasts that reach the fracture work, and effects that never touch the hash, on an Explosions page with a narrated video.
timestamp: 2026-12-05T21:00:00.000Z
status: active
record: /docs/engineering-records/022_explosions.md
tags: [milestone-16, explosions, blast, damage, effects]
---

# Plan 022: Explosions

**TL;DR.** A blast is one core command: a centre, a yield and a cut-off radius. At the start of a step it gives every node in range an impulse by a stated law of distance and the node's exposed area. It wakes what it reaches. There is no separate damage model: beams break because the impulse loads them past their break strain, as in any crash. A tank or engine explodes on a contact faster than a stated speed, or by command, with a yield set by its fuel, which comes from milestone 15. Flash, fireball, smoke and debris are visual only. The milestone ends on an Explosions page, the rocket and plane crashes included, with a narrated video.

**Widened 2026-12-14 (Bruno).**
- **Yield range.** Blasts run from a vehicle up to bombs, including a nuclear one.
- **Fronts.** A big blast's front travels outward and pushes for longer.
- **Fuelled craft.** A fuelled rocket explodes violently in some crashes and only bursts in others.
- **Craters.** Blasts cut craters in the ground.
- **Fracture.** Blasts work with the fracture work of [Plan 032](/docs/plans/032_brittle_ground_and_fracture.md), so destruction and explosions agree.
- **Pressure-held tanks** (a North Star idea) are scoped under *Later* below.

Roadmap milestone 16. Weight 7. It comes after milestone 15, because yield follows fuel. Drafted before the milestone started.

## Decisions taken here

- **The law.** Hopkinson-Cranz scaling, with the scaled distance `Z = r / W^(1/3)` (`W` in kg of TNT equivalent).
  - The impulse per unit area is a fitted curve `i(Z)`, a short polynomial in `log Z` over `Z` from 0.5 to 40, with a floor radius `r_min` below which `i` is held at its value there.
  - The node's impulse is `i · A_node` along `(p − centre) / r`, where `A_node` is the node's footprint area (radius², as contact uses) or its aero area when it has one.
  - Only the core's own maths is used, with fixed coefficients. `maths.rs` has no `ln` or `cbrt` today (review, 2026-12-05): phase 22.1 adds both, written from `+ − × ÷` and `sqrt` with a stated error and a unit test against `f64` on a fixed grid.
  - Phase 22.0 fits and freezes the coefficients against a published table. They are then a constant in the code, and the check "within 2% on a test grid" is against that frozen curve.
- **No shielding in version 1.** A node behind a wall gets the same impulse as one in the open. This is stated on the page; line of sight is Later.
- **Delivery.** The impulse goes in through `add_env_force` as a force `J / Δt` for exactly one step (review, 2026-12-05), so it uses the existing environment channel, rigid bodies take it like any other force, and it is never counted as a host force jump.
  - A node's share is weighted by its area facing the blast, so a stack of thin nodes behind one face does not take the blast many times.
  - The resulting speed change is clipped to the core's `max_speed`, and a clip is counted. Every segment with a node in range wakes with a new `WAKE_BLAST`. A pinned node takes nothing.
- **Trigger.** A tank or engine tagged explosive explodes when a contact on one of its nodes closes faster than its stated speed, or when `CMD_EXPLODE` names it. Its yield is a part constant plus its fuel share. It then breaks all its own beams, and the blast acts from the next step. `EVENT_EXPLOSION` carries the centre, yield and vessel.
- **Yield range (2026-12-14).** One law covers everything from about 1 kg to about 1 kt.
  - The law is already scaled by `W^(1/3)`, so a bigger yield only reaches farther and pushes harder.
  - What changes with size is time. The front's arrival `t_a` and the push's length, the positive-phase duration `t_d`, both grow as `W^(1/3)`. At 100 kg the push lasts about one step; at bomb sizes it lasts many steps.
  - So 22.2b spreads each node's impulse over the steps its push lasts, with the total unchanged.
- **A nuclear blast.** It is taken as half its yield in TNT, the usual split for a nuclear burst: about half as blast, the rest as heat and radiation. This is an **[assumption]**, with its source named in 22.2b.
  - At 1 kt the law reaches about 4 km.
  - Within about 75 m every node takes the law's floor value and is clipped to `max_speed` (1000 m/s). The page says so.
  - Heat, fire and radiation are not simulated. The flash is visual only (22.5).
  - The law is for sea-level air. Altitude scaling is Later.
- **Propellant explosions (22.3).** A fuelled tank that fails does not always explode.
  - The yield is the fuel mass, times the propellant's TNT equivalence, times a mixing share.
  - The TNT equivalence is a part constant per propellant kind, with a default from a stated public source on measured propellant yields, such as the Project PYRO tests. The default is picked in the phase and logged.
  - The mixing share runs from 0 to 1 and rises with impact speed by a stated curve.
  - A deterministic spread, hashed from the step and the part (no random state), decides between a burst and a blast. A burst breaks the tank and loses the fuel, with no blast or a small one.
  - So a replay is the same, but two different crashes of one craft can end differently.
- **Craters (22.3b).** A blast near the ground cuts a crater by a crater law for a surface burst (radius as the yield to the power 0.3, not the cube root), from a stated public source with constants per ground type.
  - It writes removed material and a raised rim into the ground patch in one step. It does not go through the erosion rate limit.
- **Destruction together (with Plan 032).** The rules below are written once here, so the blast and fracture work agree.
  1. **One law for every target.** Nodes and surfaces (22.2), breakable solids (32.2) and the structures of the fracture experiment all take `I(r) · A · facing` from the same front, in their arrival step.
  2. **A blast counts like a hit.** A breakable solid counts a blast's impulse toward its split threshold, the same way it counts a contact impulse. The pieces keep the momentum.
  3. **The ground.** Brittle rock (32.3) takes a blast as one more impact source, and loose ground compacts under it. The crater's rim uses 32.3's `deposited` channel. If that channel is not there yet, the crater only removes material and says so.
  4. **Each thing takes a front once.** A piece split off after the front has passed its spot takes nothing more from that front.
  5. **Separate worlds.** While the fracture experiment runs each site as its own world (`src/fracture.ts`), the host passes each blast (centre, yield, start step) to every site it reaches, in site order. Once fracture lives in the main world, this falls away.
  6. **Order.** In a step, blasts act in command order, then exploding parts in ascending part order. A chain explosion acts from the next step, with at most a stated number per step; the rest wait.

## Phases and acceptance

- [x] **22.0 Fit the law** (weight 10, **Opus**). Pick the source table (a public scaled-impulse curve), fit `i(Z)`, and state the fit error. *Observable:* the coefficients and the fit error in the engineering record; a plot kept local.
- [x] **22.1 The blast command** (weight 20, **Opus**). `CMD_BLAST`, `WAKE_BLAST`, `EVENT_EXPLOSION`, the hash. *Observable:*
  - Free nodes on a grid at 30 distances receive impulses within 2% of the frozen law.
  - Momentum given equals the sum of the impulses.
  - A world with no blast hashes as before.
- [x] **22.2 Blast against structures** (weight 15, **Opus** for tuning, **Sonnet** for the scenes). *Observable:*
  - "Blast near a tower": the tower near the blast loses its near side, and one farther away only sways, with no break.
  - The thresholds are stated.
  - One hash on two runs.
- [x] **22.2b Travelling shock front and big yields** (weight 12, **Opus**; added 2026-12-14 at Bruno's request, widened the same day). Today every node in range takes its impulse in the step the blast is sent; a real front reaches far things later and, for a big yield, pushes for many steps. *Observable:*
  - Frozen curves for arrival time `t_a(Z)·W^(1/3)` and positive-phase duration `t_d(Z)·W^(1/3)`, from the same published source as 22.0, each with its fit error stated.
  - The world holds a blast as a pending front (centre, yield, cut-off, start step) until the cut-off radius is passed. Each step, every node or surface whose push falls in that step takes its share of the impulse, by the same law as now, so the total momentum is unchanged.
    - A share is the part of `[t_a, t_a + t_d]` that falls in that step, weighted by a fixed falling shape.
  - A node at 60 m from 100 kg takes its impulse about a tenth of a second later than one at 6 m, within one step of the curve.
  - A blast of 500 t of TNT (1 kt nuclear) pushes a node at 1 km over many steps. The sum of its shares matches the law within 2%, and the run stays deterministic.
  - Pending fronts go into the hash and the save, with an ABI bump. A world with no blast hashes as before.
  - `EVENT_EXPLOSION` also gives the front's radius each step while it travels, so 22.5 can draw the shock ring from it.
  - *Done 2026-12-14:* the radius comes in the blast's row of `Core.blasts` each step (`[12]` radius, `[13]` time since the blast), and `EVENT_EXPLOSION` comes once per blast, so a listener counts each blast once. ABI 56, package 0.21.0. Details in the engineering record.
- [x] **22.2c Beams catch the blast** (weight 6, **Opus**; added 2026-12-15 at Bruno's request). A bare frame catches almost nothing today: each node takes only its own footprint, about 0.07 m² at the members' 0.15 m radius. So in the 22.2b explainer the walls tear off and the frames only sway. *Observable:*
  - A beam can be given a blast width by a new command. The default width is 0, which catches nothing, so every older world steps and hashes as before.
  - A beam with a width takes `I · width · length · facing` from the same front, at its midpoint. The facing is the sine of the angle between the beam and the line to the centre. The push is square to the beam, away from the centre, half to each end node.
  - A free beam square on to the blast takes `I · width · length` within 1e-9 of the law. One end on takes only its nodes' footprints; one at 30° takes half.
  - "Blast near a bare tower": a tower of beams only, each as wide as the member, loses members or folds near the blast, and one farther away stands. The thresholds are stated. One hash on two runs.
  - ABI bump. The widths go into the hash and the save once one is set.
  - *Done 2026-12-15:* `CMD_SET_BEAM_BLAST_WIDTH` (86), `setBeamBlastWidth` on the host, `buildBareBlastTowers` in `src/blast-scenes.ts`. With the same 400 kg blast the near bare tower loses 44 of 114 members and comes down; the one at 80 m breaks nothing. ABI 57, package 0.22.0. Details in the engineering record.
- [x] **22.3 Exploding parts** (weight 12, **Opus**). *Observable:*
  - The explosive tag on tanks and engines, with a propellant kind (TNT equivalence) and a mixing curve.
  - "Rocket crash": a full tank hitting the ground at the stated speed explodes, and one at half that speed bursts without a blast. Among a stated set of crash speeds, some blast and some burst, the same on every replay.
  - A tank inside another tank's blast, hit past its rupture impulse, explodes from the next step (a chain). At most a stated number explode per step, in part order.
  - A tank whose own beams break past a stated share in flight (for example torn at max dynamic pressure) ruptures. It blasts only if its mixing rule says so.
  - "Plane crash": the plane flown into terrain explodes at its engine.
  - `CMD_EXPLODE` works on a resting rocket.
  - *Design (2026-12-15):*
    - `CMD_SET_TANK_EXPLOSIVE` (87) tags a tank with its propellant's TNT equivalence, rupture speed, mixing curve, skin and tear share. An engine is tagged by giving it a tank on its own nodes, as the plane's is. A world with no tag steps and hashes as before.
    - A tagged tank ruptures on one of three triggers: a contact closing at its rupture speed or faster; a blast front whose impulse over the skin, `I / skin`, reaches that speed; or its own beams torn past the share. `CMD_EXPLODE` (88) sets a tank off with a stated mixing share.
    - The mixing share rises in a straight line from 0 at 20 m/s to 1 at 40 m/s. A spread hashed from the step and the tank decides burst or blast, with no random state. The yield is fuel times TNT equivalence times the share.
    - A rupture acts at the start of the next step, at most 4 a step in tank order. Either way the tank's beams break and its fuel is lost, and `EVENT_TANK_RUPTURED` (30) gives the yield, 0 for a burst. A blast is an ordinary front at the tank's centre, and it throws the tank's own nodes outward at `I / skin`.
    - Defaults, in `src/propellants.ts`: rupture at 10 m/s; tear share 0.3; skin 20 kg/m², so a blast ruptures a tank at 200 Pa·s (about 70 m from a full rocket tank's 300 kg) and blasts it fully at 800 Pa·s. TNT equivalence: kerolox 0.20 (FAA, 14 CFR 420 Appendix E), hydrolox 0.60 (DoD 6055.9, from the Project PYRO tests), jet fuel 0.10 (**[assumption]**). The speeds, skin and share are **[assumption]**s for a game.
  - *Done 2026-12-15:* the scenes are in `src/tank-scenes.ts`, each with one hash on two runs.
    - "Rocket crash", full 1500 kg kerolox tanks: 5 m/s holds; 20, 25 and 30 burst; 35 blasts 227 kg; 40 blasts the full 300 kg.
    - "Tank chain": the set-off tank blasts at step 121 and the other two at 122.
    - "Plane crash": the engine's 150 kg jet-fuel tank blasts 13.8 kg on impact at step 18.
    - ABI 58, package 0.23.0. Details in the engineering record.
- [x] **22.3b Craters** (weight 7, **Opus**). Needs Plan 030's patch tables; uses Plan 032.3's `deposited` channel if it is there. *Observable:*
  - The crater law and its source in the engineering record. A 100 kg surface blast on soft ground leaves a crater within a stated tolerance of the law's radius and depth. A blast above the stated height leaves none.
  - The crater is removed material plus a rim. It saves, loads and hashes with the patch. A world with no blast hashes as before.
  - A crater larger than the deform patch (32 m) is cut only inside the patch. The page names this limit.
  - A craft resting on the ground next to the blast settles into the crater; it does not hang in the air.
  - Done 2026-12-15 (`core/src/crater.rs`, `core/tests/crater.rs`, `test/crater.test.ts`):
    - Law: Glasstone and Dolan, radius `K·W^0.3` with 1 kt (5e5 kg of TNT) at 18.3 m in dry ground, depth half the radius; none above `137 m·(W/1 Mt)^0.4`, measured from the charge's underside. 100 kg: radius 1.42 m, depth 0.710 m; the cut matches the depth exactly and the paraboloid's volume within 0.2 %.
    - `CMD_SET_CRATER` gives a ground row a law; presets in `src/surface.ts`. Hard rows (the pad) never crater. The dug soil comes out as erosion rows and a `ground-changed` event, like Plan 030's erosion.
    - **No rim yet:** it waits for Plan 032.3's `deposited` channel, which does not exist.
    - 1 kt on the 32 m patch is cut only inside it. No page shows a crater yet, so the page note waits for 22.6.
    - A ball resting where the crater opens drops 0.57 m into it; a parked ball beside it wakes with `WAKE_GROUND` and one far off stays parked.
    - ABI 59, package 0.24.0. Details in the engineering record.
- [x] **22.4 Determinism** (weight 3, **Sonnet**; **Opus** if a hash differs). *Observable:* every blast scene, including the chain, the crater and the big yield, gives one hash on 1, 2 and 8 threads and in WebAssembly.
  - *Done 2026-12-16:* `test/blast-threads.test.ts` tapes seven scenes in WebAssembly: the clad and the bare towers, a 1 kt nuclear burst (500 t of TNT, its front reaching 1 km) on the towers, the rocket crash, the tank chain, the plane crash, and the crater on sand. `core/tests/planet_threads.rs`'s replay test runs each natively on 1, 2 and 8 threads, and every hash matches. No core change was needed.
  - The tape code of 21.6 moved into `test/tape-world.ts`, shared by both thread tests. `scripts/run-22-4-checks.sh` runs the phase. The roadmap's determinism check waits for 22.5, which shows the hash unchanged with effects on and off.
- [x] **22.5 Effects** (weight 7, **Sonnet**). *Observable:*
  - Flash, fireball, a shock ring at the front's radius (22.2b), smoke column and thrown debris, driven by `EVENT_EXPLOSION`, from bounded pools seeded by step and vessel. The size scales with yield, up to a mushroom-shaped column for the nuclear case.
  - The hash is unchanged with effects on and off.
  - The effects stay inside the milestone 9 effects budget.
  - The CPU twin agrees with the shader within 1e-3 m.
  - *Done 2026-12-17:* `src/effects/explosion.ts` turns each `EVENT_EXPLOSION` into a flash, a fireball, a smoke column (a stem and a cap from 50 t of TNT), thrown chunks and a ground ring that follows the blast row's `front`. It reads the rows through the frame input (`readFrameInput` and the page's `blasts` read). Pools: 4096 puffs, 2048 chunks, 16 rings, 8 blasts a frame. `web/stage3d.ts` draws them with `makeBlast` and `drawBlast`, and the craft page feeds them wherever its effects run.
  - `test/explosion-effect.test.ts`: the look grows with the yield (fireball 5 m at 100 kg, 45 m at 1 kt). The 32-bit copies are at worst 1.0e-4 m off, 14 km from the origin. The pools stay bounded. The same frames give the same pools. In the blast towers (400 kg), bare towers (1 kt), rocket crash and tank chain, the layer sees every blast, the hash is the same on and off, and the layer costs at most 0.03 ms a frame on average. No page shows a blast yet; the Explosions page comes in 22.6.
- [x] **22.6 Explosions page and video** (weight 8, **Sonnet**; ticks **Haiku**). *Observable:*
  - A new page, "Explosions": blast near a tower, a yield slider from 1 kg to 1 kt, a crater, and effects on and off.
  - "Rocket crash" (blast and burst) and "Plane crash" on the Explosions page. *Changed 2026-12-17:* planned for the craft page's Crashes group, but that page loads one craft file per scene and the rocket crash is six loose tanks, so both crashes sit with the other blasts.
  - A narrated video kept local, with audio checked.
  - The roadmap's checks ticked.
  - *Done 2026-12-17:* `web/explosions.html` and `web/explosions.ts` run six scenes from `src/explosion-scenes.ts`: the blast law on nine free probes, a blast near two clad towers, bare frame towers, a crater on sand, the rocket crash and the plane crash. A yield slider from 1 kg to 1 kt (fixed by the fuel in the crashes), effects on and off, and slow motion. Each scene reports what it measures in plain words, and the hash under *details*. The clad towers' walls are drawn as plates (`web/blast-walls.ts`) that turn orange and fly once all four ties break.
  - `test/explosion-scenes.test.ts` runs the scenes in Node: every probe within 0.23% of the published curve at 1 kg, 400 kg and 1 kt; at 400 kg the near tower loses 3 of 24 walls and the far one none; the bare near frame breaks 44 members; the 2000 kg crater is 1.74 m deep and 3.5 m wide as the law gives, the box rests 1.6 m below the old ground, and the save loads and runs on the same; the rocket crash's tanks hold, burst or blast as in 22.3, and the plane's tank blasts 13.8 kg. One hash with the effects on and off for the tower, crater and rocket crash.
  - `test/explosions-page.test.ts`: each scene on the built page ends on Node's hash, and the tower with the effects off too. A narrated video, `artifacts/videos/explainers/explosions/` (kept local).

## Open questions

1. **Is the scaled-impulse fit, with no shielding, real enough?** Default: yes for version 1. Shielding is Later, and it is named on the page.
2. **A blast on the Tiny planet?** Default: no extra work. Blasts read positions only, and one scene can reuse the planet if it helps the video.
3. **Is a nuclear blast taken as half its yield in TNT good enough?** Default: yes for version 1. Heat and radiation are not simulated, and the page says so.
4. **Should one patch hold a bomb crater?** A 1 kt crater is far wider than the 32 m deform patch. Default: clip the crater to the patch in version 1. A coarser crater layer over a wider area is Later.

## Later

- **Shielding.** A wall shading what stands behind it needs line of sight.
- **Altitude.** The blast law would scale with air pressure, so it holds at altitude.
- **Fireballs that burn.** Heat damage, fire and radiation.
- **Shaped charges.**

### North Star: pressure-held tanks and implosion (Bruno, 2026-12-14; not scheduled)

**What it is.** Some tanks have a skin so thin that it holds its shape only because the gas inside pushes out; the Atlas rocket's balloon tanks were one. On the pad, a tank that loses pressure sags and folds under its own weight. In flight, at maximum dynamic pressure, a tank with too little pressure inside buckles under the air load. If the pressure outside is higher than inside, the tank is crushed: an implosion.

**What ribcage already has.**
- Closed hulls with outward-wound triangles, and compartments with a rest volume ([Plan 007](/docs/plans/007_ground_and_water.md), `core/src/hull.rs`).
- The live enclosed volume of each compartment (`compartment_volume`).
- Breach detection and flooding.
- A load on each hull triangle, through its area and normal (buoyancy).
- Tension-only rope beams ([Plan 023](/docs/plans/023_control_parts.md)) and plastic yield.
- Fuel held on tank nodes ([Plan 021](/docs/plans/021_fuel_and_staging.md)).
- Air density by height.

**What is missing.**
1. A gas pressure for each compartment, for example `p = p_set · (V_rest / V)^γ`. It would push on each live hull triangle with `(p − p_outside) · area` along the outward normal, the same shape as buoyancy.
2. The outside pressure, from the air model and, under water, from depth.
3. A leak. A breach or a vent command lets `p` fall to the outside pressure over a stated time.
4. A skin that cannot hold itself up: beams weak in compression, such as rope beams or members that buckle early, so that only pressure gives the tank its shape.
5. Events for a vented tank and a buckled tank.

**How much work.** About one spike-sized phase. The force is no harder than buoyancy, and the volume is already computed. The risk is the solver: a load that rises as the volume shrinks follows the skin as it moves, and could make it ring.

**The spike would check three things.**
- A 3 m pressurised tank stands on the pad, and folds when vented.
- A pressurised tank holds in a 30 kPa airflow, while one with too little pressure buckles.
- The run is deterministic.

**Where it belongs.** If Bruno wants it, it gets its own plan, because it touches hulls, aero and fuel rather than blasts. It is noted here because a burst tank (22.3) is the same event seen from the other side.

## Rules this plan keeps

- Deterministic: own `exp` and `log`, frozen coefficients, nodes visited in ascending order.
- Damage only through the solver: no beam is broken by the blast code itself, except an exploding part's own beams. A crater changes the ground, not beams.
- One impulse law for every target (nodes, surfaces, breakable solids, fracture structures, the ground), applied once per front.
- No random state: a burst-or-blast choice comes from a hash of the step and the part.
- Effects never feed back into the simulation.
