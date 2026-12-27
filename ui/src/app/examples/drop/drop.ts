import { ChangeDetectionStrategy, Component, computed, linkedSignal, signal, viewChild } from '@angular/core';
import { PortalTargetDirective } from '@daxur-studios/portal-layout';
import { SliderComponent } from '@daxur-studios/ui';
import { Choice } from '../../controls/choice';
import { Stage } from '../../viewer/stage';
import { dropScene, type DropOptions } from './drop-scene';

@Component({
  imports: [PortalTargetDirective, Stage, SliderComponent, Choice],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './drop.html',
})
export class Drop {
  protected readonly stage = viewChild(Stage);
  protected readonly material = signal<DropOptions['material']>('aluminium');
  protected readonly pose = signal<DropOptions['pose']>('side');
  protected readonly ground = signal<DropOptions['ground']>('ridge');
  protected readonly height = signal(20);
  readonly #again = signal(0);

  protected readonly scene = computed(() => {
    this.#again();
    return dropScene({ material: this.material(), pose: this.pose(), ground: this.ground(), height: this.height() });
  });
  /** A new scene waits in the air until it is let go. */
  protected readonly falling = linkedSignal({ source: this.scene, computation: () => false });

  protected readonly materials = [
    { value: 'aluminium', label: 'Aluminium' },
    { value: 'steel', label: 'Steel' },
    { value: 'carbon', label: 'Carbon' },
  ] as const;
  protected readonly poses = [
    { value: 'upright', label: 'Upright' },
    { value: 'side', label: 'On its side' },
  ] as const;
  protected readonly grounds = [
    { value: 'flat', label: 'Flat' },
    { value: 'ridge', label: 'Ridge' },
  ] as const;

  protected press(): void {
    if (this.falling()) this.#again.update((n) => n + 1);
    else this.falling.set(true);
  }
}
