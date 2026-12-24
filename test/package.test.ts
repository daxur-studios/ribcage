/**
 * Plan 012, phase 12.1: the installable package works from a tarball. The test packs the built
 * `pkg/`, installs the tarball into a scratch folder with no link back to this repo, replays the
 * plane circuit through the installed entry to the recorded hash (5999 steps, 0x1470922cd8285d73),
 * runs a game-events scene through the entry alone with the event kinds pinned (plan 024, 24.5),
 * runs the planetary storm example and type-checks the consumer samples against
 * the shipped declarations. It needs `pnpm build:package`
 * to have run (the `test` script does that), and skips with a message when `pkg/` is absent.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Checkpoints } from "./progress.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

test("the packed tarball installs elsewhere and replays the circuit to the recorded hash", { skip: !existsSync(join(root, "pkg", "index.js")) && "run `pnpm build:package` first" }, () => {
  const scratch = mkdtempSync(join(tmpdir(), "ribcage-pack-"));
  const progress = new Checkpoints(5, "package");
  try {
    const packed = execFileSync(npm, ["pack", "--silent", "--pack-destination", scratch], { cwd: root, encoding: "utf8", shell: process.platform === "win32" }).trim().split(/\r?\n/).pop()!;
    const app = join(scratch, "app");
    mkdirSync(app);
    const page = readFileSync(join(root, "docs", "research", "consumer-api.md"), "utf8").replace(/\r\n/g, "\n");
    const storm = /## Planetary storms\n[\s\S]*?```ts\n([\s\S]*?)```/.exec(page);
    assert.ok(storm, "the planetary storms section has a ts sample");
    writeFileSync(join(app, "storm-sample.ts"), storm[1]!);
    writeFileSync(join(app, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
    execFileSync(npm, ["install", "--silent", "--no-audit", "--no-fund", join(scratch, packed)], { cwd: app, stdio: "inherit", shell: process.platform === "win32" });
    progress.next("installed");

    mkdirSync(join(app, "data"));
    for (const f of ["plane.craft.json", "plane-circuit.rcrd"]) writeFileSync(join(app, "data", f), readFileSync(join(root, "test", "fixtures", f)));
    writeFileSync(join(app, "run.mjs"), `
import { readFileSync } from "node:fs";
import { CommandBatch, Core, World, decodeRecording, replayRecording, loadCraft } from "@daxur-studios/ribcage";
const wasm = new URL(import.meta.resolve("@daxur-studios/ribcage/beam_core.wasm"));
const core = await Core.load(new Uint8Array(readFileSync(wasm)));
const { weather } = await import("./storm-sample.ts");
const planet = new World(core);
const setup = new CommandBatch();
setup.setPlanet({ centre: [0, 0, 0], radius: 70000000, g0: 25 });
setup.addNode(0, 70000100, 0, 0, 0);
if (planet.apply(setup).rejected) throw Error("planet setup");
const climate = weather(planet);
const frame = climate.advance();
const site = [0, 70000100, 0];
const sample = frame.sample(site);
const flow = planet.windAt(...site);
if (frame.eyes[0].z !== 1 || flow[1] !== 42 || !flow.every((v, i) => v === sample.wind[i]))
  throw Error("storm frame disagrees with physics");
planet.free();
const deck = new World(core);
const cmd = new CommandBatch();
cmd.addNode(0, 1, 0, 1, 0.1);
if (deck.apply(cmd).rejected) throw Error("deck setup");
deck.stepInFrame({ pivot: [0, 25, 0], residual: [0, 0, 0], omega: [-1, 0, 0], alpha: [0, 0, 0] });
if (!(deck.positions()[1] < 0.997)) throw Error("missing deck acceleration");
const saved = deck.saveInFrame();
const hash = deck.stateHash;
deck.step();
deck.loadInFrame(saved);
if (deck.stateHash !== hash || deck.saveInFrame().field?.[6] !== -1) throw Error("deck restore");
deck.free();
loadCraft(readFileSync("data/plane.craft.json", "utf8"));
const rec = decodeRecording(new Uint8Array(readFileSync("data/plane-circuit.rcrd")));
const r = replayRecording(() => new World(core), rec);
console.log(JSON.stringify({ ok: r.ok, steps: r.steps, hash: r.hash.toString(16) }));
`);
    const out = JSON.parse(execFileSync(process.execPath, ["run.mjs"], { cwd: app, encoding: "utf8" }));
    assert.deepEqual(out, { ok: true, steps: 5999, hash: "1470922cd8285d73" });
    progress.next("moving deck and circuit replay");

    // Game events through the entry alone (plan 024, 24.5): a node dropped on the ground gives
    // impacts, a beam pulled past its strain breaks, and the kind numbers and
    // names are the ones the version rule freezes.
    writeFileSync(join(app, "events.mjs"), `
import { readFileSync } from "node:fs";
import { Core, World, CommandBatch, EventStream, ANY_EVENT, EVENT_NAMES, EVENT_IMPACT, EVENT_BREAK, IMPACT_GROUND,
  EVENT_YIELD, EVENT_FREEZE, EVENT_WAKE, EVENT_SLEEP, EVENT_SPLIT, EVENT_VESSEL_SEGMENT, EVENT_COMPARTMENT_BREACHED,
  EVENT_CONTACT_BEGAN, EVENT_JOINT_BROKEN, EVENT_PARK, EVENT_UNPARK, EVENT_SPLASH, EVENT_CONTACT_ENDED } from "@daxur-studios/ribcage";
const core = await Core.load(new Uint8Array(readFileSync(new URL(import.meta.resolve("@daxur-studios/ribcage/beam_core.wasm")))));
const world = new World(core);
const b = new CommandBatch();
b.setTerrain(2, 2, -100, -100, 200, 0.5);
b.addNode(5, 3, 0, 2, 0.1);
b.addNode(0, 1.5, 0, 0.5, 0.1);
b.addNode(0.3, 2.5, 0, 0.5, 0.1);
b.addBeam(1, 2, { rest: Math.hypot(0.3, 1), compliance: 1e-6, damping: 0.5, yieldStrain: 0.001, breakStrain: 0.01 });
if (world.apply(b).rejected !== 0) throw new Error("rejected");
const events = EventStream.of(world);
const seen = {};
let ground = 0;
events.on(ANY_EVENT, (e) => { seen[EVENT_NAMES[e.kind]] = (seen[EVENT_NAMES[e.kind]] ?? 0) + 1; });
events.on(EVENT_IMPACT, (e) => { if (e.vesselB === IMPACT_GROUND) ground++; }, { minSize: 0.1 });
for (let s = 0; s < 180; s++) { world.step(); events.pull(); }
const kinds = [EVENT_YIELD, EVENT_BREAK, EVENT_FREEZE, EVENT_WAKE, EVENT_SLEEP, EVENT_SPLIT, EVENT_VESSEL_SEGMENT,
  EVENT_COMPARTMENT_BREACHED, EVENT_CONTACT_BEGAN, EVENT_JOINT_BROKEN, EVENT_PARK, EVENT_UNPARK, EVENT_IMPACT, EVENT_SPLASH, EVENT_CONTACT_ENDED];
console.log(JSON.stringify({ kinds, names: kinds.map((k) => EVENT_NAMES[k]), impact: (seen.impact ?? 0) > 0, ground: ground > 0,
  break: (seen.break ?? 0) > 0, total: events.total > 0 }));
world.free();
`);
    const ev = JSON.parse(execFileSync(process.execPath, ["events.mjs"], { cwd: app, encoding: "utf8" }));
    assert.deepEqual(ev, {
      kinds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
      names: ["yield", "break", "freeze", "wake", "sleep", "split", "vessel-segment", "compartment-breached", "contact-began", "joint-broken", "park", "unpark", "impact", "splash", "contact-ended"],
      impact: true, ground: true, break: true, total: true,
    });

    progress.next("events");
    // The worker files and wasm resolve as package subpaths, so a host can copy them out.
    for (const sub of ["@daxur-studios/ribcage/sim-worker.js", "@daxur-studios/ribcage/pool-worker.js", "@daxur-studios/ribcage/beam_core.wasm"]) {
      execFileSync(process.execPath, ["--input-type=module", "-e", `import.meta.resolve(${JSON.stringify(sub)})`], { cwd: app });
    }

    progress.next("worker and WASM paths");
    // The shipped declarations type-check for a consumer, with no allowImportingTsExtensions.
    writeFileSync(join(app, "use.ts"), `import { CommandBatch, Core, GAME_FAST_LOOSE, World, wing, loadCraft, SimClient, EventStream, EVENT_IMPACT, type Craft, type GameEvent, type EventFilter, type SleepMode } from "@daxur-studios/ribcage";\nexport const keep = [CommandBatch, Core, GAME_FAST_LOOSE, World, wing, loadCraft, SimClient] as const;\nexport type C = Craft;\nexport type M = SleepMode;\nexport function fast(b: CommandBatch): number { return b.setFastGameMode(); }\nexport function listen(s: EventStream, f: EventFilter): () => void { return s.on(EVENT_IMPACT, (e: GameEvent) => void e.size, f); }\n`);
    // The consumer page's surface-loads sample (plan 030, 30.4) type-checks against the same declarations.
    const frame = /## Moving frames\n[\s\S]*?```ts\n([\s\S]*?)```/.exec(page);
    assert.ok(frame, "the moving-frame section has a ts sample");
    writeFileSync(join(app, "frame-sample.ts"), frame[1]!);
    const section = page.slice(page.indexOf("\n## Surface loads and erosion\n"), page.indexOf("\n## Versions and the ABI\n"));
    const sample = /```ts\n([\s\S]*?)```/.exec(section);
    assert.ok(sample, "the surface-loads section has a ts sample");
    writeFileSync(join(app, "surface-sample.ts"), sample[1]!);
    execFileSync(process.execPath, [join(root, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "--strict", "--module", "nodenext", "--moduleResolution", "nodenext", "--target", "es2022", "--skipLibCheck", "false", "use.ts", "storm-sample.ts", "surface-sample.ts", "frame-sample.ts"], { cwd: app, stdio: "inherit" });
    // The erosion presets and their writer are runtime exports of the entry, not only types.
    const presets = execFileSync(process.execPath, ["--input-type=module", "-e", `import { EROSION_PRESETS, setErosionRow, CommandBatch } from "@daxur-studios/ribcage"; const b = new CommandBatch(); console.log(JSON.stringify([Object.keys(EROSION_PRESETS).length, setErosionRow(b, 1, EROSION_PRESETS.regolith)]));`], { cwd: app, encoding: "utf8" });
    assert.deepEqual(JSON.parse(presets), [7, 0]);
    progress.next("consumer samples and presets");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
