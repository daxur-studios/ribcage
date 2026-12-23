// Plan 035, 35.1 and 35.2: the Heat page, played live. Numbers are the page's own reports, read 2026-12-19.
export default {
  audio: "heat-craft",
  page: "heat.html",
  frameMin: 0.01,
  segments: [
    ["start", "Heat now works on any craft. Two identical rockets stand side by side. The left one has a fire at its foot. The right one stays cold."],
    ["weak", "The colours are real temperatures from the simulation. As the bottom heats up, its beams lose strength. At about twenty one seconds they can't carry the rocket any more, and it starts to come down."],
    ["down", "Nothing here is scripted. Hot beams bend, snap and melt, and the rocket sinks onto its own wreckage. Its cold twin has not moved."],
    ["venus", "Now a small lander on a world as hot as Venus. There is no fire, only thick air at four hundred and sixty four degrees. It soaks through the whole craft, until the legs give way."],
    ["cool", "The same lander again. This time the air cools down after twenty seconds. The beams cool too, and it stays standing."],
    ["hotter", "The rocket can stand on that Venus world. But at six hundred degrees, the whole frame goes soft, and it comes down."],
    ["close", "Next come tank fires on any craft, then re-entry. The material numbers are still drafts, and fire does not spread yet."],
  ],
};
