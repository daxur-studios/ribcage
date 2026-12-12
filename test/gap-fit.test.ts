import assert from "node:assert/strict";
import test from "node:test";
import { openingUnder, largestOpening, PROBE_DIAMETER } from "../src/parts/gap.ts";
import { generatePart } from "../src/parts/contract.ts";
import { PART_EXAMPLES } from "../src/parts/part-examples.ts";
import { truss } from "../src/parts/truss.ts";
import type { Part } from "../src/parts/part.ts";

// ER 025, the fit cost: `fitSurfaceRadius` asks only "is the widest opening under the limit?",
// and `openingUnder` answers it with early exits. Same answer as the full measure, so every fitted
// radius (and every hash built on one) is unchanged.

const FIT_TARGET = 0.09;
const RADII = [0.005, 0.02, 0.05, 0.1, 0.2, 0.35, 0.6, 1, 1.8, 3];

const parts: [string, Part][] = [];
for (const type of ["tank", "pod", "engine", "leg", "truss", "wing"] as const) parts.push([type, generatePart(PART_EXAMPLES[type]).part]);
parts.push(["tall truss", truss({ section: "square", length: 60, width: 9, bays: 3, material: "steel", memberArea: 0.0014, nodeRadius: 0.15 })]);

for (const [name, part] of parts) {
  test(`${name}: openingUnder gives largestOpening's answer at every radius and limit`, () => {
    const keep = part.nodes.map((n) => n.radius);
    try {
      for (const r of RADII) {
        for (const n of part.nodes) if (n.surface) n.radius = r;
        for (const coarse of [true, false]) {
          const widest = largestOpening(part, coarse);
          for (const limit of [FIT_TARGET, PROBE_DIAMETER, widest, widest * 1.000001]) {
            assert.equal(openingUnder(part, coarse, limit), widest < limit, `r ${r}, coarse ${coarse}, limit ${limit}, widest ${widest}`);
          }
        }
      }
    } finally {
      for (const [i, n] of part.nodes.entries()) n.radius = keep[i]!;
    }
  });
}
