import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { UiThemeService } from '@daxur-studios/ui';
import { EXAMPLES } from '../examples/catalog';

@Component({
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './home.html',
  styleUrl: './home.scss',
})
export class Home {
  protected readonly examples = EXAMPLES;
  protected readonly mode = inject(UiThemeService).resolvedMode;
  protected readonly sample = `const part = tank({
  radius: 1, length: 6, ringNodes: 12, rings: 9,
  material: 'steel', wallArea: 3e-4, mass: 2500,
});
const craft = assemble({ root: 'tank', parts: [{ id: 'tank', part }], joins: [] });

const batch = new CommandBatch();
compileCraft(batch, craft);

const world = new World(await Core.load(wasm));
world.apply(batch);
world.step(); // one sixtieth of a second`;
}
