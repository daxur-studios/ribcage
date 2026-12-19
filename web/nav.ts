/**
 * Purpose: plan 011, phase 11.1. Writes the site bar every page shares: Home, Bridge editor, Terrain,
 * Craft lab and a Checks menu (threads, effects, separation, scaling, self-collision), with the current page marked.
 * Value: no page was linked to any other; one function means the bar is the same everywhere and a
 * page adds it with one call.
 * Notes: styled by web/site.css (`nav[data-site-nav]`). Links are relative to /web/. Home is
 * `./home.html` (phase 11.3), the page `/` redirects to, so it also works on a server with no redirect.
 */

export interface NavEntry {
  /** The page's key, matched against the file name (`index`, `terrain`, `craft`, `threads`, `effects`, `separation`). */
  key: string;
  label: string;
  href: string;
}

export const HOME: NavEntry = { key: 'home', label: 'Home', href: './home.html' };

/** The main pages, in bar order. */
export const PAGES: readonly NavEntry[] = [
  { key: 'index', label: 'Bridge editor', href: './index.html' },
  { key: 'terrain', label: 'Terrain', href: './terrain.html' },
  { key: 'craft', label: 'Craft lab', href: './craft.html' },
  { key: 'planet', label: 'Tiny planet', href: './planet.html' },
  { key: 'parts', label: 'Parts', href: './parts.html' },
  { key: 'debug', label: 'Debug view', href: './debug.html' },
  { key: 'events', label: 'Events', href: './events.html' },
  { key: 'characters', label: 'Characters', href: './characters.html' },
  { key: 'explosions', label: 'Explosions', href: './explosions.html' },
  { key: 'heat', label: 'Heat', href: './heat.html' },
];

/** The developer check pages, under the Checks menu. */
export const CHECKS: readonly NavEntry[] = [
  { key: 'threads', label: 'Threads', href: './threads.html' },
  { key: 'effects', label: 'Effects', href: './effects.html' },
  { key: 'separation', label: 'Separation', href: './separation.html' },
  { key: 'scaling', label: 'Scaling', href: './scaling.html' },
  { key: 'selfcheck', label: 'Self-collision', href: './selfcheck.html' },
];

/** The page key for an address: `/web/craft.html` is `craft`, `/` and `/web/home.html` are `home`. */
export function pageKey(pathname: string): string {
  const file = pathname.split('/').pop() ?? '';
  const name = file.replace(/\.html$/, '');
  return name === '' ? 'home' : name;
}

function link(entry: NavEntry, current: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.href = entry.href;
  a.textContent = entry.label;
  if (entry.key === current) a.setAttribute('aria-current', 'page');
  return a;
}

/**
 * Writes the bar as the first child of `<body>` (replacing one already there) and returns it.
 * `current` is the page's key; when left out it is read from the address.
 */
export function writeNav(current: string = pageKey(location.pathname)): HTMLElement {
  document.querySelector('nav[data-site-nav]')?.remove();
  const nav = document.createElement('nav');
  nav.dataset['siteNav'] = '';
  nav.setAttribute('aria-label', 'ribcage pages');
  nav.append(link(HOME, current));
  for (const page of PAGES) nav.append(link(page, current));

  const menu = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Checks';
  const list = document.createElement('div');
  list.className = 'menu';
  for (const check of CHECKS) list.append(link(check, current));
  menu.append(summary, list);
  // The menu's title carries the mark when the current page is one of the checks.
  if (CHECKS.some((c) => c.key === current)) summary.setAttribute('aria-current', 'page');
  nav.append(menu);

  document.body.prepend(nav);
  return nav;
}
