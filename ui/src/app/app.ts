import { ChangeDetectionStrategy, Component, DestroyRef, Injector, afterNextRender, afterRenderEffect, computed, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { PortalFlowWidgetDirective, PortalOutletComponent, PortalRegistryService, PortalWidgetSlotDirective } from '@daxur-studios/portal-layout';
import { UiThemeService } from '@daxur-studios/ui';
import { UiNavigation, UiSidebar, type UiDestination } from '@daxur-studios/ui/navigation';
import { filter, map } from 'rxjs';
import { EXAMPLES, GROUPS } from './examples/catalog';
import { Icon } from './shell/icon';

/** Up to this width the settings sit in a sheet under the view and the menu opens as a drawer. */
const PHONE = 720;

/**
 * Purpose: the frame around every page: top bar, menu and settings panel.
 * Value: a page fills the areas `page`, `main`, `settings` and `action` and never lays itself out. The main
 * control, the action and the previous and next links are single live elements. When a panel closes they
 * travel to where they can still be reached.
 */
@Component({
  selector: 'rc-root',
  imports: [RouterLink, RouterOutlet, PortalFlowWidgetDirective, PortalOutletComponent, PortalWidgetSlotDirective, UiNavigation, UiSidebar, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  readonly #router = inject(Router);
  readonly #entries = inject(PortalRegistryService).entries;
  readonly #theme = inject(UiThemeService);
  protected readonly settings = viewChild<UiSidebar>('settingsPanel');

  protected readonly path = toSignal(
    this.#router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects.split(/[?#]/)[0]!.slice(1)),
    ),
    { initialValue: '' },
  );
  readonly #index = computed(() => EXAMPLES.findIndex((example) => example.path === this.path()));
  protected readonly title = computed(() => EXAMPLES[this.#index()]?.name ?? '');
  protected readonly steps = computed(() => [
    { icon: 'back' as const, word: 'Previous', to: EXAMPLES[this.#index() - 1] },
    { icon: 'next' as const, word: 'Next', to: EXAMPLES[this.#index() + 1] },
  ]);
  protected readonly destinations: readonly UiDestination[] = [
    { id: '', label: 'Home', icon: 'home', href: '/' },
    ...GROUPS.map(({ name, icon, examples }, i) => ({
      id: 'group-' + name,
      label: name,
      icon,
      separatorBefore: i === 0,
      children: examples.map((example) => ({ id: example.path, label: example.name, icon: example.icon, href: '/' + example.path })),
    })),
  ];

  /** Areas the current page fills. The shell shows no empty panel. */
  protected readonly filled = computed(() => new Set(this.#entries().map((entry) => entry.area)));
  protected readonly phone = mediaQuery(`(max-width: ${PHONE}px)`);
  protected readonly drawerBelow = PHONE + 1;
  protected readonly sheetOpen = signal(false);
  /** Kept here, so the panel stays as the visitor left it from one example to the next. */
  protected readonly settingsOpen = signal(true);
  protected readonly settingsWidth = signal(304);
  /** True while the settings panel can be seen. A control that leaves or enters a hidden panel has no place to travel from or to. */
  readonly #docked = signal(true);
  /** Where the main control and the action belong now. */
  protected readonly place = computed(() => (this.phone() ? 'sheet' : this.#docked() ? 'panel' : 'view'));
  protected readonly dark = computed(() => this.#theme.resolvedMode() === 'dark');

  readonly #injector = inject(Injector);

  constructor() {
    afterRenderEffect(() => {
      const panel = this.settings();
      if (panel) this.#docked.set(panel.open());
    });
  }

  /** Moves the controls out before the panel hides. The effect above moves them in once it shows. */
  protected toggleSettings(panel: UiSidebar): void {
    if (!panel.open()) return panel.show();
    this.#docked.set(false);
    afterNextRender(() => panel.close(), { injector: this.#injector });
  }

  protected switchTheme(): void {
    this.#theme.setMode(this.dark() ? 'light' : 'dark');
  }

  protected go(path: string, event: MouseEvent, menu: UiSidebar): void {
    // Leave "open in a new tab" to the browser.
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void this.#router.navigateByUrl('/' + path).then(() => menu.overlay() && menu.close());
  }
}

function mediaQuery(query: string) {
  const media = matchMedia(query);
  const matches = signal(media.matches);
  const update = (): void => matches.set(media.matches);
  media.addEventListener('change', update);
  inject(DestroyRef).onDestroy(() => media.removeEventListener('change', update));
  return matches.asReadonly();
}
