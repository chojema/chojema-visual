import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import { readJSON } from './media-edit.mjs';
import { buildTimeline, writeTimeline } from './narration-timeline.mjs';
import { SR, applyReview, estimateSeconds, pcmBuffer, stripTags, wavBuffer } from './narration-audio.mjs';
import { checkFfmpeg, checkSeed, localApp, readReference, synthesizeVoxcpm, voxcpmConfig } from './voxcpm.mjs';

// Fish Audio request and preview/approval workflow adapted from kstost/script-to-motion (90d84ee).
const usage = 'Usage: node fish-narration.mjs PROJECT --out-dir NEW_DIR [--fps 30] [--placeholder | --approved [--only ID,ID | --force]] [--ffmpeg PATH]';
const skillEnv = fileURLToPath(new URL('../.env', import.meta.url));
const hash = (...items) => items.reduce((digest, item) => digest.update(item), createHash('sha256')).digest('hex');
const milliseconds = (s) => Math.round(s * 1000);
const sampleIndex = (ms) => Math.round(ms * SR / 1000);
const duration = (pcm) => Math.ceil(pcm.length * 1000 / (2 * SR));
const takeId = (id) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const object = (v) => v && typeof v === 'object' && !Array.isArray(v);

function setting(root, ...names) {
  for (const name of names) if (process.env[name]?.trim()) return process.env[name].trim();
  const files = new Set();
  for (let dir = root;; dir = dirname(dir)) {
    files.add(join(dir, '.env'));
    if (dir === dirname(dir)) break;
  }
  files.add(skillEnv);
  for (const file of files) {
    if (!existsSync(file)) continue;
    const env = parseEnv(readFileSync(file, 'utf8'));
    for (const name of names) if (env[name]?.trim()) return env[name].trim();
  }
  return '';
}

function configFor(script, voice) {
  const { model = 'drama-3', temperature = 0.7, top_p = 0.7, leadIn = 0.3, gap = 0.25, tail = 1.5 } = script;
  if (!['drama-3', 's2.1-pro', 's2.1-pro-free', 's2-pro', 's1'].includes(model)) {
    throw new Error('Use a supported Fish Audio model ID. The default is drama-3.');
  }
  if (![temperature, top_p].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) {
    throw new Error('temperature and top_p must be between 0 and 1.');
  }
  if (![leadIn, gap, tail].every((n) => Number.isFinite(n) && n >= 0)) throw new Error('leadIn, gap and tail must be nonnegative seconds.');
  if ((script.speed ?? 1) !== 1) throw new Error('Set speed only on an explicitly requested cue.');
  return { model, voice, temperature, top_p, leadInMs: script.leadInMs ?? milliseconds(leadIn), gap, tail };
}

function validateReview(cue) {
  if (cue.cut !== undefined) {
    const { take, ranges } = cue.cut ?? {};
    if (!takeId(take) || !Array.isArray(ranges) || ranges.some((range, i) => {
      if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite)) return true;
      const [from, to] = range;
      return from < 0 || Math.round(to * SR) - Math.round(from * SR) < SR / 100 || (i > 0 && from < ranges[i - 1][1]);
    })) throw new Error(`${cue.id}: cut needs a take ID and ordered, non-overlapping ranges of at least 10 ms.`);
  }
  if (cue.at !== undefined) {
    const { take, phrases } = cue.at ?? {};
    if (!takeId(take) || !object(phrases) || Object.entries(phrases).some(([label, s]) => !label.trim() || !Number.isFinite(s) || s < 0)) {
      throw new Error(`${cue.id}: at needs a take ID and nonnegative phrase times in seconds.`);
    }
  }
}

function draftCues(script, config) {
  if (!Array.isArray(script.cues) || !script.cues.length) throw new Error('Provide a nonempty cues array.');
  return script.cues.map((cue, i) => {
    if (typeof cue?.id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(cue.id) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cue.id)) throw new Error(`Cue ${i + 1} needs a safe file ID.`);
    const say = cue.say ?? cue.text;
    const speed = cue.speed ?? 1;
    if (typeof say !== 'string' || !say.trim() || /<\/?\s*(fast|slow)\b[^>]*>/i.test(say)) {
      throw new Error(`${cue.id}: provide spoken text without fast/slow tags.`);
    }
    const voxcpm = config.model === 'voxcpm2';
    if (voxcpm && speed !== 1) throw new Error(`${cue.id}: VoxCPM has no speed control. Remove speed from this line.`);
    if (speed !== 1 && (cue.speedBy !== 'user' || !Number.isFinite(speed) || speed <= 0)) {
      throw new Error(`${cue.id}: a speed change needs the user's explicit decision.`);
    }
    validateReview(cue);
    const spoken = voxcpm ? stripTags(say) : say;
    if (!spoken) throw new Error(`${cue.id}: no spoken text is left after removing tags.`);
    const gap = cue.gapAfter ?? (i === script.cues.length - 1 ? config.tail : config.gap);
    if (!Number.isFinite(gap) || gap < 0) throw new Error(`${cue.id}: gapAfter must be nonnegative seconds.`);
    return { ...cue, ...(voxcpm && { seed: checkSeed(cue.seed ?? config.seed, cue.id) }), say: spoken, speed,
      text: cue.text ?? stripTags(say), durationMs: cue.durationMs ?? milliseconds(estimateSeconds(spoken)),
      gapAfterMs: cue.gapAfterMs ?? milliseconds(gap) };
  });
}

function requestBody(cue, config) {
  if (config.model === 'voxcpm2') return {
    text: cue.say, reference: config.voice, prompt_text: config.promptText, cfg_value: config.cfg_value,
    do_normalize: false, denoise: false, dit_steps: config.dit_steps, seed: cue.seed,
  };
  return {
    text: cue.say, reference_id: config.voice, format: 'pcm', sample_rate: SR,
    latency: 'normal', temperature: config.temperature, top_p: config.top_p,
    prosody: { speed: cue.speed, volume: 0 },
  };
}

async function synthesize(body, model, apiKey) {
  let response;
  try {
    response = await fetch('https://api.fish.audio/v1/tts', {
      method: 'POST', headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', model },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(180_000),
    });
  } catch {
    throw new Error('Fish Audio did not return a response. Check the account and connection before retrying.');
  }
  if (response.status === 401) throw new Error('Fish Audio returned 401. Check FISH_API_KEY.');
  if (response.status === 402) throw new Error('Fish Audio returned 402. Check API credits.');
  if (!response.ok) throw new Error(`Fish Audio returned HTTP ${response.status}.`);
  const type = response.headers.get('content-type') ?? '';
  if (type && !/^(audio\/|application\/octet-stream\b)/i.test(type)) throw new Error('Fish Audio did not return audio.');
  return pcmBuffer(Buffer.from(await response.arrayBuffer()), true);
}

function cachedTake(cache, request) {
  const pointer = join(cache, `${request}.take`);
  if (!existsSync(pointer)) return null;
  const id = readFileSync(pointer, 'utf8').trim();
  if (!takeId(id)) throw new Error('Invalid take in the local narration cache.');
  const pcm = pcmBuffer(readFileSync(join(cache, `${id}.pcm`)));
  if (hash(request, pcm) !== id) throw new Error('The local narration cache audio failed its integrity check.');
  return { id, pcm };
}

function cacheTake(cache, request, pcm) {
  const id = hash(request, pcm);
  const audio = join(cache, `${id}.pcm`);
  if (!existsSync(audio)) writeFileSync(audio, pcm, { flag: 'wx' });
  const temporary = join(cache, `${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, id, { flag: 'wx' });
    renameSync(temporary, join(cache, `${request}.take`));
  } finally {
    rmSync(temporary, { force: true });
  }
  return { id, pcm };
}

function timeTake(cue, take, silent) {
  const labels = new Set([...(cue.marks ?? []).map(({ label }) => label), ...Object.keys(cue.at?.phrases ?? {})]);
  if (!take) return { cue, pcm: null, state: { id: cue.id, placeholder: !silent, silent } };
  const reviewed = cue.cut?.take === take.id;
  const knownPhrases = cue.at?.take === take.id ? cue.at.phrases : {};
  const { pcm, marks } = applyReview(take.pcm, reviewed ? cue.cut.ranges : [], knownPhrases, cue.id);
  const missingMarks = [...labels].filter((label) => !Object.hasOwn(knownPhrases, label));
  return {
    cue: { ...cue, durationMs: duration(pcm), marks }, pcm,
    state: { id: cue.id, take: take.id, rawDurationMs: duration(take.pcm), reviewed, missingMarks },
  };
}

function writeOutputs(out, timeline, timed, script, ffmpeg, state) {
  const mix = Buffer.alloc(sampleIndex(timeline.totalMs) * 2);
  const audio = join(out, 'audio');
  mkdirSync(out);
  mkdirSync(join(audio, 'cues'), { recursive: true });
  timed.forEach(({ cue, pcm }, i) => {
    const data = pcm ?? Buffer.alloc(sampleIndex(cue.durationMs) * 2);
    if (pcm) pcm.copy(mix, sampleIndex(timeline.cues[i].startMs) * 2);
    writeFileSync(join(audio, 'cues', `${cue.id}.wav`), wavBuffer(data), { flag: 'wx' });
  });
  const wav = join(audio, 'narration.wav');
  const mp3 = join(audio, 'narration.mp3');
  writeFileSync(wav, wavBuffer(mix), { flag: 'wx' });
  const encoded = spawnSync(ffmpeg, ['-v', 'error', '-nostdin', '-n', '-i', wav, '-codec:a', 'libmp3lame', '-b:a', '192k', mp3], { windowsHide: true });
  if (encoded.status !== 0) {
    rmSync(mp3, { force: true });
    console.warn('MP3 encoding unavailable. Use audio/narration.wav.');
  }
  if (timed.some(({ pcm }) => pcm)) timeline.audio = 'audio/narration.wav';
  writeFileSync(join(out, 'script.txt'), timed.map(({ cue }) => cue.text).join('\n') + '\n', { flag: 'wx' });
  writeFileSync(join(out, 'timed-script.json'), JSON.stringify(script, null, 2) + '\n', { flag: 'wx' });
  writeTimeline(join(out, 'timeline.js'), timeline);
  writeFileSync(join(out, 'narration-state.json'), JSON.stringify(state, null, 2) + '\n', { flag: 'wx' });
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    'out-dir': { type: 'string' }, fps: { type: 'string', default: '30' }, approved: { type: 'boolean' },
    placeholder: { type: 'boolean' }, only: { type: 'string' }, force: { type: 'boolean' },
    ffmpeg: { type: 'string', default: 'ffmpeg' }, help: { type: 'boolean' },
  } });
  if (values.help) return console.log(usage);
  if (positionals.length !== 1 || !values['out-dir'] || !/^\d+$/.test(values.fps)) throw new Error(usage);
  if ((values.only !== undefined || values.force) && !values.approved) throw new Error('--only and --force need --approved.');
  if ((values.approved && values.placeholder) || (values.only !== undefined && values.force)) throw new Error(usage);
  const root = resolve(positionals[0]);
  const out = resolve(values['out-dir']);
  if (existsSync(out)) throw new Error('Use a new output directory.');
  if (!existsSync(dirname(out))) throw new Error('Create the output parent directory first.');
  const script = readJSON(join(root, 'script.json'));
  if (!object(script)) throw new Error('script.json must be an object.');
  if (script.narration !== undefined && typeof script.narration !== 'boolean') {
    throw new Error('narration must be true or false.');
  }
  const silent = script.narration === false;
  if (silent && values.approved) throw new Error('Set narration to true before requesting synthesis.');
  const engine = script.engine ?? 'fish';
  if (!['fish', 'voxcpm'].includes(engine)) throw new Error('engine must be "fish" or "voxcpm".');
  const voxcpm = engine === 'voxcpm';
  const reference = voxcpm && !silent
    ? readReference(root, setting(root, 'VOXCPM_REFERENCE_AUDIO'), setting(root, 'VOXCPM_REFERENCE_TEXT')) : null;
  if (voxcpm && values.approved && !reference) {
    throw new Error('Approved VoxCPM synthesis needs VOXCPM_REFERENCE_AUDIO and VOXCPM_REFERENCE_TEXT.');
  }
  const voice = voxcpm ? reference?.sha256 ?? '' : silent ? '' : (script.voice || setting(root, 'FISH_VOICE'));
  const apiKey = values.approved && !voxcpm ? setting(root, 'FISH_API_KEY', 'FISH_AUDIO_API_KEY') : '';
  if ((voice && (typeof voice !== 'string' || !voice.trim())) || (values.approved && !voxcpm && (!voice || !apiKey))) {
    throw new Error('Approved synthesis needs FISH_API_KEY and the chosen Fish Audio voice ID (FISH_VOICE or script.voice).');
  }
  const config = voxcpm
    ? { ...configFor({ ...script, model: undefined, temperature: undefined, top_p: undefined, speed: undefined }, voice),
        ...voxcpmConfig(script), promptText: reference?.text }
    : configFor(script, voice.trim());
  const cues = draftCues(script, config);
  const fps = Number(values.fps);
  const uniqueFiles = new Set(cues.map(({ id }) => id.toLowerCase()));
  if (uniqueFiles.size !== cues.length) throw new Error('Cue IDs must be unique, including their lowercase forms.');
  buildTimeline({ leadInMs: config.leadInMs, cues }, fps);
  const only = values.only === undefined ? null : new Set(values.only.split(',').map((id) => id.trim()));
  if (only && [...only].some((id) => !cues.some((cue) => cue.id === id))) throw new Error('--only contains an unknown cue ID.');
  let synthesizeCue = (body) => synthesize(body, config.model, apiKey);
  if (voxcpm && values.approved) {
    const origin = localApp(setting(root, 'VOXCPM_URL') || 'http://127.0.0.1:8808');
    checkFfmpeg(values.ffmpeg);
    synthesizeCue = (body) => synthesizeVoxcpm(body, reference, origin, values.ffmpeg);
  }

  const cache = join(root, '.tts-cache');
  const lockPath = join(cache, 'run.lock');
  let lock;
  try {
    if (values.approved) {
      mkdirSync(cache, { recursive: true });
      lock = openSync(lockPath, 'wx');
    }
    const timed = [];
    let generated = 0;
    for (const cue of cues) {
      const body = requestBody(cue, config);
      const request = hash(JSON.stringify([cue.id, config.model, body]));
      let take = voice ? cachedTake(cache, request) : null;
      if (values.approved && (values.force || (only ? only.has(cue.id) : !take))) {
        take = cacheTake(cache, request, await synthesizeCue(body));
        generated += 1;
        console.log(`${cue.id}: ${duration(take.pcm)} ms recorded.`);
      }
      timed.push(timeTake(cue, take, silent));
    }
    const timedScript = { leadInMs: config.leadInMs, cues: timed.map(({ cue: { id, text, durationMs, gapAfterMs, marks } }) =>
      ({ id, text, durationMs, gapAfterMs, marks })) };
    const timeline = buildTimeline(timedScript, fps);
    const ready = timed.every(({ state }) => state.silent || (state.reviewed && !state.missingMarks.length));
    const state = { fps, totalFrames: timeline.totalFrames, totalMs: timeline.totalMs, generated, ready, model: config.model,
      cues: timed.map(({ state: info }) => info) };
    writeOutputs(out, timeline, timed, timedScript, values.ffmpeg, state);
    console.log(JSON.stringify({ output: out, fps, totalFrames: timeline.totalFrames, generated, ready }));
  } finally {
    if (lock !== undefined) {
      closeSync(lock);
      rmSync(lockPath);
    }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
