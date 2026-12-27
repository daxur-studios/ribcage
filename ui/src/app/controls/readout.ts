import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { Reading } from '../viewer/stage';

/** The numbers every example shows. */
@Component({
  selector: 'rc-readout',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dl>
      <div><dt>Broken</dt><dd class="broken">{{ reading()?.broken ?? 0 }}<small> / {{ reading()?.beams ?? 0 }}</small></dd></div>
      <div><dt>Bent</dt><dd>{{ reading()?.bent ?? 0 }}</dd></div>
      <div><dt>Peak strain</dt><dd title="Times the strain that bends a beam for good">{{ peak() }}<small>×</small></dd></div>
      <div><dt>Step</dt><dd title="Time to work out one sixtieth of a second">{{ (reading()?.stepMs ?? 0).toFixed(1) }}<small> ms</small></dd></div>
    </dl>
  `,
  styles: `
    dl { display: grid; grid-template-columns: 5.75rem 3rem 4.75rem 4rem; gap: 1rem; margin: 0; }
    dt { color: var(--soft); font-size: .75rem; font-weight: 500; white-space: nowrap; }
    dd { margin: 0; font-size: 1.125rem; font-weight: 600; line-height: 1.3; white-space: nowrap; font-variant-numeric: tabular-nums; }
    small { font-size: .75rem; font-weight: 500; color: var(--soft); }
    @media (max-width: 720px) {
      dl { grid-template-columns: auto auto auto auto; justify-content: space-between; gap: .5rem; }
      dd { font-size: 1rem; }
    }
  `,
})
export class Readout {
  readonly reading = input.required<Reading | null>();
  protected readonly peak = computed(() => (this.reading()?.peak ?? 0).toFixed(1));
}
