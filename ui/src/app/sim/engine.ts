import { DOCUMENT, Injectable, inject } from '@angular/core';
import { SimClient } from '@daxur-studios/ribcage';

/** Purpose: the one simulation worker the whole app shares. Value: moving between examples reuses it, so a page opens at once. */
@Injectable({ providedIn: 'root' })
export class Engine {
  readonly #base = inject(DOCUMENT).baseURI;
  #client: Promise<SimClient> | null = null;

  client(): Promise<SimClient> {
    this.#client ??= this.#start().catch((error: unknown) => {
      // Let a later visit try again.
      this.#client = null;
      throw error;
    });
    return this.#client;
  }

  async #start(): Promise<SimClient> {
    const file = (name: string): URL => new URL(`ribcage/${name}`, this.#base);
    const response = await fetch(file('beam_core.wasm'));
    if (!response.ok) throw new Error('The physics engine file is missing. Run "pnpm build:package" in the repository root.');
    return SimClient.start({ wasm: await response.arrayBuffer(), pool: 0, simUrl: file('sim-worker.js'), poolUrl: file('pool-worker.js') });
  }
}
