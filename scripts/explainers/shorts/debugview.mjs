export default {
  audio: "debug-view",
  page: "debug.html",
  out: ["artifacts","videos","debug-view"],
  segments: [
    ["intro", "The Debug page. Pick a scene, then switch on what you want drawn over it. Everything here is read from the core, and drawing it never changes the simulation. A hopper is landing, with nothing drawn yet."],
    ["hopper", "Colliders first: the green shapes the core collides with. Then contacts in red, where the legs meet the ground as they take the landing."],
    ["headon", "Two craft meet head on. Contacts show craft against craft, and joints show the hinges and arms that hold each one together as they crush."],
    ["rover", "A rover on soft sand. The ground patch shows the part of the ground the core is using. Contacts show the wheels, and forces show what pushes on each node."],
    ["raft", "A raft on a wavy sea. Forces show the water pushing up on the hull, and gravity shows which way is down."],
    ["planet", "Six craft on a tiny planet. Sleep shows which nodes are parked and which are awake, gravity points to the centre, and islands group the nodes that move together."],
    ["close", "All is one click, none is another. The hash on the page matches Node for the same scene with every category on, so the drawing is only a view."],
  ],
};
