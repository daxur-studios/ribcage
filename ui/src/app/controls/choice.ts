import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';

export interface Option<V extends string> {
  value: V;
  label: string;
}

let next = 0;

/** A short row of options, one picked: native radio buttons, so arrow keys work. */
@Component({
  selector: 'rc-choice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <fieldset>
      <legend>{{ label() }}</legend>
      <div class="row">
        @for (option of options(); track option.value) {
          <label>
            <input type="radio" [name]="name" [value]="option.value" [checked]="option.value === value()" (change)="value.set(option.value)" />
            <span>{{ option.label }}</span>
          </label>
        }
      </div>
    </fieldset>
  `,
  styles: `
    fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
    legend { padding: 0 0 .5rem; font-weight: 600; }
    .row { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 5.5rem), 1fr)); padding: 3px; border-radius: var(--radius); background: var(--well); }
    :host(.pairs) .row { grid-template-columns: 1fr 1fr; }
    label { position: relative; }
    input { position: absolute; inset: 0; opacity: 0; margin: 0; cursor: pointer; }
    span { display: block; padding: .45rem .5rem; border-radius: calc(var(--radius) - 3px); text-align: center; color: var(--soft); }
    input:checked + span { background: var(--raised); color: var(--ink); font-weight: 550; box-shadow: 0 1px 2px #0003; }
    input:focus-visible + span { outline: 2px solid var(--accent); outline-offset: 1px; }
  `,
})
export class Choice<V extends string> {
  protected readonly name = `choice-${next++}`;
  readonly label = input.required<string>();
  readonly options = input.required<readonly Option<V>[]>();
  readonly value = model.required<V>();
}
