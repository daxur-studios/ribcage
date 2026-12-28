import { page } from 'vitest/browser';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { App } from './app';
import { routes } from './app.routes';
import { EXAMPLES, GROUPS } from './examples/catalog';
import { provideUiTheme } from '@daxur-studios/ui';

async function open(path: string) {
  localStorage.clear();
  // The test page does not serve the engine files, so nothing is simulated here. The scene tests run the real core.
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
  TestBed.configureTestingModule({ imports: [App], providers: [provideZonelessChangeDetection(), provideRouter(routes, withComponentInputBinding()), provideUiTheme()] });
  const fixture = TestBed.createComponent(App);
  const root: HTMLElement = fixture.nativeElement;
  const go = async (to: string) => {
    await TestBed.inject(Router).navigateByUrl(to);
    await fixture.whenStable();
  };
  await go(path);
  const press = async (name: string) => {
    [...root.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name)!.click();
    await fixture.whenStable();
  };
  /** The side panels stay in the page when closed. */
  const inside = (slot: string) => root.querySelector(`[portalWidgetSlot="${slot}"] button, [portalWidgetSlot="${slot}"] ui--slider, [portalWidgetSlot="${slot}"] a`) !== null;
  return { root, go, press, inside };
}

beforeEach(() => page.viewport(1280, 800));
afterEach(() => vi.restoreAllMocks());

describe('The shell', () => {
  it('lists every example in its group and shows no empty panels at home', async () => {
    const { root } = await open('/');
    expect([...root.querySelectorAll('main .groups h2')].map((h) => h.textContent)).toEqual(GROUPS.map((g) => g.name));
    expect([...root.querySelectorAll('main li h3')].map((h) => h.textContent)).toEqual(EXAMPLES.map((e) => e.name));
    expect(root.querySelector('rc-stage, [area=settings-panel]')).toBeNull();
  });

  it.each(EXAMPLES.map((e) => [e.path, e.name]))('opens %s with its controls and takes them away again', async (path, name) => {
    const { root, go } = await open('/' + path);
    expect(root.querySelector('h1')?.textContent).toBe(name);
    expect(root.querySelector('.settings ui--slider, .settings rc-choice')).not.toBeNull();
    // The menu opens the group the page is in.
    expect(root.querySelector('ui-navigation a[aria-current=page]')?.getAttribute('href')).toBe('/' + path);
    // Every control has a name a screen reader can say.
    for (const input of root.querySelectorAll<HTMLInputElement>('.settings input')) expect(input.labels?.[0]?.textContent?.trim()).toBeTruthy();
    await go('/');
    expect(root.querySelector('rc-stage, .settings, ui--slider')).toBeNull();
  });

  it('keeps the main controls within reach when the settings close, on the next page too', async () => {
    const { press, inside, go } = await open('/drop');
    expect([inside('main.panel'), inside('action.panel')]).toEqual([true, true]);
    await press('Settings');
    expect([inside('main.view'), inside('action.view'), inside('main.panel')]).toEqual([true, true, false]);
    await go('/bridge');
    expect([inside('main.view'), inside('action.view')]).toEqual([true, true]);
    await press('Settings');
    expect([inside('main.panel'), inside('action.panel')]).toEqual([true, true]);
  });

  it('moves the previous and next links to the top bar when the menu shrinks', async () => {
    const { press, inside } = await open('/bridge');
    expect(inside('steps.menu')).toBe(true);
    await press('Menu');
    expect(inside('steps.top')).toBe(true);
  });

  it('puts the controls in a sheet on a phone', async () => {
    await page.viewport(390, 844);
    const { root, inside } = await open('/blast');
    expect([inside('main.sheet'), inside('action.sheet')]).toEqual([true, true]);
    expect(root.querySelector('[area=settings-panel]')).toBeNull();
  });

  it('opens the flight the address names and names the one picked', async () => {
    const { root, go } = await open('/takeoff?preset=fly');
    const picked = () => root.querySelector('rc-choice input:checked + span')?.textContent;
    expect(picked()).toBe('Fly it');
    expect(root.querySelector('.stick')).not.toBeNull();
    [...root.querySelectorAll<HTMLInputElement>('rc-choice input')].find((i) => i.value === 'hard')!.click();
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/takeoff?preset=hard'));
    await go('/takeoff?preset=nonsense');
    expect(picked()).toBe('Full flight');
  });

  it('starts dark, switches to light and remembers it', async () => {
    const { press } = await open('/');
    const mode = () => document.documentElement.dataset['uiMode'];
    expect(mode()).toBe('dark');
    await press('Use light mode');
    expect(mode()).toBe('light');
    expect(localStorage.getItem('ui-theme')).toContain('light');
  });

  it('says what is wrong when the engine file is missing', async () => {
    const { root } = await open('/drop');
    await vi.waitFor(() => expect(root.querySelector('[role=alert]')?.textContent).toContain('engine file is missing'), { timeout: 5000 });
    expect(root.querySelector<HTMLButtonElement>('button.primary')?.disabled).toBe(true);
  });
});
