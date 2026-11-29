import { realpathSync, writeFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { execute, readJSON } from './media-edit.mjs';

const usage = 'Usage: node narration-timeline.mjs SCRIPT.json --out timeline.js [--fps 30]';

export function buildTimeline(script, fps) {
  if (!Number.isSafeInteger(fps) || fps < 1) throw new Error('--fps must be a positive integer.');
  if (!Array.isArray(script?.cues) || !script.cues.length) throw new Error('Provide a nonempty cues array.');
  const ids = new Set();
  const toFrame = (ms) => Math.ceil(ms * fps / 1000);
  let totalMs = script.leadInMs ?? 0;
  if (!Number.isSafeInteger(totalMs) || totalMs < 0) throw new Error('leadInMs must be a nonnegative integer.');
  const cues = script.cues.map((cue, index) => {
    const { id, text, durationMs, gapAfterMs = 0, marks = [] } = cue ?? {};
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) {
      throw new Error(`Cue ${index + 1} needs a unique, nonempty id.`);
    }
    ids.add(id);
    if (typeof text !== 'string' || !text.trim()) throw new Error(`${id}: provide caption text.`);
    if (!Number.isSafeInteger(durationMs) || durationMs < 1 || !Number.isSafeInteger(gapAfterMs) || gapAfterMs < 0) {
      throw new Error(`${id}: use integer milliseconds, with durationMs > 0 and gapAfterMs >= 0.`);
    }

    const startMs = totalMs;
    const endMs = startMs + durationMs;
    totalMs = endMs + gapAfterMs;
    if (!Number.isSafeInteger(totalMs * fps)) throw new Error(`${id}: timeline exceeds the supported range.`);
    const startFrame = toFrame(startMs);
    const endFrame = toFrame(endMs);
    if (startFrame === endFrame) throw new Error(`${id}: cue has no visible frame at ${fps} fps.`);

    if (!Array.isArray(marks)) throw new Error(`${id}: marks must be an array.`);
    const timedMarks = marks.map((mark, markIndex) => {
      const { label, offsetMs } = mark ?? {};
      if (typeof label !== 'string' || !label.trim() || !Number.isSafeInteger(offsetMs) || offsetMs < 0 || offsetMs >= durationMs) {
        throw new Error(`${id}: mark ${markIndex + 1} needs a label and offsetMs within the cue.`);
      }
      const timeMs = startMs + offsetMs;
      const frame = toFrame(timeMs);
      if (frame >= endFrame) throw new Error(`${id}: mark ${markIndex + 1} has no visible frame before the cue ends.`);
      return { label, timeMs, frame };
    });
    return { id, text, startMs, endMs, startFrame, endFrame, marks: timedMarks };
  });
  return { fps, totalMs, totalFrames: toFrame(totalMs), cues };
}

export function writeTimeline(output, timeline) {
  writeFileSync(output, `window.narrationTimeline = ${JSON.stringify(timeline, null, 2)};\n`, { flag: 'wx' });
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) execute(() => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { out: { type: 'string' }, fps: { type: 'string', default: '30' }, help: { type: 'boolean' } },
  });
  if (values.help) return console.log(usage);
  if (positionals.length !== 1 || !values.out || extname(values.out).toLowerCase() !== '.js') throw new Error(usage);
  const fps = Number(values.fps);
  if (!/^\d+$/.test(values.fps)) throw new Error('--fps must be a positive integer.');
  const timeline = buildTimeline(readJSON(resolve(positionals[0])), fps);
  const output = resolve(values.out);
  writeTimeline(output, timeline);
  console.log(JSON.stringify({ output, fps, totalFrames: timeline.totalFrames }));
});
