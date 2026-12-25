# Characters: design brief

Written 2026-12-09 as a draft, then revised the same day after an Opus review that checked it against the code (see "Review changes" at the end). It is the design behind roadmap milestone 24; the phase plan is not written yet.

**TL;DR.** Two characters, a humanoid walker and a cat, built from rigid capsule pieces on hinges with torque-capped motors. The cheat that makes them playable is a **balance assist** in the core: a capped twist that keeps the torso upright, a capped spring that holds the hips at standing height, and a capped push toward the wanted speed. All three act only while a foot is on something, and push back on it. One dial, `assist`, runs from 0 (full ragdoll) to 1 (never falls). A load that holds the assist at its cap knocks the character down; a separate, stronger get-up ramp stands it back up. Limbs tear off at a new **pin break**, like any other part; an infinite break force keeps a character whole. Googly eyes are drawn only, stepped at 60 Hz, never in the hash.

## Where it fits today

- The spec names walkers: hinge and servo parts "for walker legs", and a walker brain (an assisted gait), which the roadmap had under Later. The assisted gait moves into milestone 24; a walker with no assist stays Later.
- Already built: rigid bodies (milestone 5), hinges, limits, servos with a torque cap, locks with a break torque (11), ground friction (7), the local up (20, `planet.rs:101`), events (18).
- Comes first: explosions (16), the blast law characters are thrown by.
- Not built: the assist, a gait, a pin break, character parts, eyes.

## Three tiers on one body

| Tier | What it is | Assist | Cost |
| --- | --- | --- | --- |
| T0 capsule | One rigid capsule. Human upright, cat lying along its length. Moved by the assist's push alone. | Always on | Cheapest; a crowd |
| T1 active ragdoll | Torso and head (welded), legs (two or four) as capsules on hinges with servos, arms swinging free. A gait swings the legs. | 0 to 1, the dial | A few bodies and joints each |
| T2 true balance | No assist; the gait balances on its own. | 0 | Later |

T0 and T1 share the torso and the assist, so a game drives both the same way: a heading and a speed. The fun mix is found on a page with a slider, and the dial can change over time (lower while stunned).

## The balance assist (core)

- **Three capped parts, all toward the local up:** a twist on the torso toward upright and the wanted heading; a spring and damper holding the hips at standing height (the "hover", so the legs mostly swing and do not carry the whole weight, as in Gang Beasts-style games); a push toward the wanted speed.
- **Only while a foot touches something, and equal and opposite on it.** Otherwise it is spin from nowhere: a character could straighten itself in mid-air, or steady itself on a raft without the raft being pushed back. The energy monitor and the resting-energy test count it as outside input.
- **In the core, not sent by the host.** A host force does act every substep, but it is worked out once per step from old numbers, so a stiff spring rings; and it wakes parked bodies (`park.rs:20`). In the core it runs in the substep loop like a joint drive, and adds nothing to the hash when no character exists.
- **Knock-down.** When the assist has been held at its cap for about 0.2 s, or the tilt passes a stated angle, it drops to zero. The push counts only while the body moves faster than it was told to, so getting up to speed is not a shove. That covers shoves, crashes and blasts with no separate hit sensor.
- **Get-up.** The normal cap is by design too weak to lift a body off the floor (about 620 N·m for 70 kg). After a recovery time a scripted ramp raises the hover, then the twist, over about 1 s, with its own higher cap.
- **Cat.** Four legs stand on their own, so a low twist cap is enough, and the body is kept level with the ground's slope rather than the local up. A mid-air turn to land on its feet is the cat's signature: a declared cheat, the one exception to "only while a foot touches". **The cat always lands on its feet**, dropped or thrown from any height and any way up, as long as it has the fall time to turn.

## Legs, gait and feet

- **Hinge-only legs in version 1.** The core has hinges, sliders and wheel units, no ball joint. Two hinges in a row need a tiny body between them, which the body code refuses below a size (`body.rs:48`) and which hurts stability. Legs swing front to back; turning comes from the assist's heading. **Decided** on the default: a ball joint (cone and twist limits) goes on the Later list.
- **The gait runs in the core**, fed a heading and a speed only when they change. Servo targets per joint per step from TypeScript would be many commands a step per character across the WebAssembly boundary, and a core gait can react to a foot touching down within a substep.
- **Feet of two or three points** (heel and toe), so a foot can hold a turn instead of rolling.
- **Limbs do not collide with each other** (self-collision is off by default and milestone 13 is open); joint limits keep them from passing through each other.
- **Servo caps** scale from body mass and leg length. **[guess]** Hip and knee about 2 to 3 times body weight times leg length, a cat's legs relatively stronger; tuned on the page.

## Damage

The consuming game is a space program with humans and humanoid robots. What it wants is injury, not gore: a fall from a ladder that is too high hurts a leg so it stops working, a hard knock dislocates an arm. A limb flying off belongs to a robot hit by a vehicle, not to a person who tripped. So ribcage gives **joint health with three states** and reports them; the game decides what an injury means.

| State | What the physics does | Trigger |
| --- | --- | --- |
| Healthy | Servo at full cap, limits as built | — |
| Hurt (dislocated) | The joint goes limp: servo cap drops (to zero for a dislocation), limits widen by a stated angle; the limb stays on | The joint's load or an impact on the limb passes its hurt threshold |
| Torn off | The hinge pins let go and the limb flies free | A much higher threshold, **off (infinite) by default**; a robot profile turns it on |

- Each joint takes damage from the load it carries and from impacts on its limb, so a long fall onto the feet hurts the legs and a side hit hurts an arm. Events carry the joint, the state and the impact speed.
- A fall also sends one **hard landing** event with the speed, so the game can stun, knock out or kill without ribcage deciding.
- The game can set any joint's strength and state itself, through commands that already exist for servo caps, to heal it, make a limb weak or script an injury.
- **Profiles:** `cat` (indestructible: never hurt, never torn), `human` (hurt on, tear off) and `robot` (hurt on, tear on at a high threshold). Thresholds are **[guess]** values, tuned on the page.
- **A new pin break** is needed for tearing: today a lock that breaks only goes free and the hinge pins stay joined (`joint.rs:44-48`).
- **Bodies never deform** (`SEG_NEVER_LIVE`, `segment.rs:33`), each piece with at least four points not in one plane. Damage happens at the joints; bones do not bend. This is a rigid shortcut next to the rule that demos are destructible, **accepted by the owner** (2026-12-09): a lattice body would cost about ten times more per character for little gain.
- **Blasts.** A node's blast share scales with its radius squared (Plan 022), so character points get radii that match the body's real size, checked against a crate of the same mass.

## Rest, vehicles and cost

- **Idle characters rest by parking the whole group.** Jointed pieces never sleep (`sleep.rs:274-282`), so a character rests only by parking. Any command not tied to one character wakes every parked group (`park.rs:25`), so character commands must name their character.
- **Seats.** A locked seat joint would stop the seat's section ever sleeping. Instead, while seated the character is drawn on the seat and counted only as seat mass; on ejection or a crash it is spawned again as a ragdoll with the craft's speed and spin, so momentum is kept.
- **Cost.** Milestone 14 already misses its step budget (4.7 to 7.0 ms), and every joint costs several solver passes a substep. The milestone measures a crowd of 50 and states its cost.

## In ribcage or in the game

| In ribcage (built and tested here) | In the consuming game |
| --- | --- |
| The character controller: assist, hover, push, knock-down, get-up, the dial | What the player presses; camera |
| Legs that push to move: the gait from a heading and a speed | Ladders, climbing, interacting, animations on top |
| Joint health states, profiles, thresholds and their events | What an injury means: limping, health, knock-out, death |
| Seats and ejection with momentum | Which parts have seats, boarding |
| Googly eyes as a test view of motion | Faces, suits, robot looks |
| The Characters page tuning the fun, semi-realistic feel | Balancing for its own gameplay |

The rule: anything that needs the solver, the substep loop or the hash is ribcage; anything that is a meaning or a look is the game.

## Googly eyes

Each eye is a white disc on the head with a pupil rolling inside it: a small damped weight on a circle, pushed by gravity and the head's acceleration, bouncing off the rim. Drawn only, never in the hash, but **stepped at 60 Hz from sim state** rather than per screen frame, so they look the same at any frame rate. A knock sends them spinning; walking makes them jiggle.

## Events a game needs

Fell, stood up, footstep (for sound), joint hurt, limb lost, hard landing, seated, ejected, stuck (cannot get up for a stated time).

## How it would be shown

A "Characters" page with three characters, each showing one thing, all with googly eyes, the assist slider and a shove button, on flat ground and the tiny planet:

- **Cat:** indestructible, cannot be hurt; thrown, dropped or blasted, it always lands on its feet.
- **Human:** the injury demo: a fall from too high leaves a leg limp, a side hit dislocates an arm, it gets up and limps on.
- **Humanoid robot:** the explosion demo: a blast throws it and tears limbs off; it rides a rover and is thrown out in a crash.

A narrated video, as every milestone.

## Suggested phases (for the plan)

| Phase | Observable |
| --- | --- |
| C0 Capsule and assist | Stands 10 minutes with flat energy; recovers from a shove under the cap, falls over it; a world with no character hashes as before; one hash on 1, 2, 8 threads and WebAssembly |
| C1 Fall and get up | Up within 3 s on flat ground and the tiny planet; fell and stood-up events |
| C2 Human legs, core gait | Walks 20 m within 1 m of its line, turns 90°, climbs a 15° slope |
| C3 Cat | Trots; dropped upside down from 2 m and thrown tumbling from 20 m, lands on its feet every time; never hurt by anything |
| C4 Damage | Human: a fall from a stated height hurts the legs so they go limp, a side hit dislocates an arm, the limb stays on. Robot: a limb tears off only above its high threshold. Events for each |
| C5 Blast | Robot thrown by distance as the blast law says and losing limbs near the blast; the cat lands on its feet unhurt |
| C6 Seat | Rides a rover; a crash throws it out with momentum kept |
| C7 Crowd and rest | 50 characters under a stated cost per step; idle ones park |
| C8 Page and video | Googly eyes, slider, the page, a narrated video |

## Decided

- Owner, 2026-12-09: "lets add it after explosions". Roadmap milestone 24, weight 6, worked after 16; T0 and T1 are in it, T2 stays Later.
- 2026-12-09, on the review's default: hinge-only legs in version 1, the ball joint Later.

- Owner, 2026-12-09: rigid body pieces are fine; damage is injury at the joints (dislocate, limp), limbs stay on; tearing off only at serious impacts, off for humans, on for robots. Ribcage builds and tests the character controller, legs pushing to move, the tuned assist and the googly eyes; meanings and looks are the game's.

## Review changes (Opus, 2026-12-09)

Checked against the code before taking. Wrong in the draft: a broken joint does not free a limb (a pin break is new), and the core has no ball joint. Changed: the assist acts only on contact with an equal push back; knock-down by time at the cap; a separate get-up ramp; the gait in the core; seats as drawn mass; cat level to the slope with a mid-air turn; eyes stepped at 60 Hz. Added: hover and forward push, two- or three-point feet, parking for idle characters, blast radii, events, crowd cost, phases.
