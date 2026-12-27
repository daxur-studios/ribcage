import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** Line icons on a 20 unit grid. */
const PATHS = {
  menu: 'M3 5.5h14M3 10h14M3 14.5h14',
  home: 'M3.5 9.5 10 4l6.5 5.5M5.5 8v8h9V8',
  drop: 'M6 3h8v7H6zM10 12v5M7.5 14.8 10 17.3l2.5-2.5',
  bridge: 'M2 13.5h16M2 13.5 6 7h8l4 6.5M6 7l4 6.5L14 7',
  blast: 'M10 2.5v3.2M10 14.3v3.2M2.5 10h3.2M14.3 10h3.2M4.7 4.7 7 7M13 13l2.3 2.3M15.3 4.7 13 7M7 13l-2.3 2.3',
  settings: 'M3 6h8M15 6h2M3 14h2M9 14h8M13 4v4M7 12v4',
  sun: 'M10 6.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4M10 2v1.8M10 16.2V18M2 10h1.8M16.2 10H18M4.3 4.3l1.3 1.3M14.4 14.4l1.3 1.3M15.7 4.3l-1.3 1.3M5.6 14.4l-1.3 1.3',
  moon: 'M16.5 12A7 7 0 0 1 8 3.5a7 7 0 1 0 8.5 8.5z',
  back: 'M12 4.5 6.5 10l5.5 5.5',
  next: 'M8 4.5 13.5 10 8 15.5',
} as const;

export type IconName = keyof typeof PATHS;

@Component({
  selector: 'rc-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<svg viewBox="0 0 20 20" aria-hidden="true"><path [attr.d]="path()" /></svg>`,
  styles: `
    :host { display: grid; }
    svg { width: 1.25rem; height: 1.25rem; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  `,
})
export class Icon {
  readonly name = input.required<IconName>();
  protected readonly path = computed(() => PATHS[this.name()]);
}
