export default {
  audio: "planet-coast",
  page: "planet.html",
  out: ["artifacts","videos","planet-coast"],
  segments: [
    ["launch", "This hopper climbs off a tiny planet with its engine at full. It starts fully simulated, in orange. Once the load holds steady it rests: green and rigid."],
    ["rest", "Engine off. It goes on resting, and the solver does four passes a step instead of nineteen."],
    ["coast", "Now the coast runs four times faster. In an earlier browser timing, a resting hopper cost eighteen times less per step."],
    ["burn", "The landing burn wakes it. While the thrust holds steady it can rest again briefly. It touches down at two metres a second, with nothing broken."],
    ["hit", "Same climb, but no landing burn. It stays resting all the way down, and wakes the moment it touches."],
    ["end", "Then it breaks like any other crash. A touch, or a change of thrust, wakes it."],
  ],
};
