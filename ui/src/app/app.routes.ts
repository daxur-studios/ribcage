import type { Routes } from '@angular/router';
import { EXAMPLES } from './examples/catalog';
import { Home } from './home/home';

export const routes: Routes = [
  { path: '', component: Home, title: 'ribcage' },
  ...EXAMPLES.map(({ path, name, load }) => ({ path, loadComponent: load, title: `${name} · ribcage` })),
  { path: '**', redirectTo: '' },
];
