import { ChangeDetectionStrategy, Component, computed, linkedSignal, signal, viewChild } from '@angular/core';
import { PortalTargetDirective } from '@daxur-studios/portal-layout';
import { SliderComponent } from '@daxur-studios/ui';
import { Stage } from '../../viewer/stage';
import { blastDrive, blastScene, chargeAt } from './blast-scene';

@Component({
  imports: [PortalTargetDirective, Stage, SliderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './blast.html',
})
export class Blast {
  protected readonly stage = viewChild(Stage);
  protected readonly kg = signal(200);
  protected readonly distance = signal(1);
  readonly #again = signal(0);

  protected readonly scene = computed(() => {
    this.#again();
    return blastScene();
  });
  protected readonly fired = linkedSignal({ source: this.scene, computation: () => false });
  protected readonly drive = computed(() => blastDrive(this.scene(), () => ({ kg: this.kg(), distance: this.distance() })));
  protected readonly marker = computed(() => (this.fired() ? null : chargeAt(this.distance())));

  protected press(): void {
    if (this.fired()) this.#again.update((n) => n + 1);
    else this.fired.set(true);
  }
}
