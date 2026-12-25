/**
 * Purpose: split-screen visual demo of a live AI agent iterating on the RibCage Lander Drop
 * benchmark. Left side runs real deterministic RibCage WASM physics on the landing field;
 * right side displays the agent's reasoning and the exact compact Markdown telemetry returned.
 */

import { BEAM_BROKEN, Core } from '../src/core.ts';
import { STEP_SECONDS } from '../src/design.ts';
import { PAD, prepareDrop, ROUGH_SPOTS, type Spot } from '../src/landing.ts';
import type { Craft } from '../src/parts/assemble.ts';
import { craftPanels } from '../src/craft-panels.ts';
import { heightAt, landingField } from '../src/terrain.ts';
import { World } from '../src/world.ts';
import { Stage } from './stage3d.ts';

interface PreflightErr {
  id: string;
  type: string;
  message?: string;
  error?: string;
}

interface DemoAttempt {
  attempt: number;
  label: string;
  thought: string;
  passed: boolean;
  preflightOk: boolean;
  massKg: number | null;
  substeps: number | null;
  substepBudget: number;
  maxTiltDeg: number;
  brokenTotal: number;
  showcaseSpot: string;
  showcaseSpotBroken: number;
  showcaseSpotTilt: number;
  showcaseSpotHash: string | null;
  preflightErrors: PreflightErr[];
  markdown: string;
  craftJson: Record<string, unknown> | null;
}

interface DemoBundle {
  speed: number;
  minPodMassKg: number;
  maxMassKg: number;
  attempts: DemoAttempt[];
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const ALL_SPOTS: readonly Spot[] = [PAD, ...ROUGH_SPOTS];

function findSpot(name: string): Spot {
  return ALL_SPOTS.find((s) => s.name === name) ?? ROUGH_SPOTS[1]!;
}

function escapeHtml(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatMarkdownHtml(md: string): string {
  // Trim very long digests gently so the key verdict, spots, and top failure parts stay visible without scrollbars.
  const lines = md.split('\n').slice(0, 26);
  return lines
    .map((line) => {
      const esc = escapeHtml(line);
      if (line.includes('VERDICT: PASS')) return `<span class="md-pass">${esc}</span>`;
      if (line.includes('VERDICT: FAIL')) return `<span class="md-fail">${esc}</span>`;
      if (line.startsWith('#')) return `<span class="md-head">${esc}</span>`;
      if (line.includes('FAIL') || line.includes('broken') || line.includes('error') || line.includes('bad-')) {
        return `<span class="md-warn">${esc}</span>`;
      }
      return esc;
    })
    .join('\n');
}

function rootAxisNodes(craft: Craft): [number, number] {
  const root = craft.tree[0];
  const indices = root ? [...new Set(root.nodeOf)] : craft.nodes.map((_, i) => i);
  let low = indices[0] ?? 0;
  let high = indices[0] ?? 0;
  for (const idx of indices) {
    if (craft.nodes[idx]!.y < craft.nodes[low]!.y) low = idx;
    if (craft.nodes[idx]!.y > craft.nodes[high]!.y) high = idx;
  }
  return [low, high];
}

function tiltDeg(positions: Float64Array, low: number, high: number): number {
  const dx = positions[high * 3]! - positions[low * 3]!;
  const dy = positions[high * 3 + 1]! - positions[low * 3 + 1]!;
  const dz = positions[high * 3 + 2]! - positions[low * 3 + 2]!;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return 0;
  const cos = Math.max(-1, Math.min(1, dy / len));
  return (Math.acos(cos) * 180) / Math.PI;
}

async function start(): Promise<void> {
  const canvas = $<HTMLCanvasElement>('view');
  const stage = new Stage(canvas, true);
  await stage.init();
  stage.resize();
  window.addEventListener('resize', () => stage.resize());

  const [wasmRes, dataRes] = await Promise.all([
    fetch('./beam_core.wasm'),
    fetch('./agent-bench-data.json'),
  ]);
  if (!wasmRes.ok) throw new Error('beam_core.wasm missing');
  if (!dataRes.ok) throw new Error('agent-bench-data.json missing');

  const core = await Core.load(new Uint8Array(await wasmRes.arrayBuffer()));
  const bundle = (await dataRes.json()) as DemoBundle;
  const field = landingField();
  stage.showTerrain(field);
  stage.showBeams = true;
  stage.showPanels = true;
  stage.showNodes = false;
  stage.stressColours = true;

  let activeIdx = 0;
  let world: World | null = null;
  let axis: [number, number] = [0, 0];
  let simTime = 0;
  let brokenCount = 0;
  let currentTilt = 0;
  let spotOrigin: [number, number, number] = [0, 0, 0];
  let carry = 0;
  let lastNow = 0;
  const maxSimSeconds = 4.5;

  const stepsEl = $('steps');
  const stepButtons: HTMLButtonElement[] = [];

  for (let i = 0; i < bundle.attempts.length; i++) {
    const a = bundle.attempts[i]!;
    const cls = !a.preflightOk ? 'pre' : a.passed ? 'pass' : 'fail';
    const tag = !a.preflightOk ? 'PREFLIGHT' : a.passed ? 'PASS' : 'FAIL';
    const btn = document.createElement('button');
    btn.className = `step-btn ${cls}`;
    btn.innerHTML = `#${a.attempt}<span class="st-badge">${tag}</span>`;
    btn.onclick = () => selectAttempt(i);
    stepsEl.appendChild(btn);
    stepButtons.push(btn);
  }

  function updateHud(): void {
    const a = bundle.attempts[activeIdx]!;
    $('st-spot').textContent = a.preflightOk ? a.showcaseSpot : '—';
    $('st-time').textContent = a.preflightOk ? `${simTime.toFixed(2)} s` : '0.00 s';
    const brEl = $('st-broken');
    brEl.textContent = String(brokenCount);
    brEl.className = brokenCount > 0 ? 'bad' : a.passed ? 'good' : '';
    const tiltEl = $('st-tilt');
    tiltEl.textContent = `${currentTilt.toFixed(1)}°`;
    tiltEl.className = currentTilt > 20 ? 'bad' : a.passed ? 'good' : '';
  }

  function selectAttempt(index: number): void {
    activeIdx = Math.max(0, Math.min(bundle.attempts.length - 1, index));
    const a = bundle.attempts[activeIdx]!;

    stepButtons.forEach((b, i) => b.classList.toggle('active', i === activeIdx));
    $('hud-tag').textContent = `ATTEMPT ${a.attempt} / ${bundle.attempts.length}`;
    $('hud-title').textContent = a.label;
    $('thought-step').textContent = `Turn ${a.attempt} of ${bundle.attempts.length}`;
    $('thought-text').textContent = a.thought;
    $('md-out').innerHTML = formatMarkdownHtml(a.markdown);
    $('md-tokens').textContent = `~${Math.round(a.markdown.length / 4)} tokens`;

    const budget = a.substepBudget ?? 24;
    $('kpi-mass').textContent = a.massKg !== null ? `${a.massKg.toFixed(0)} kg` : '—';
    const subEl = $('kpi-sub');
    subEl.textContent = a.substeps !== null ? `${a.substeps}/${budget}` : '—';
    subEl.className = `kpi-v ${a.substeps !== null && a.substeps > budget ? 'fail' : ''}`;
    const kTilt = $('kpi-tilt');
    kTilt.textContent = a.preflightOk ? `${a.maxTiltDeg.toFixed(1)}°` : '—';
    kTilt.className = `kpi-v ${a.preflightOk && a.maxTiltDeg > 20 ? 'fail' : a.passed ? 'pass' : ''}`;
    const kVerdict = $('kpi-verdict');
    kVerdict.textContent = !a.preflightOk ? 'REJECTED' : a.passed ? 'PASS' : 'FAIL';
    kVerdict.className = `kpi-v ${!a.preflightOk ? 'pre' : a.passed ? 'pass' : 'fail'}`;

    world = null;
    stage.clearCraft();
    simTime = 0;
    brokenCount = 0;
    currentTilt = 0;
    carry = 0;

    const pf = $('preflight-overlay');
    if (!a.preflightOk || !a.craftJson) {
      pf.classList.add('show');
      $('pf-title').textContent = `Attempt ${a.attempt}: ${a.label}`;
      const list = $('pf-errors');
      list.innerHTML = '';
      for (const err of a.preflightErrors.slice(0, 4)) {
        const div = document.createElement('div');
        div.className = 'err-row';
        div.innerHTML = `<b>${escapeHtml(err.id)}</b> (${escapeHtml(err.type)}): ${escapeHtml(err.message ?? err.error ?? 'validation error')}`;
        list.appendChild(div);
      }
      if (a.substeps !== null && a.substeps > budget) {
        const div = document.createElement('div');
        div.className = 'err-row';
        div.innerHTML = `<b>substeps</b>: ${a.substeps}/${budget} exceeds real-time budget`;
        list.appendChild(div);
      }
      updateHud();
      stage.render();
      return;
    }

    pf.classList.remove('show');
    const spot = findSpot(a.showcaseSpot);
    const flight = prepareDrop(JSON.stringify(a.craftJson), spot, bundle.speed, field, { stance: false });
    const craft = flight.loaded.craft;
    world = new World(core);
    world.apply(flight.setup);
    axis = rootAxisNodes(craft);

    const pos = world.positions();
    spotOrigin = [spot.x, heightAt(field, spot.x, spot.z), spot.z];

    stage.makeInstances(craft.nodes.length, craft.beams.length, 0.09);
    stage.makePanels(craftPanels(craft), craft.nodes.length);
    stage.applyLayers();
    stage.setView(
      [spotOrigin[0] + 10.5, spotOrigin[1] + 5.2, spotOrigin[2] + 11.5],
      [spotOrigin[0], spotOrigin[1] + 2.4, spotOrigin[2]],
    );

    const f32 = Float32Array.from(pos);
    stage.drawSnapshot(world.snapshot(), f32, null, world.beamStrains());
    stage.drawPanels(f32);
    currentTilt = tiltDeg(pos, axis[0], axis[1]);
    updateHud();
    stage.render();
  }

  function stepOnce(): void {
    if (!world || simTime >= maxSimSeconds) return;
    world.step();
    simTime += STEP_SECONDS;
    const snap = world.snapshot();
    let br = 0;
    for (let i = 0; i < snap.beams.flags.length; i++) {
      if (snap.beams.flags[i]! & BEAM_BROKEN) br++;
    }
    brokenCount = br;
    const pos = world.positions();
    currentTilt = tiltDeg(pos, axis[0], axis[1]);
  }

  function draw(now: number): void {
    if (lastNow > 0 && world) {
      carry += Math.min(0.1, (now - lastNow) / 1000);
      while (carry >= STEP_SECONDS && simTime < maxSimSeconds) {
        stepOnce();
        carry -= STEP_SECONDS;
      }
      const pos = world.positions();
      const f32 = Float32Array.from(pos);
      stage.drawSnapshot(world.snapshot(), f32, null, world.beamStrains());
      stage.drawPanels(f32);
      // Gentle slow orbit so the 3D silhouette reads clearly.
      const angle = 0.72 + simTime * 0.14;
      const r = 13.5;
      stage.setView(
        [spotOrigin[0] + Math.cos(angle) * r, spotOrigin[1] + 5.2, spotOrigin[2] + Math.sin(angle) * r],
        [spotOrigin[0], spotOrigin[1] + 2.2, spotOrigin[2]],
      );
      updateHud();
    }
    lastNow = now;
    stage.render();
    if (!stepped) requestAnimationFrame(draw);
  }

  const stepped = new URLSearchParams(location.search).has('stepped');
  let clock = 1;
  selectAttempt(0);

  if (stepped) {
    Object.assign(window, {
      selectAttempt: (idx: number) => {
        selectAttempt(idx);
        lastNow = clock;
      },
      stepAgentBench: (ms: number) => {
        clock += ms;
        draw(clock);
      },
      agentBenchState: () => ({ attempt: activeIdx + 1, simTime, brokenCount, currentTilt }),
    });
  } else {
    requestAnimationFrame(draw);
  }

  document.documentElement.dataset['ready'] = '1';
}

start().catch((err: Error) => {
  document.body.innerHTML = `<pre style="color:#f87171;padding:24px">${err.stack ?? err.message}</pre>`;
  console.error(err);
});
