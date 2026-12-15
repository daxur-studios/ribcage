// Loaded from the take's snapshot. Never attach to another checkout's server on the same port.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { recipe, ids, audioDir } = JSON.parse(readFileSync(new URL('../../inputs.json', import.meta.url)));
const { default: video } = await import('./' + recipe);
const voiced = video.segments.filter(segment => segment.audio);
if (voiced.length !== ids.length || ids.some(id =>
  !voiced.some(segment => segment.id === id && resolve(import.meta.dirname, segment.audio) === resolve(audioDir, id + '.wav')))) {
  throw new Error('Recipe audio and narration segments disagree. Check the short and audio paths.');
}
export default { ...video, webServer: { ...video.webServer, reuseExistingServer: false } };
