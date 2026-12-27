import { ChangeDetectionStrategy, Component, computed, linkedSignal, signal, viewChild } from '@angular/core';
import { PortalTargetDirective } from '@daxur-studios/portal-layout';
import { SliderComponent } from '@daxur-studios/ui';
import { Stage } from '../../viewer/stage';
import { bridgeScene, loadDrive } from './bridge-scene';

@Component({
  imports: [PortalTargetDirective, Stage, SliderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './bridge.html',
})
export class Bridge {
  protected readonly stage = viewChild(Stage);
  protected readonly beamArea = signal(10);
  readonly #again = signal(0);

  protected readonly scene = computed(() => {
    this.#again();
    return bridgeScene({ beamArea: this.beamArea() });
  });
  /** A new bridge starts empty, so it does not break the moment it appears. */
  protected readonly tonnes = linkedSignal({ source: this.scene, computation: () => 0 });
  protected readonly drive = computed(() => loadDrive(this.scene().loaded, this.tonnes));

  protected rebuild(): void {
    this.#again.update((n) => n + 1);
  }
}
