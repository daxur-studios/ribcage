// Plan 023, phase 23.9: two control-parts videos (the recorder caps one at 120 s), one recipe
// (`controls.demo.mjs`) picks the scenes by the name in `SHORT`.
export default {
  audio: "controls-surfaces",
  recipe: "controls",
  page: "craft.html",
  out: ["artifacts","videos","controls","surfaces"],
  segments: [
    ["chute", "Plan twenty three, part two: chutes and surfaces. Chute landing, in the Flight group. The hopper two hundred and fifty metres up. The chute opens reefed at one second, then fully at six, and the hopper comes down slowly onto its legs."],
    ["torn", "Chute torn. Eight seconds of free fall from two kilometres, then the chute opens in a quarter of a second. The lines snap, and the canopy tears away. Twelve seconds, on the recording's hash."],
    ["airbrake", "Airbrake. The reference plane in level flight. A servo swings the panel into the flow at one second, and stows it at two and a half. Four seconds, on the recording's hash."],
    ["surfaces", "Moving surfaces. A wing on a stand in a fifty metre a second wind. The flap and aileron run their timeline, then the flap's hinge pins break, and the flap tears away. Ten seconds, on the recording's hash."],
    ["close", "Every scene on this page runs the same controller as its headless test, and four of them land on their recording's hash in the browser. The RCS and grid fin pilots use the browser's own trigonometry, so they drift from the recordings by a rounding error. Each scene has a button for every action its craft has."],
  ],
};
