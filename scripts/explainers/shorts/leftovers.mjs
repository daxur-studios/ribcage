export default {
  audio: "engine-leftovers",
  page: "craft.html",
  out: ["artifacts","videos","engine-leftovers"],
  segments: [
    ["intro", "Milestone nineteen's leftovers, on the craft page: the scale scenes, a rover far from the origin, the self-collision guard, and a new Stability group."],
    ["scale", "The Scale group: sixteen hoppers and rovers with wreckage. The status line shows the core's step time. Measured through the test queue, with nothing else running, this load takes nine point two milliseconds native and eight point nine in the browser; while recording, the page reads higher. That is over the old budget, so the line is restated with its cause. Self-collision on intact craft costs nothing measurable. One damaged part per craft still more than doubles the cost, and that check stays open."],
    ["farjitter", "A rover a thousand kilometres from the origin, drawn the old way, with thirty two bit positions measured from the world origin. It shakes by centimetres."],
    ["farfixed", "The same rover with the render origin, which follows the camera in steps of five hundred and twelve metres. What is drawn stays within a tenth of a millimetre of the core, at every distance tested."],
    ["guard", "A wing folding onto the fuselage, with self-collision on. The wrong-side guard keeps a node on the side of a surface it was last seen on. At the doubled-speed stand-in for thirty hertz, the deepest overlap is seven point seven centimetres, inside its bound of eight point four, and a unit test proves the guard pushes a node back. In every scene it stays dormant."],
    ["close", "Those are milestone nineteen's leftovers. The new Stability group has a short of its own."],
  ],
};
