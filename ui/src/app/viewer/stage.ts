import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, effect, inject, input, model, signal, untracked, viewChild } from '@angular/core';
import { PortalTargetDirective, PortalWidgetSlotDirective } from '@daxur-studios/portal-layout';
import { ButtonComponent, UiThemeService } from '@daxur-studios/ui';
import { Legend } from '../controls/legend';
import { Readout } from '../controls/readout';
import { readDamage, type Damage } from '../sim/damage';
import { Engine } from '../sim/engine';
import type { Drive, Scene, Vec3 } from '../sim/scene';
import { Session, type Picture } from '../sim/session';
import type { Look, View } from './view';
import { WORLD } from './world';

export interface Reading extends Damage {
  /** Simulated seconds since the last restart. */
  seconds: number;
  stepMs: number;
  /** Metres a second, and metres from the ground to the lowest point, for a craft the camera travels with. */
  flight?: { speed: number; height: number };
}

const STEPS_PER_SECOND = 60;
/** The numbers beside the view change this often, slow enough to read. */
const READING_MS = 100;

/**
 * Purpose: runs a scene and shows it. A new `scene` value rebuilds the world.
 * Value: an example page is its controls and one of these.
 */
@Component({
  selector: 'rc-stage',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PortalTargetDirective, PortalWidgetSlotDirective, ButtonComponent, Readout, Legend],
  template: `
    <canvas #canvas [attr.aria-label]="label()" role="img"></canvas>
    @if (problem(); as text) {
      <p class="card note" role="alert">{{ text }}</p>
    } @else if (!ready()) {
      <p class="card note late">Starting the physics engine…</p>
    }
    @if (look() === 'strain') {
      <rc-legend class="card" />
    }
    @if (now(); as text) {
      <p class="card now">{{ text }}</p>
    }
    <div class="over">
      <rc-readout class="card" [reading]="reading()" />
      <div class="dock">
        <div class="main" portalWidgetSlot="main.view"></div>
        <div portalWidgetSlot="action.view"></div>
      </div>
    </div>
    <ng-template portalTarget="toolbar">
      <ui--button variant="trace" label="Strain" toggle [value]="look() === 'strain'" (valueChange)="look.set($event ? 'strain' : 'solid')" />
    </ng-template>
  `,
  styles: `
    :host { position: relative; display: block; min-height: 0; overflow: hidden; }
    canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; cursor: grab; }
    canvas:active { cursor: grabbing; }
    .card { padding: .6rem 1rem; border: 1px solid var(--line); border-radius: var(--radius-large); background: var(--raised); box-shadow: var(--shadow); }
    .note { position: absolute; inset: 0; z-index: 1; margin: auto; width: fit-content; height: fit-content; max-width: min(30rem, calc(100% - 3rem)); }
    /* Most pages open too fast to need the message. */
    .late { animation: late 0s .7s backwards; }
    @keyframes late { from { visibility: hidden; } }
    rc-legend { position: absolute; top: 1rem; left: 1rem; }
    .now { position: absolute; top: 1rem; right: 1rem; font-weight: 600; }
    /* When the numbers and the travelling controls do not fit side by side, the controls take the row above. */
    .over { position: absolute; inset: auto 1rem 1rem; display: flex; flex-wrap: wrap-reverse; align-items: flex-end; justify-content: space-between; gap: .75rem; pointer-events: none; }
    .over > * { pointer-events: auto; }
    .dock { display: flex; align-items: flex-end; gap: .75rem; }
    .main:not(:empty) { width: 17rem; padding: .6rem 1rem; border: 1px solid var(--line); border-radius: var(--radius-large); background: var(--raised); box-shadow: var(--shadow); }
    @media (max-width: 720px) {
      .now { top: .5rem; right: .5rem; padding: .4rem .7rem; }
      rc-legend + .now { top: 3.25rem; }
      rc-legend { top: .5rem; left: .5rem; padding: .4rem .7rem; }
      .over { inset: auto .5rem .5rem; }
      rc-readout { flex: 1; padding: .4rem .8rem; }
    }
  `,
  // The empty view already has the colour of its sky, so opening a page does not flash.
  host: { '[attr.data-ready]': 'ready()', '[style.background]': 'sky()' },
})
export class Stage {
  readonly #engine = inject(Engine);
  readonly #theme = inject(UiThemeService);
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');

  readonly scene = input.required<Scene>();
  readonly label = input.required<string>();
  readonly running = input(true);
  readonly look = model<Look>('solid');
  readonly drive = input<Drive>();
  readonly marker = input<Vec3 | null>(null);
  /** What is happening now, in a few words. Asked for as often as the numbers. */
  readonly status = input<() => string>();

  protected readonly sky = computed(() => WORLD[this.#theme.resolvedMode()].sky);
  readonly ready = signal(false);
  readonly problem = signal('');
  readonly reading = signal<Reading | null>(null);
  protected readonly now = signal('');

  readonly #view = signal<View | null>(null);
  readonly #session = signal<Session | null>(null);
  #closed = false;
  #end: (() => void) | null = null;

  constructor() {
    afterNextRender(() => void this.#open().catch((error: unknown) => this.#fail(error)));
    inject(DestroyRef).onDestroy(() => {
      this.#closed = true;
      this.#end?.();
    });
    effect(() => {
      const [view, session, scene] = [this.#view(), this.#session(), this.scene()];
      if (view && session) untracked(() => void this.#load(view, session, scene).catch((error: unknown) => this.#fail(error)));
    });
    effect(() => this.#view()?.setMarker(this.marker()));
    effect(() => this.#view()?.setMode(this.#theme.resolvedMode()));
  }

  async #open(): Promise<void> {
    // Three.js is loaded with the first stage, so the home page stays light.
    const [{ View }, client] = await Promise.all([import('./view'), this.#engine.client()]);
    if (this.#closed) return;
    const canvas = this.canvas().nativeElement;
    const view = new View(canvas);
    const session = new Session(client);
    const fit = new ResizeObserver(() => view.resize(canvas.clientWidth, canvas.clientHeight));
    fit.observe(canvas);
    view.resize(canvas.clientWidth, canvas.clientHeight);

    let last = performance.now();
    let read = 0;
    let frame = 0;
    const tick = (now: number): void => {
      frame = requestAnimationFrame(tick);
      const seconds = (now - last) / 1000;
      last = now;
      if (this.running() && !this.problem()) session.advance(seconds, this.drive()).catch((error: unknown) => this.#fail(error));
      view.draw(session.picture, session.blend, this.look());
      if (now - read >= READING_MS) {
        read = now;
        this.#read(session);
      }
    };
    frame = requestAnimationFrame(tick);
    this.#end = () => {
      cancelAnimationFrame(frame);
      fit.disconnect();
      session.stop();
      view.dispose();
    };
    this.#view.set(view);
    this.#session.set(session);
  }

  async #load(view: View, session: Session, scene: Scene): Promise<void> {
    if (!(await session.restart(scene)) || this.#closed) return;
    view.show(scene);
    this.problem.set('');
    this.ready.set(true);
    this.#read(session);
  }

  #read({ picture }: Session): void {
    if (!picture) return;
    const { chase } = this.scene().camera;
    const flight = chase && readFlight(picture, chase.nose);
    this.reading.set({ ...readDamage(picture.to.beams), seconds: picture.steps / STEPS_PER_SECOND, stepMs: picture.stepMs, ...(flight && { flight }) });
    this.now.set(this.status()?.() ?? '');
  }

  #fail(error: unknown): void {
    if (!this.#closed) this.problem.set(error instanceof Error ? error.message : String(error));
  }
}

function readFlight({ from, to: { positions: to } }: Picture, node: number): Reading['flight'] {
  const moved = [0, 1, 2].map((k) => to[3 * node + k]! - from[3 * node + k]!);
  let height = Infinity;
  for (let i = 1; i < to.length; i += 3) height = Math.min(height, to[i]!);
  return { speed: Math.hypot(...moved) * STEPS_PER_SECOND, height };
}
