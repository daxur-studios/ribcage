// Purpose: plan 018. The words of each Parts page video, one line per segment; the recipes hold the same segment order.
export const SHORTS = {
  contract: [
    ['intro', 'The Parts page. Every part generator now returns its contract beside the part it builds: its parameters with units and limits, its datums, its mass and centre of mass, and what it touches the world with.'],
    ['engine', 'An engine. The blue ring at the top is where it welds to the tank above. The red line is its thrust, eighty kilonewtons along the axis. The white dot is the centre of mass, and the sheet on the right lists every number.'],
    ['tank', 'A tank. Two weld rings, top and bottom, and an orange mount patch on every wall bay, where legs and fins attach. Each patch normal points outward, away from the centre of mass.'],
    ['wing', 'A wing. Its root rib is a ring datum, and two patches carry the mount. Taper, thickness, sweep, dihedral and incidence each have stated limits.'],
    ['gear', 'Landing gear. A strut has two green axles, the hinge and the shock. The carriage adds a hub axle for each wheel.'],
    ['wheel', 'A wheel. The hub axle, and a yellow wheel datum that carries the rolling radius.'],
    ['close', 'Eighteen generators, eighteen contracts, each read by its own unit test, which also pins the compiled bytes. The generators did not change, so every recorded hash is unchanged.'],
  ],
  custom: [
    ['fin', 'A custom part. This grid fin was drawn in a CAD program and saved as data: twenty eight points, a hundred and four aluminium members, one orange mount patch the size of a landing leg mount, and a drag station for its lattice. It goes through the same compiler and the same budget as a generated part.'],
    ['refused', 'Three broken copies of the fin. A member that names a point the file does not have. One point at five hundred kilograms, over the mass ratio budget. And a skin panel across a whole grid cell, which leaves a gap wider than the probe. Each is refused at load, with the part and the reason.'],
    ['flight', 'And it flies. The hopper with four fins welded to the top of its tank. Three seconds of full thrust, up past thirty five metres, over the top, and nothing yields. Every beam you see is live in the solver.'],
    ['close', 'The craft file is now version four. Older files keep their own version and their bytes, and every recorded hash is unchanged.'],
  ],
  consumer: [
    ['matching', 'The recipe a consuming game runs. The converter writes the CAD sheet from the contract alone: every parameter with its unit, and every datum in millimetres with Z up. The CAD program exports its datums back, and the check compares them one by one. This tank export matches: every datum is green.'],
    ['mismatched', 'Now a mismatched export of the same tank. The bottom ring is three millimetres low, one side face is turned two degrees, one face is missing and a stray one was added. The check names all four, with how far off each is, not just the first.'],
    ['leg', 'A landing leg. Its mount face is turned two degrees, against a tolerance of a tenth of a degree, and the export has a datum the part does not. Both are named.'],
    ['custom', 'The custom grid fin goes through the same check. Its matching export conforms, mass and centre of mass included, so a part given as data is held to the same contract as a generated one.'],
    ['close', 'The consumer notes give the contract, this recipe, the checklist for adding a part family on each side, and the aero maths the core uses, not a model to copy.'],
  ],
};
