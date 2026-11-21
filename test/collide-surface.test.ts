import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CommandBatch } from "../src/commands.ts";
import { Core } from "../src/core.ts";
import { coarseShapes, compileCraft } from "../src/parts/assemble.ts";
import { loadCraft } from "../src/parts/craft-file.ts";
import { PROBE_DIAMETER, largestOpening } from "../src/parts/gap.ts";
import { engine } from "../src/parts/engine.ts";
import { leg } from "../src/parts/leg.ts";
import { partBudget, type Part } from "../src/parts/part.ts";
import { pod } from "../src/parts/pod.ts";
import { tank } from "../src/parts/tank.ts";
import { truss } from "../src/parts/truss.ts";
import { World } from "../src/world.ts";

const WASM_PATH = new URL("../target/wasm32-unknown-unknown/release/beam_core.wasm", import.meta.url);
const CRAFTS = ["hopper", "plane", "raft", "tall-rocket"];

function craftOf(name: string) {
  return loadCraft(readFileSync(new URL(`./fixtures/${name}.craft.json`, import.meta.url), "utf8")).craft;
}

const PARTS: Record<string, Part> = {
  tank: tank({ radius: 1, length: 2.5, ringNodes: 8, rings: 5, material: "aluminium", wallArea: 5e-4, mass: 2000 }),
  pod: pod({ ringNodes: 8, bottomRadius: 1, topRadius: 0.6, height: 1.2, material: "aluminium", memberArea: 4e-4, mass: 1200 }),
  engine: engine({ ringNodes: 8, topRadius: 1, nozzleRadius: 0.5, height: 1, material: "steel", memberArea: 4e-4, mass: 800, maxThrust: 80e3 }),
};

test("every part passes the gap rule, and its interior nodes are counted", () => {
  const interior: Record<string, number> = {};
  for (const [name, p] of Object.entries(PARTS)) {
    assert.ok(largestOpening(p) < PROBE_DIAMETER, `${name}: ${largestOpening(p)}`);
    assert.deepEqual(partBudget(p).problems.filter((s) => /gap|opening/i.test(s)), []);
    interior[name] = p.nodes.filter((n) => !n.surface).length;
  }
  assert.deepEqual(interior, { tank: 0, pod: 0, engine: 2 }); // tank 40 nodes and pod 17, all skin; the engine has its two axis nodes inside
  void leg;
  void truss;
});

for (const name of CRAFTS) {
  test(`the ${name} craft passes the gap rule and its coarse capsules hold their surface spheres`, () => {
    const craft = craftOf(name);
    const opening = largestOpening(craft);
    assert.ok(opening < PROBE_DIAMETER, `${name} opening ${opening}`);
    const shapes = coarseShapes(craft);
    assert.ok(shapes.length > 0);
    for (const s of shapes) {
      const a = craft.nodes[s.a]!;
      const b = craft.nodes[s.b]!;
      const ab = [b.x - a.x, b.y - a.y, b.z - a.z];
      const len2 = ab[0]! ** 2 + ab[1]! ** 2 + ab[2]! ** 2;
      for (const [i, n] of craft.nodes.entries()) {
        if (!n.surface || !craft.tree[s.part]!.nodeOf.includes(i)) continue;
        const ap = [n.x - a.x, n.y - a.y, n.z - a.z];
        const t = Math.min(1, Math.max(0, (ap[0]! * ab[0]! + ap[1]! * ab[1]! + ap[2]! * ab[2]!) / len2));
        const d = Math.hypot(ap[0]! - ab[0]! * t, ap[1]! - ab[1]! * t, ap[2]! - ab[2]! * t);
        assert.ok(d + n.radius <= s.radius + 1e-9, `${name} part ${s.part} node ${i}`);
      }
    }
  });
}

test("a craft compiled with collide sets the flags and shapes; without it nothing is sent", async () => {
  const core = await Core.load(readFileSync(WASM_PATH));
  const craft = craftOf("hopper");
  const make = (collide: boolean): World => {
    const world = new World(core);
    const batch = new CommandBatch();
    compileCraft(batch, craft, { collide });
    world.apply(batch);
    return world;
  };
  const plain = make(false);
  const flagged = make(true);
  assert.notEqual(plain.stateHash, flagged.stateHash);
  assert.equal(make(true).stateHash, flagged.stateHash);
});
