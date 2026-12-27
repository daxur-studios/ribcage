import { ChangeDetectionStrategy, Component } from '@angular/core';
import { BENT, CALM, PULL, PUSH, css } from '../viewer/colours';

/** What the strain colours mean. */
@Component({
  selector: 'rc-legend',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span>Squeezed</span><i [style.background]="scale"></i><span>Stretched</span>
    <b [style.background]="bent"></b><span>Bent for good</span>
  `,
  styles: `
    :host { display: flex; align-items: center; gap: .5rem; font-size: .75rem; font-weight: 500; }
    i { width: 4.5rem; height: .375rem; border-radius: 1rem; }
    b { width: .625rem; height: .625rem; margin-left: .5rem; border-radius: 50%; }
  `,
})
export class Legend {
  protected readonly scale = `linear-gradient(90deg, ${css(PUSH)}, ${css(CALM)}, ${css(PULL)})`;
  protected readonly bent = css(BENT);
}
