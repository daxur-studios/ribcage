/**
 * Plan 013, phase 13.5b: find parts left hanging on a strand.
 *
 * Beams carry only stretch, so a group of nodes joined to the rest through one node is a free ball
 * joint, and through two nodes a free hinge about the line between them: nothing in the structure
 * resists it turning, so nothing loads what is left enough to break it. This helper finds every such
 * group on the graph of beams that have not broken, with the riders of one rigid body counted as
 * joined to each other (through a hub that is never a cut). A group counts only when one of its cut
 * nodes touches a broken beam, so hinges the design had from the start are left out.
 */
import { BEAM_ALIVE, BEAM_BROKEN, type BeamView } from '../src/core.ts';

export interface Hang {
  /** The one or two nodes the group hangs on. */
  cut: number[];
  /** The hanging group's nodes (not counting the cut). */
  nodes: number[];
  mass: number;
  /** Largest strain, as a share of yield, on the unbroken beams from the cut into the group. */
  holdRatio: number;
  /** Broken beams touching the cut nodes. */
  brokenAtCut: number;
}

/**
 * Every group of at least `minNodes` nodes hanging on one or two nodes, smallest cut first, each
 * group once. `nodeBody[i]` is node `i`'s body (`NO_BODY` or past the body count for none).
 */
export function findHangs(n: number, beams: BeamView, nodeBody: ArrayLike<number>, mass: ArrayLike<number>, minNodes = 3): Hang[] {
  const beamCount = beams.flags.length;
  const live = (b: number) => (beams.flags[b]! & BEAM_ALIVE) !== 0 && (beams.flags[b]! & BEAM_BROKEN) === 0;
  // Graph: nodes 0..n-1, then one hub per body that has riders.
  const hubOf = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const b = nodeBody[i];
    if (b !== undefined && b < 0xffffffff && !hubOf.has(b)) hubOf.set(b, n + hubOf.size);
  }
  const V = n + hubOf.size;
  const adj: number[][] = Array.from({ length: V }, () => []);
  const brokenAt = new Uint32Array(n);
  for (let b = 0; b < beamCount; b++) {
    const a = beams.ends[2 * b]!;
    const c = beams.ends[2 * b + 1]!;
    if (a >= n || c >= n) continue;
    if ((beams.flags[b]! & BEAM_ALIVE) === 0) continue;
    if (!live(b)) {
      brokenAt[a]!++;
      brokenAt[c]!++;
      continue;
    }
    adj[a]!.push(c);
    adj[c]!.push(a);
  }
  for (let i = 0; i < n; i++) {
    const h = hubOf.get(nodeBody[i]!);
    if (h !== undefined) {
      adj[i]!.push(h);
      adj[h]!.push(i);
    }
  }

  /** Components of the graph without `removed`. */
  const sides = (removed: Set<number>): number[][] => {
    const seen = new Uint8Array(V);
    const out: number[][] = [];
    for (let s = 0; s < V; s++) {
      if (seen[s] || removed.has(s)) continue;
      const comp: number[] = [];
      const stack = [s];
      seen[s] = 1;
      while (stack.length > 0) {
        const a = stack.pop()!;
        comp.push(a);
        for (const b of adj[a]!) {
          if (!seen[b] && !removed.has(b)) {
            seen[b] = 1;
            stack.push(b);
          }
        }
      }
      out.push(comp);
    }
    return out;
  };

  /** Articulation points among real nodes of the graph without `removed` (iterative Tarjan). */
  const articulation = (removed: number): number[] => {
    const disc = new Int32Array(V).fill(-1);
    const low = new Int32Array(V);
    const parent = new Int32Array(V).fill(-1);
    const childCount = new Int32Array(V);
    const isCut = new Uint8Array(V);
    let time = 0;
    for (let root = 0; root < V; root++) {
      if (root === removed || disc[root] !== -1) continue;
      const stack: [number, number][] = [[root, 0]];
      disc[root] = low[root] = time++;
      while (stack.length > 0) {
        const top = stack[stack.length - 1]!;
        const [a, k] = top;
        if (k < adj[a]!.length) {
          top[1]++;
          const b = adj[a]![k]!;
          if (b === removed) continue;
          if (disc[b] === -1) {
            parent[b] = a;
            childCount[a]!++;
            disc[b] = low[b] = time++;
            stack.push([b, 0]);
          } else if (b !== parent[a]) low[a] = Math.min(low[a]!, disc[b]!);
        } else {
          stack.pop();
          const p = parent[a]!;
          if (p >= 0) {
            low[p] = Math.min(low[p]!, low[a]!);
            if (parent[p] !== -1 && low[a]! >= disc[p]!) isCut[p] = 1;
          }
        }
      }
      if (childCount[root]! > 1) isCut[root] = 1;
    }
    const out: number[] = [];
    for (let i = 0; i < n; i++) if (isCut[i]) out.push(i);
    return out;
  };

  const cuts: number[][] = articulation(-1).map((v) => [v]);
  const singles = new Set(cuts.map((c) => c[0]!));
  for (let v = 0; v < n; v++) {
    if (singles.has(v) || adj[v]!.length === 0) continue;
    for (const w of articulation(v)) if (w > v && !singles.has(w)) cuts.push([v, w]);
  }

  const found = new Map<string, Hang>();
  for (const cut of cuts) {
    if (!cut.some((c) => brokenAt[c]! > 0)) continue;
    const removed = new Set(cut);
    // Only the components that touched the cut: the rest of the world (other craft, loose pieces) is not split by it.
    const near = sides(removed).filter((comp) => comp.some((a) => adj[a]!.some((b) => removed.has(b))));
    if (near.length < 2) continue;
    const size = (comp: number[]) => comp.filter((a) => a < n).length;
    near.sort((x, y) => size(y) - size(x));
    for (const comp of near.slice(1)) {
      const nodes = comp.filter((a) => a < n).sort((x, y) => x - y);
      if (nodes.length < minNodes) continue;
      const key = nodes.join(',');
      if (found.has(key)) continue;
      const inside = new Set(nodes);
      let hold = 0;
      for (let b = 0; b < beamCount; b++) {
        if (!live(b)) continue;
        const a = beams.ends[2 * b]!;
        const c = beams.ends[2 * b + 1]!;
        if ((removed.has(a) && inside.has(c)) || (removed.has(c) && inside.has(a))) hold = Math.max(hold, Math.abs(beams.ratio[b]!));
      }
      let m = 0;
      for (const i of nodes) m += mass[i]!;
      found.set(key, { cut, nodes, mass: m, holdRatio: hold, brokenAtCut: cut.reduce((s, c) => s + brokenAt[c]!, 0) });
    }
  }
  return [...found.values()];
}
