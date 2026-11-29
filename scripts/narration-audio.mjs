// Adapted from kstost/script-to-motion (90d84ee), scripts/tts.mjs. See ../licenses/script-to-motion-MIT.txt.
export const SR = 44100;
export const stripTags = (s) => s.replace(/\[[^\]]*\]/g, '').replace(/<\|[^|]*\|>/g, '').replace(/<\/?[a-z]+>/gi, '').replace(/\s+/g, ' ').trim();
/** Rough speaking-time estimate for placeholders and the duration check, for any script: Korean ≈ 5.2 syllables/s,
 *  Japanese/Chinese ≈ 6 characters/s; words of other scripts by length (an English-length word ≈ 0.38 s, ≈ 2.6 words/s),
 *  scripts written without spaces (Thai, Lao, Khmer, Myanmar) per letter. */
const CJK = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/gu;
const NO_SPACES = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
export function estimateSeconds(say) {
  let pause = 0;
  for (const tag of say.match(/\[[^\]]*\]/g) || []) {
    if (/long-break/i.test(tag)) pause += 0.9;
    else if (/break/i.test(tag)) pause += 0.35;
  }
  const s = stripTags(say).normalize('NFC');
  const count = (re) => (s.match(re) || []).length;
  let words = 0;   // letters with their combining marks (accents, matras, Thai vowels) stay one word; it's / l’heure too
  for (const w of s.replace(CJK, ' ').match(/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu) || []) {
    const n = (w.match(/\p{L}/gu) || []).length;
    if (n) words += NO_SPACES.test(w) ? n * 0.075 : 0.12 + n * 0.055;
  }
  const secs =
    count(/[가-힣]/g) / 5.2 +
    words +
    count(/\p{Nd}/gu) * 0.3 +
    count(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/gu) / 6 +
    count(/[,、，،]/g) * 0.2 +
    count(/[.!?。！？…؟।॥]/g) * 0.35;
  return Math.max(0.6, secs + pause + 0.15);
}

export function wavBuffer(data) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(SR, 24);
  h.writeUInt32LE(SR * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

export function pcmBuffer(bytes, allowWav = false) {
  if (allowWav && bytes.toString('ascii', 0, 4) === 'RIFF') {
    let format, data;
    if (bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Invalid WAV response.');
    for (let offset = 12; offset + 8 <= bytes.length;) {
      const id = bytes.toString('ascii', offset, offset + 4);
      const size = bytes.readUInt32LE(offset + 4);
      const start = offset + 8;
      if (size > bytes.length - start) throw new Error('Truncated WAV response.');
      if (id === 'fmt ') format = bytes.subarray(start, start + size);
      if (id === 'data') data = bytes.subarray(start, start + size);
      offset = start + size + (size & 1);
    }
    if (!format || format.length < 16 || format.readUInt16LE(0) !== 1 || format.readUInt16LE(2) !== 1 ||
        format.readUInt32LE(4) !== SR || format.readUInt16LE(14) !== 16 || !data) {
      throw new Error('Expected mono, 44.1 kHz, 16-bit PCM.');
    }
    bytes = data;
  }
  if (!bytes.length || bytes.length % 2) throw new Error('Empty or incomplete PCM response.');
  return bytes;
}

export function applyReview(pcm, ranges, phrases, id) {
  const sampleCount = pcm.length / 2;
  const fade = Math.round(SR * 0.01);
  const cuts = ranges.map(([from, to]) => {
    if (to > sampleCount / SR + 0.0005) throw new Error(`${id}: a cut extends past the take.`);
    return [Math.round(from * SR), Math.min(sampleCount, Math.round(to * SR))];
  });
  const marks = Object.entries(phrases).map(([label, seconds]) => {
    const onset = Math.round(seconds * SR);
    if (onset >= sampleCount || cuts.some(([from, to]) => onset >= from && onset < to)) {
      throw new Error(`${id}: a phrase onset lies outside the kept audio.`);
    }
    const removed = cuts.reduce((sum, [from, to]) => sum + (to <= onset ? to - from : 0), 0);
    return { label, offsetMs: Math.round((onset - removed) * 1000 / SR) };
  });
  if (!cuts.length) return { pcm, marks };
  const kept = [];
  let cursor = 0;
  for (const [from, to] of [...cuts, [sampleCount, sampleCount]]) {
    if (from > cursor) kept.push([cursor, from]);
    cursor = to;
  }
  if (!kept.length) throw new Error(`${id}: the cuts remove the whole take.`);

  const audio = Buffer.alloc(kept.reduce((sum, [from, to]) => sum + (to - from) * 2, 0));
  let dest = 0;
  for (const [i, [from, to]] of kept.entries()) {
    pcm.copy(audio, dest, from * 2, to * 2);
    if (i) {
      // Adapt the upstream 10 ms crossfade without shortening the kept timeline.
      const previousEnd = kept[i - 1][1];
      const length = Math.min(fade, to - from, from - previousEnd);
      for (let j = 0; j < length; j += 1) {
        const g = (j + 1) / length;
        const a = pcm.readInt16LE((previousEnd + j) * 2);
        const b = pcm.readInt16LE((from + j) * 2);
        audio.writeInt16LE(Math.round(a * (1 - g) + b * g), dest + j * 2);
      }
    }
    dest += (to - from) * 2;
  }
  return { pcm: audio, marks };
}
