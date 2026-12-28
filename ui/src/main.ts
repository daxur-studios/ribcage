import { provideZonelessChangeDetection } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideUiTheme } from '@daxur-studios/ui';
import { App } from './app/app';
import { routes } from './app/app.routes';

bootstrapApplication(App, { providers: [provideZonelessChangeDetection(), provideRouter(routes, withComponentInputBinding()), provideUiTheme()] }).catch((error: unknown) =>
  console.error(error),
);
