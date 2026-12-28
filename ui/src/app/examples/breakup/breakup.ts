import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { PortalTargetDirective } from '@daxur-studios/portal-layout';
import { SliderComponent } from '@daxur-studios/ui';
import { Choice, type Option } from '../../controls/choice';
import { Stage } from '../../viewer/stage';
import { breakupScene, type Preset } from './breakup-scene';

const PRESETS: readonly (Option<Preset> & { about: string; action?: string })[] = [
  { value: 'pull', label: 'Hard pull', action: 'Pull up', about: 'The pilot pulls harder and harder. Fast, the wings carry more than they can hold and one snaps. Slow, they stall before they break.' },
  { value: 'wing', label: 'Lose a wing', action: 'Cut the wing', about: 'The beams that hold the right wing are cut. The other wing still lifts, so the plane rolls over and falls.' },
  { value: 'tail', label: 'Lose the tail', action: 'Cut the tail', about: 'The beams that hold the tail are cut. Nothing keeps the nose up any more.' },
  { value: 'dive', label: 'Dive', about: 'The plane flies straight into the ground.' },
];

@Component({
  imports: [PortalTargetDirective, Stage, SliderComponent, Choice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './breakup.html',
})
export class Breakup {
  readonly #router = inject(Router);
  protected readonly presets = PRESETS;
  protected readonly stage = viewChild(Stage);

  /** From the address, so a link opens the same scene. */
  readonly scenario = input<string | undefined>(undefined, { alias: 'preset' });
  protected readonly preset = computed(() => PRESETS.find((p) => p.value === this.scenario()) ?? PRESETS[0]!);
  protected readonly speed = signal(180);
  protected readonly angle = signal(40);
  readonly #again = signal(0);

  protected readonly scene = computed(() => {
    this.#again();
    return breakupScene({ preset: this.preset().value, speed: this.speed(), angle: this.angle() });
  });
  /** The dive has already begun when it is shown. */
  protected readonly started = linkedSignal({ source: this.scene, computation: () => !this.preset().action });

  protected open(preset: Preset): void {
    void this.#router.navigate([], { queryParams: { preset: preset === 'pull' ? null : preset } });
  }

  protected press(): void {
    if (this.started()) return this.#again.update((n) => n + 1);
    this.scene().start();
    this.started.set(true);
  }
}
