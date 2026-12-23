// Plan 028, phase 28.10: Characters explainer; `characters.demo.mjs` picks the beats by `SHORT`.
export default {
  audio: "characters-walking",
  recipe: "characters",
  page: "characters.html",
  out: ["artifacts","videos","characters","walking"],
  segments: [
    ["flat", "Walking on flat ground, and turning. The feet are placed by the controller, and everything else follows from the physics."],
    ["slope", "A fifteen degree slope, with the same controller."],
    ["rocks", "A field of rocks. They can stumble, and the counters show it."],
    ["crowd", "Fifty of them at once. They stand, walk for three seconds, stop, and park, so the core stops spending time on them."],
  ],
};
