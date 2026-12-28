import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal, viewChild, type WritableSignal } from '@angular/core';
import { Router } from '@angular/router';
import { PortalTargetDirective } from '@daxur-studios/portal-layout';
import { SliderComponent } from '@daxur-studios/ui';
import { Choice, type Option } from '../../controls/choice';
import { Stage } from '../../viewer/stage';
import { takeoffScene, type Preset, type TakeoffScene } from './takeoff-scene';

const PRESETS: readonly (Option<Preset> & { about: string })[] = [
  { value: 'flight', label: 'Full flight', about: 'The autopilot takes off, climbs to forty metres, lands further along the runway and brakes to a stop.' },
  { value: 'hard', label: 'Hard landing', about: 'The plane never levels out before it lands. The steeper it comes down, the harder it hits, and the wheel legs are built to break first.' },
  { value: 'belly', label: 'Wheels up', about: 'The wheels fold away on the way down, so the plane lands on its belly and slides to a stop.' },
  { value: 'fly', label: 'Fly it', about: 'Give it full power and it lifts off by itself. Keep the nose low to gain speed, and cut the power to come down.' },
];

/** Keys held down and what each asks for. Arrow keys work as on a real stick: down lifts the nose. */
const HOLDS = [
  { key: 's', arrow: 'ArrowDown', shown: 'S ↓', label: 'Nose up' },
  { key: 'w', arrow: 'ArrowUp', shown: 'W ↑', label: 'Nose down' },
  { key: 'a', arrow: 'ArrowLeft', shown: 'A ←', label: 'Left' },
  { key: 'd', arrow: 'ArrowRight', shown: 'D →', label: 'Right' },
  { key: 'b', arrow: '', shown: 'B', label: 'Brake' },
] as const;
type Hold = (typeof HOLDS)[number]['key'];

@Component({
  imports: [PortalTargetDirective, Stage, SliderComponent, Choice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './takeoff.html',
  styles: `
    .stick { display: grid; grid-template-columns: 1fr 1fr; gap: .5rem; }
    button:not(.primary) { display: flex; align-items: center; justify-content: space-between; min-height: 40px; touch-action: none; user-select: none; }
    kbd { color: var(--soft); font: 600 .75rem var(--ui-font-family); }
  `,
  host: { '(window:keydown)': 'key($event, true)', '(window:keyup)': 'key($event, false)', '(window:blur)': 'held.set([])' },
})
export class Takeoff {
  readonly #router = inject(Router);
  protected readonly presets = PRESETS;
  protected readonly holds = HOLDS;
  protected readonly stage = viewChild(Stage);

  /** From the address, so a link opens the same flight. */
  readonly scenario = input<string | undefined>(undefined, { alias: 'preset' });
  protected readonly preset = computed(() => PRESETS.find((p) => p.value === this.scenario())?.value ?? 'flight');
  protected readonly about = computed(() => PRESETS.find((p) => p.value === this.preset())!.about);
  protected readonly descent = signal(9);
  readonly #again = signal(0);

  protected readonly held = signal<readonly Hold[]>([]);
  protected readonly scene = computed((): TakeoffScene => {
    this.#again();
    const held = (key: Hold): number => (this.held().includes(key) ? 1 : 0);
    // The pilot reads these on each step, long after this has run, so they do not rebuild the scene.
    return takeoffScene(
      { preset: this.preset(), descent: this.descent() },
      { throttle: () => this.throttle() / 100, pitch: () => held('s') - held('w'), turn: () => held('d') - held('a'), brake: () => held('b') === 1, gearDown: () => this.gearDown() },
    );
  });
  protected readonly throttle: WritableSignal<number> = linkedSignal({ source: this.scene, computation: () => 0 });
  protected readonly gearDown: WritableSignal<boolean> = linkedSignal({ source: this.scene, computation: () => true });

  protected open(preset: Preset): void {
    void this.#router.navigate([], { queryParams: { preset: preset === 'flight' ? null : preset } });
  }

  protected again(): void {
    this.#again.update((n) => n + 1);
  }

  protected press(key: Hold, event?: PointerEvent): void {
    // A finger that slides off the button still lets go of it.
    if (event) (event.currentTarget as Element).setPointerCapture(event.pointerId);
    this.held.update((all) => (all.includes(key) ? all : [...all, key]));
  }

  protected release(key: Hold): void {
    this.held.update((all) => all.filter((k) => k !== key));
  }

  protected key(event: KeyboardEvent, down: boolean): void {
    if (this.preset() !== 'fly') return;
    const hold = HOLDS.find((h) => h.key === event.key.toLowerCase() || h.arrow === event.key);
    if (hold && !down) return this.release(hold.key);
    // A slider or a row of options that has the focus keeps its own arrow keys.
    const busy = event.key.startsWith('Arrow') && (event.target as Element).closest?.('ui--slider, input');
    if (!down || busy || event.ctrlKey || event.metaKey || event.altKey) return;
    if (hold) {
      event.preventDefault();
      this.press(hold.key);
    } else if (!event.repeat && event.key.toLowerCase() === 'g') this.gearDown.update((yes) => !yes);
    else if (!event.repeat && event.key.toLowerCase() === 'z') this.throttle.update((t) => (t === 100 ? 0 : 100));
  }
}
