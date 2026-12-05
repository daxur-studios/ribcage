# Round planets: design brief

Written 2026-12-05 by Opus, on the default of [Plan 019](/docs/plans/019_roadmap_gaps_and_model_allocation.md) (question 2). It is the design behind roadmap milestone 20, whose phase plan is [Plan 020](/docs/plans/020_round_planets.md). It decides the frame, the gravity function, sleep on a sphere, round ground, round water and air, and the measurements that prove each. Like the milestone 5 and 8 briefs, it is written before any code, because a wrong choice here costs a re-record of every scene.

## The requirement

A craft resting on a round planet goes to sleep and stays asleep. The consuming game's previous engine could not do this. Its sleep knew one "down", and a radial force pushed in from outside woke every body every step. In ribcage, too, a force sent through `CMD_ADD_FORCE` wakes a sleeper when it changes by more than the node's weight (`core/src/sleep.rs`, wake triggers; `core/tests/air_channel.rs`). So round gravity must be computed by the core, as gravity, never sent in by the host.

The second requirement is that nothing changes for a flat world. With no planet set, every recorded hash stays the same, bit for bit.

## What the code has today (read 2026-12-05)

| Place | What it does | Round-planet problem |
| --- | --- | --- |
| `sim.rs` `gravity_at(_pos)` | A free function that returns `(0, −9.81, 0)` | It has no access to the world, so it cannot read a planet |
| `solver.rs` (live nodes, per substep) | `gravity_at(pos)` per node | Right shape once gravity takes the planet |
| `body.rs` (rigid bodies) | `gravity_at(centre)` times the mass | Gravity at the centre only: on a small planet that is wrong in size and direction across the craft (below) |
| `contact.rs`, `sleep.rs`, `wheel.rs` | Contact margins use `gravity_at(p).length()` | Fine; only the size is read |
| `sleep.rs` (weight per node) | `gravity_at(p).length() / inv_mass` | Fine |
| `contact.rs`, `sleep.rs`, `wheel.rs` | The ground is `terrain.surface_at(p.x, p.z)` or `plane_at(p.x, p.z)`: a height map `y = h(x, z)` | The lookup is by `x, z`; a sphere needs a lookup by the 3D point |
| `sim.rs`, `task.rs`, `wheel.rs` | Ruts: `contact_stamp(material, x, y, z, ...)` lowers the deform grid's height | The grid is a flat `x, z` square |
| `water.rs`, `hull.rs`, `sleep.rs` (afloat) | Surface height `level + waves(x, z)`; buoyancy uses `−gravity_at(ZERO).y` | Height along `y`, gravity sampled at the origin |
| `aero.rs` | Density `ρ0 · exp(−y / H)`, with `y` the weighted height of an element's nodes | Altitude is `y` |
| `sim.rs` energy monitor | `−m · g.y · y` | Flat potential |
| `estimate.rs` | Gravity sampled once at the origin | Must be per node |
| `solver.rs` tests | `const G = 9.81` | Test code only; no change needed |
| `wire.rs`, `task.rs` | An island travels to a pool worker as bytes, with the settings the solve reads | The planet must travel with it, or pool workers fall back to flat gravity and the hashes split by thread count |
| `CMD_SHIFT_GROUND`, `CMD_MOVE_VESSEL` | Shift the ground; move a vessel by a staged rotation and shift | The shift must move the planet centre too. The staged rotation already lets the host stand a craft on any point of a sphere |

The good news, as Plan 019 found: everything that reads gravity already does so per node, and sleep reads only its size.

## Decisions

Each decision is made against the library's stated goals: deterministic, real time, semi-realistic. Each one names the measurement that would overturn it.

### D1. Frame: the origin stays near the action; the planet centre is a point in the world

The world keeps its local origin, as milestone 12 built it (proven to 100 km from the origin). A planet is a centre `c`, an `f64` point that may be far away, such as `(0, −R, 0)` for a planet whose north pole is at the origin. Gravity, ground, water and air are computed from `p − c`.

- **Why not a planet-centred frame?** In a planet-centred frame every craft on a 600 km planet sits 600 km from the origin. That is outside the proven range, and four part types drift after a 1,000 km teleport (milestone 12, known issue). With a local origin the craft stays near zero and only the planet centre is far away. `p − c` at 1,000 km keeps about 1e-10 m of precision in `f64`, so nothing is lost.
- **Moving the origin.** A craft that travels far is brought back near zero with the existing rebase: `CMD_SHIFT_GROUND` plus `CMD_MOVE_VESSEL` in mode 2. On a planet the shift also moves `c` by the same amount. Rotating the frame is not needed, since gravity comes from `c` and nothing else in the core assumes a direction.
- **Overturned if** a scene on a 1,000 km planet, rebased near zero, behaves differently from the same scene at the north pole by more than milestone 12's tolerances.

### D2. Gravity: inverse square toward the centre, set by one command

`World.planet: Option<Planet>`, holding the centre `c`, `μ = g0 · R²` (from the surface gravity `g0` and the reference radius `R`, which is easier to state than `GM`), the ground radius and the sea radius. A new command, `CMD_SET_PLANET` (ABI 36), sets it. With no planet it is `None`.

```text
gravity(p) = (0, −9.81, 0)                       no planet: the same bits as today
gravity(p) = −μ (p − c) / r³,   r = |p − c|      r ≥ R_min
gravity(p) = −μ (p − c) / R_min³                 r < R_min (a solid ball inside, so there is no singularity)
```

`R_min` is half the ground radius. Only `+ − × ÷` and `sqrt` are used, so native code and WebAssembly agree on the bits.

- `gravity_at(pos)` becomes `gravity_at(planet, pos)`, where `planet` is a small `Copy` value. The solver, bodies, contact, sleep, wheels and the estimator get it from the island settings, the same way they get the substep rule. `wire.rs` packs it into the task bytes, so every pool worker uses the same planet. The test `reply_carries_every_written_field` is extended to cover the planet.
- **Hash.** The planet is hashed once it has been set, using the `ever` pattern that `Air` already uses. A world that never sets it hashes as today.
- **Strength at height.** On a 100 m planet with `g0 = 9.81`, gravity at the top of an 80 m tower is 0.31 g. That is real, and it is one reason the page planet is larger (D9).
- **Overturned if** a flat scene's hash moves, or the extra cost per node is over 5% of a step (measured in 20.7).

### D3. Rigid bodies: gravity summed over their riders on a planet

A rigid body today takes gravity at its centre times its mass. On a 100 m planet, gravity's direction changes by about 3° across a 10 m craft and its strength by about 10%. A body asleep under centre gravity would then feel a different force and torque from the same craft awake. Every switch between the two would add a small kick, which is exactly what milestone 5 forbids, since switching must not add energy.

- **Decision.** With a planet, a body's gravity force is `Σ mᵢ g(pᵢ)` and its gravity torque is `Σ (pᵢ − x_c) × mᵢ g(pᵢ)` over its riders, computed once per step at the step's start positions and held for the substeps. A body moves less than a millimetre against a radius of 100 m or more within one step, so the error is under 1e-5 of the force. With no planet, the code keeps today's centre formula, so the flat bits stay the same.
- **Cost.** One pass over the riders per body per step, the same order as the pass that refreshes them. A sleeping fleet of N craft costs O(riders). This is measured in 20.7.
- **Overturned if** the switch test of milestone 5 (momentum and spin kept to 1e-12, no energy gain) fails on a planet, or the per-rider pass costs more than 10% of a sleeping fleet's step.

### D4. Sleep: no new rule, only a 3D ground lookup

The sleep and wake rules read load as a fraction of yield, the size of gravity, contact range against the ground plane, host force jumps, throttle changes and joint motion. None of them reads gravity's direction. On a planet:

- Contact range uses the ground plane under the node (D5), which is the local tangent plane. That replaces the `plane_at(p.x, p.z)` lookup.
- The force-jump trigger reads host forces only. Gravity is not a host force, so it never trips that trigger. This is the property the previous engine lacked.
- The afloat test uses the round water depth (D6) in place of `p.y < height(x, z)`.
- The estimator samples gravity per node rather than once at the origin. A never-live rigid segment's reading is otherwise wrong on a small planet.

No threshold changes. The brief predicts that a craft at rest on a sphere sleeps within the flat-ground time, because in the craft's own frame the loads match flat ground with a slightly bent "down".

- **Risks to measure.** (1) Creep: a body asleep on a curved surface rolls or slides a little each step. The test is less than 1 mm drift and less than 0.01° of turn over 60 s at all six places. (2) The estimate's calibration jump at the switch is larger on a planet. The test is that the sleep step stays within 20% of the flat run's. (3) A stack or the caught booster on a pinned tower wakes on its own. The test is zero wakes in 60 s.
- **Overturned if** any of these fails and a fix inside the existing rules does not close it. Phase 20.4 then writes the new rule, and that work is Opus's.

### D5. Round ground: a cube sphere of radial heights, plus a fine patch that moves

A height map over a plane cannot wrap a planet. The choices:

| Option | For | Against |
| --- | --- | --- |
| **A. A bare sphere with materials** | Exact, cheap, a few lines | No hills, and no ruts that stay |
| **B. A cube sphere: six face grids of radial heights** | Hills anywhere, the same triangle rules as today, ruts possible | Six faces have seams, and cells are uneven in size |
| C. A flat height map bent into a curve | Reuses everything | Breaks down past a few hundred metres, and cannot go round |

**Decision: B, with A as the case where every height is zero.**

- **Faces.** Each face has a direction axis and two tangent axes. A point `d = p − c` belongs to the face of its largest component. Ties go to a fixed order, `+x, −x, +y, −y, +z, −z`. Face coordinates are the **gnomonic** ones, `u = d_a / |d_n|` and `v = d_b / |d_n|`, each from −1 to 1. These use only division, with no `atan`, so they give the same bits everywhere. The cost is that cells are up to about 1.7 times longer at a face's corner than at its centre. That is accepted, and it is stated on the page.
- **Heights.** Each face is a grid of up to 129 by 129 radial heights above the ground radius: six faces of 16,641 heights each, 800 KB at the limit. A vertex sits at `c + dir(u, v) · (R + h)`, where `dir` is the normalised `(u, v, 1)` in the face's axes. A grid cell splits into two triangles by the same diagonal rule as `terrain.rs`. The contact holds the exact 3D plane of its triangle for a step, as it does today, so the surface is continuous and the renderer draws the same triangles.
- **Seams.** A vertex on a face edge is computed from its canonical face, the first one in the fixed order, so the two faces that share it read the same bits. The edge heights of the second face are not stored; they are read from the canonical face. A test rolls a ball across every edge and every corner and finds no step in the plane distance above 1e-9 m.
- **Lookup.** `surface_at(p: Vec3) -> Surface` (a plane and a material) replaces `surface_at(x, z)`. Flat terrain implements the same call with `p.x, p.z`, so callers change once and flat bits stay the same. The ground becomes `enum Ground { Flat(Terrain), Planet(PlanetGround) }`.
- **Fine patch and ruts.** At 129 vertices on a face, a 100 m planet has cells about 1.2 m long, and a 1,000 km planet has cells about 12 km long. So, like today's 32 m deform grid, a fine patch of 128 by 128 vertices sits on one face near the action. Its spacing is set in face coordinates, about 0.25 m at the patch centre. It stores radial heights that only go down (stamps), and the host moves it as the craft moves, as `CMD_MOVE_DEFORM_GRID` does today. Inside the patch the patch is the ground. The stamp becomes `contact_stamp(material, p, radius, jn)` and lowers radial heights. The wheel stamp's `p.y + patch` offset becomes "along the local up".
- **Materials.** One material per face cell, using the same table of eight rows. The patch reads its cell's material.
- **Overturned if** contact on the faceted sphere jitters a sleeping craft (D4's creep test), or the seam test fails. The fallback is option A for the base, with only the patch carrying height.

### D6. Round water

The sea is a sphere of radius `R_sea` about `c`. Depth is `R_sea + wave(p) − |p − c|`, measured along the local up. Buoyancy and water drag act along `−ĝ(p)`, and their size uses `|g(p)|`, not `−gravity_at(ZERO).y`.

- **Waves.** Gerstner waves are defined on a plane. On a sphere they are taken in the local tangent frame of a reference point, the action point the host sets with the patch. They are valid within a stated distance of it, and still water lies beyond that. Milestone 20's check asks only for "a raft floats on a round sea", so a still round sea is the required part. Waves on a round sea are an optional slice in 20.6, done only if the still sea passes early.
- The afloat test and hull flooding read the same depth function.

### D7. Round air

Altitude is `|p − c| − R`, and density is `ρ0 · exp(−altitude / H)` with the core's own `exp`. Wind is one world vector, as today. A per-planet wind that follows the surface is Later. With no planet, altitude is `y`, so the bits stay the same.

### D8. Energy monitor

With a planet, potential energy is `−μ m / r` (or the solid-ball form inside `R_min`). With no planet it is today's formula. The ten-minute no-energy-gain checks are repeated on a planet.

### D9. Sizes and the demo planet

- **Supported:** reference radius 100 m to 1,000 km, from Plan 019's question 3, on its default.
- **The page planet:** radius 250 m, `g0 = 9.81`. On it, orbital speed at the surface is `sqrt(g0 · R)` ≈ 50 m/s, escape speed is about 70 m/s, and gravity at the top of the 80 m catch tower is 0.57 g. A rover at 8 m/s goes round in about 3.3 minutes. A hopper at full throttle could reach orbit, which makes a good closing shot. Hopping across to the far side is the check.
- **The equivalence planet:** radius 1,000 km. At the north pole a craft must behave like the same craft on flat rock, within milestone 12's tolerances. That is the strongest test that nothing is special-cased.

### D10. The host

- The TypeScript twins mirror the planet ground (`src/terrain.ts`) and the round water (`src/water.ts`), and are checked against the core within 1e-9, as today.
- **Placing a craft.** The host stands a built craft on the planet with the staged transform (`CMD_SET_MOVE` and `CMD_MOVE_VESSEL`, mode 1), which rotates the craft's +y onto the local up at the chosen point. No new command is needed.
- **Drawing.** A cube-sphere mesh is built from the same heights, the patch is drawn over its face, and the camera's up is the local up. This is visual only and leaves every hash the same.
- **Out of scope:** the flight autopilots, which assume +y is up. The plane is not on the planet page.

## What is not decided here

- Planet rotation stays Later: version 1 planets do not spin.
- More than one planet's gravity at once stays Later. A consuming game puts a craft on rails between planets (milestone 19).
- The patch is moved by the host, not automatically. Whether the core should move it is left to 20.5, depending on how the rover laps feel.

## Measurements that prove it (Plan 020 uses these as its observables)

| | Measurement | Pass |
| --- | --- | --- |
| R1 | Every recorded hash in the repository with no planet set | Unchanged |
| R2 | A free node dropped 10 m on a 100 m planet; a node in a circular orbit, with the ground off, for 10 orbits | Fall time within 1e-6 of the analytic value; orbit radius within 0.1%; energy drift at rounding level |
| R3 | A body put to sleep and woken on a 100 m planet, the milestone 5 switch test | Momentum and spin kept to 1e-12, no energy gain |
| R4 | A ball rolled over every face edge and corner of the cube sphere | No plane-distance step above 1e-9 m; no wake |
| R5 | Hoppers, a rover and the catch tower at both poles and four equator points of the 250 m planet | Asleep within 1.2 times the flat-ground sleep step; zero wakes in 60 s; drift under 1 mm and 0.01°; a knock wakes only the knocked craft |
| R6 | The hopper at the north pole of the 1,000 km planet against the hopper on flat rock | Same sleep step within 5%; rest positions within 1 mm |
| R7 | The rover once round the 250 m planet; a hopper hop to the far side | Back within 5 m of the start; ruts in the patch; legs take the landing with no break |
| R8 | A raft on the round sea; air density at five altitudes | Draft within 2% of the flat draft at the same local g; density matches the formula to 1e-12 |
| R9 | Every new scene on 1, 2 and 8 threads, natively and in WebAssembly, for radii 100 m, 10 km and 1,000 km | One hash per scene |
| R10 | The cost of planet mode on the B3 scene and on a sleeping fleet of 16 | Under 5% and under 10% added |

## Risks, ranked

1. **Sleep creep on facets** (D4, D5). The most likely failure. The mitigation is option A's exact sphere for the base, plus the patch.
2. **Face seams** (D5). This is plain bookkeeping, but one wrong edge makes a ridge that wakes everything rolling over it. R4 catches it.
3. **Body gravity mismatch** (D3). The decision above removes it at a stated cost.
4. **The pool worker missing the planet** (D2). It would make the hash differ by thread count. R9 catches it, and the `wire.rs` test is extended first.
5. **Cost.** One more `sqrt` per node per substep. R10 measures it.
