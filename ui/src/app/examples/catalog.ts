/** Purpose: the one list of examples, in groups. Value: the menu, the gallery and the routes all come from it, so a new page is one entry. */
import type { Type } from '@angular/core';
import type { IconName } from '../shell/icon';

export interface Example {
  path: string;
  name: string;
  icon: IconName;
  about: string;
  load: () => Promise<Type<unknown>>;
}

export interface Group {
  name: string;
  icon: IconName;
  examples: readonly Example[];
}

export const GROUPS: readonly Group[] = [
  {
    name: 'Basics',
    icon: 'basics',
    examples: [
      {
        path: 'drop',
        name: 'Drop test',
        icon: 'drop',
        about: 'Drop a hollow tank on flat ground or across a ridge. Change the height and the metal.',
        load: () => import('./drop/drop').then((m) => m.Drop),
      },
      {
        path: 'bridge',
        name: 'Bridge load',
        icon: 'bridge',
        about: 'Press down on a steel bridge, see which beams take the strain, and find the load it cannot carry.',
        load: () => import('./bridge/bridge').then((m) => m.Bridge),
      },
    ],
  },
  {
    name: 'Aircraft',
    icon: 'plane',
    examples: [
      {
        path: 'takeoff',
        name: 'Take off and land',
        icon: 'plane',
        about: 'Fly a plane off a runway and back down. Land it hard, land it with the wheels up, or take the controls.',
        load: () => import('./takeoff/takeoff').then((m) => m.Takeoff),
      },
      {
        path: 'breakup',
        name: 'Break-up',
        icon: 'breakup',
        about: 'Pull a plane until its wings snap, cut a wing or the tail off in flight, or fly it into the ground.',
        load: () => import('./breakup/breakup').then((m) => m.Breakup),
      },
    ],
  },
  {
    name: 'Impacts',
    icon: 'blast',
    examples: [
      {
        path: 'blast',
        name: 'Blast',
        icon: 'blast',
        about: 'Set off a charge beside a tall chimney. Its size and distance decide what is left standing.',
        load: () => import('./blast/blast').then((m) => m.Blast),
      },
    ],
  },
];

export const EXAMPLES: readonly Example[] = GROUPS.flatMap((group) => group.examples);
