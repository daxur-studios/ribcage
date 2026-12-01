/**
 * Purpose: measure a run of the catch tower scene (plan 014, phase 14.8): yields, breaks, the first
 * member to yield and where, the largest member strain per part, the booster's rest and the
 * tower's drift.
 * Value: the headless test, the test-matrix script and the explainer read one set of numbers.
 */

import { catchScene, type CatchScene } from './catch-scenes.ts';
import { runScene } from './collision-scenes.ts';
import { Core, EVENT_BREAK, EVENT_JOINT_BROKEN, EVENT_YIELD } from './core.ts';

export type Part = 'tower' | 'armL' | 'armR' | 'booster' | 'rammer';

export interface Measure {
  yields: number;
  breaks: number;
  /** Yield and break events per part. */
  by: Record<Part, { yields: number; breaks: number }>;
  jointBroken: number;
  /** The first member to yield or break: step, beam, the part it belongs to, and the core's strain. */
  first: { step: number; beam: number; part: Part; kind: 'yield' | 'break'; strain: number } | null;
  /** The largest member strain (|length change| / rest length) per part, over the run. */
  maxStrain: Record<Part, number>;
  /** Booster nodes' mean height at the end (m) and its largest node move over the last second (m). */
  boosterY: number;
  boosterSpeed: number;
  boosterWidth: number;
  boosterHeight: number;
  /** Largest tower node move (m), excluding the pinned base, and the base's move. */
  towerDrift: number;
  baseDrift: number;
  angles: number[];
  /** Tower head (nodes above 30 m at set-up): mean x and mean y change from the set-up to the end (m); a fall shows as a large drop. */
  headShift: number;
  headDrop: number;
  /** Rammer runs only: the step it first lost 10% of its top speed, its top and its 0.5 s later speed toward -x (m/s), and its extent along x, y, z at the end (m). */
  ram: { impactStep: number; speedBefore: number; speedAfter: number; lengthZ: number; lengthY: number; lengthX: number } | null;
  contactStep: number;
  hash: bigint;
  ms: number;
}

/** The part a node of the scene belongs to (tower nodes, then the left arm, the right arm, the booster). */
export function partOf(cs: CatchScene, node: number): Part {
  const tower = cs.scene.spans[0]!;
  const rammer = cs.scene.spans.find((x) => x.name === 'rammer');
  if (rammer && node >= rammer.node0) return 'rammer';
  const b = cs.scene.spans.find((x) => x.name === 'booster');
  if (b && node >= b.node0) return 'booster';
  const local = node - tower.node0;
  for (const id of ['armL', 'armR'] as const) {
    const e = cs.tower.tree.find((t) => t.id === id)!;
    if (e.nodeOf.includes(local)) return id;
  }
  return 'tower';
}

export function measureCatch(core: Core, cs: CatchScene): Measure {
  const steps = cs.scene.steps;
  const tower = cs.scene.spans[0]!;
  const booster = cs.scene.spans.find((x) => x.name === 'booster') ?? { node0: 0, nodes: 0 };
  const rammer = cs.scene.spans.find((x) => x.name === 'rammer');
  const head: number[] = [];
  const vx: number[] = [];
  let prevX = 0;
  const ends = cs.scene.ends;
  const part = new Map<number, Part>();
  const partOfNode = (n: number): Part => {
    let p = part.get(n);
    if (p === undefined) part.set(n, (p = partOf(cs, n)));
    return p;
  };
  const m: Measure = {
    yields: 0, breaks: 0, by: { tower: { yields: 0, breaks: 0 }, armL: { yields: 0, breaks: 0 }, armR: { yields: 0, breaks: 0 }, booster: { yields: 0, breaks: 0 }, rammer: { yields: 0, breaks: 0 } }, jointBroken: 0, first: null,
    maxStrain: { tower: 0, armL: 0, armR: 0, booster: 0, rammer: 0 },
    boosterY: 0, boosterSpeed: 0, boosterWidth: 0, boosterHeight: 0, towerDrift: 0, baseDrift: 0, angles: [], headShift: 0, headDrop: 0, ram: null, contactStep: -1, hash: 0n, ms: 0,
  };
  let start: Float64Array | undefined;
  let rest: Float64Array | undefined;
  let before: Float64Array | undefined;
  const beams = ends.length / 2;
  const r = runScene(core, cs.scene, (w, step) => {
    const p = w.positions();
    if (start === undefined) {
      start = Float64Array.from(p);
      rest = new Float64Array(beams);
      for (let b = 0; b < beams; b++) rest[b] = Math.hypot(p[3 * ends[2 * b]!]! - p[3 * ends[2 * b + 1]!]!, p[3 * ends[2 * b]! + 1]! - p[3 * ends[2 * b + 1]! + 1]!, p[3 * ends[2 * b]! + 2]! - p[3 * ends[2 * b + 1]! + 2]!);
    }
    for (const e of w.events()) {
      if (e.kind === EVENT_JOINT_BROKEN) m.jointBroken++;
      if (e.kind !== EVENT_YIELD && e.kind !== EVENT_BREAK) continue;
      const pt = partOfNode(ends[2 * e.index]!);
      if (e.kind === EVENT_YIELD) { m.yields++; m.by[pt].yields++; }
      else { m.breaks++; m.by[pt].breaks++; }
      m.first ??= { step, beam: e.index, part: partOfNode(ends[2 * e.index]!), kind: e.kind === EVENT_YIELD ? 'yield' : 'break', strain: e.value };
    }
    if (step % 5 === 0 || step === steps - 1) {
      for (let b = 0; b < beams; b++) {
        const a = ends[2 * b]!;
        const c = ends[2 * b + 1]!;
        if (rest![b]! < 1e-6) continue;
        const l = Math.hypot(p[3 * a]! - p[3 * c]!, p[3 * a + 1]! - p[3 * c + 1]!, p[3 * a + 2]! - p[3 * c + 2]!);
        const k = partOfNode(a);
        // A broken beam may fly apart; strain counts only up to the core's break strain.
        const strain = Math.abs(l - rest![b]!) / rest![b]!;
        if (strain <= 0.1) m.maxStrain[k] = Math.max(m.maxStrain[k], strain);
      }
    }
    if (start !== undefined && step === 0) for (let i = 0; i < tower.nodes; i++) if (start[3 * (tower.node0 + i) + 1]! > 30 && partOfNode(tower.node0 + i) === 'tower') head.push(tower.node0 + i);
    if (rammer) {
      let sx = 0;
      for (let i = 0; i < rammer.nodes; i++) sx += p[3 * (rammer.node0 + i)]!;
      sx /= rammer.nodes;
      vx.push(step === 0 ? 0 : (sx - prevX) * 60);
      prevX = sx;
    }
    for (let i = 0; i < tower.nodes; i++) {
      const n = tower.node0 + i;
      const d = Math.hypot(p[3 * n]! - start[3 * n]!, p[3 * n + 1]! - start[3 * n + 1]!, p[3 * n + 2]! - start[3 * n + 2]!);
      if (cs.base.includes(n)) m.baseDrift = Math.max(m.baseDrift, d);
      else if (partOfNode(n) === 'tower') m.towerDrift = Math.max(m.towerDrift, d);
    }
    if (step === steps - 61) before = Float64Array.from(p);
    if (step === steps - 1) {
      if (head.length > 0) {
        for (const n of head) {
          m.headShift += (p[3 * n]! - start[3 * n]!) / head.length;
          m.headDrop += (start[3 * n + 1]! - p[3 * n + 1]!) / head.length;
        }
      }
      if (rammer) {
        const fastest = Math.min(...vx);
        const speed = -fastest;
        const top = vx.indexOf(fastest);
        let peak = -1;
        for (let k = top; k < vx.length; k++) if (vx[k]! > 0.9 * fastest) { peak = k; break; }
        const ext = (d: number): number => {
          let lo = Infinity;
          let hi = -Infinity;
          for (let i = 0; i < rammer.nodes; i++) {
            const v = p[3 * (rammer.node0 + i) + d]!;
            lo = Math.min(lo, v);
            hi = Math.max(hi, v);
          }
          return hi - lo;
        };
        m.ram = { impactStep: peak, speedBefore: speed, speedAfter: peak < 0 ? speed : -vx[Math.min(vx.length - 1, peak + 30)]!, lengthX: ext(0), lengthY: ext(1), lengthZ: ext(2) };
      }
      let sum = 0;
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i < booster.nodes; i++) {
        const n = booster.node0 + i;
        sum += p[3 * n + 1]!;
        xs.push(p[3 * n]!);
        ys.push(p[3 * n + 1]!);
        if (before) m.boosterSpeed = Math.max(m.boosterSpeed, Math.hypot(p[3 * n]! - before[3 * n]!, p[3 * n + 1]! - before[3 * n + 1]!, p[3 * n + 2]! - before[3 * n + 2]!));
      }
      m.boosterY = booster.nodes > 0 ? sum / booster.nodes : 0;
      if (booster.nodes > 0) {
        m.boosterWidth = Math.max(...xs) - Math.min(...xs);
        m.boosterHeight = Math.max(...ys) - Math.min(...ys);
      }
      m.angles = Array.from(w.joints().angle).slice(0, 2);
    }
  });
  m.contactStep = r.metrics.contactStep;
  m.hash = r.metrics.hash;
  m.ms = r.metrics.ms;
  return m;
}

export { catchScene };
