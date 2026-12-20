// Purpose: cut the frozen waits out of a recorded explainer whose page jumps ahead between segments.
// The recorder counts a jump as the start of the next segment, with the narration over it. Each segment
// held its narration plus 1.2 s of live picture at its end, so this pairs the two and drops the rest.
// Usage: node scripts/explainers/trim-waits.mjs <run directory>   (reads demo.mp4, writes trimmed.mp4, H.264)
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const TAIL = 1.2;
const dir = process.argv[2];
if (!dir) throw new Error('usage: node scripts/explainers/trim-waits.mjs <run directory>');
const { segments } = JSON.parse(readFileSync(join(dir, 'timeline.json'), 'utf8'));
const cuts = segments.map((s, i) => {
  const keep = Math.min(s.outputDuration, s.audioDuration + TAIL);
  const end = s.outputStart + s.outputDuration;
  return `[0:v]trim=${end - keep}:${end},setpts=PTS-STARTPTS[v${i}];`
    + `[0:a]atrim=${s.outputStart}:${s.outputStart + keep},asetpts=PTS-STARTPTS[a${i}];`;
});
const filter = `${cuts.join('')}${segments.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${segments.length}:v=1:a=1[v][a]`;
const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', join(dir, 'demo.mp4'), '-filter_complex', filter, '-map', '[v]', '-map', '[a]',
  '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', join(dir, 'trimmed.mp4')], { stdio: 'inherit' });
if (r.status !== 0) throw new Error('ffmpeg failed');
