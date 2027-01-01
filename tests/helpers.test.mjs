import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const run = (script, args) => spawnSync(process.execPath, [join(root, 'scripts', script), ...args], { encoding: 'utf8', windowsHide: true });
function workspace(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'chojema-visual-test-')));
  t.after(() => {
    assert.ok(dir.startsWith(realpathSync(tmpdir()) + sep));
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
const json = (path, data) => writeFileSync(path, JSON.stringify(data));
const readJSON = (path) => JSON.parse(readFileSync(path, 'utf8'));
test('motion guide shares cue timing, keeps text out of C++ and protects output', t => {
  const dir = workspace(t);
  const input = join(dir, 'plan.json'), out = join(dir, 'take');
  const plan = readJSON(join(root, 'assets/motion-guide.json'));
  plan.subject = '</script> sample';
  json(input, plan);
  const args = [input, out, '--cpp', '--narration', join(root, 'assets/narration-demo.json')];
  const result = run('motion-guide.mjs', args);
  assert.equal(result.status, 0, result.stderr);
  const cuts = readJSON(join(out, 'shots.json'));
  assert.deepEqual(cuts.shots.map(s => [s.first, s.frames]), [[0,41],[41,53]]);
  assert.equal(cuts.totalFrames, 94);
  const film = readFileSync(join(out, 'films/preview/film.cpp'), 'utf8');
  assert.match(film, /"Shot-2",53,stage/);
  assert.ok(!film.includes(plan.subject));
  assert.match(readFileSync(join(out, 'prompt.txt'), 'utf8'), /1\.708/);
  assert.notEqual(run('motion-guide.mjs', args).status, 0);
  assert.match(run('motion-guide.mjs', ['--help']).stdout, /^Usage: node motion-guide\.mjs/);
  const web = join(dir, 'web');
  assert.match(run('motion-guide.mjs', [input, web, '--three', join(dir, 'missing/build')]).stderr, /Missing three\.js file/);
  assert.ok(!existsSync(web));
  plan.shots.pop();
  json(input, plan);
  assert.match(run('motion-guide.mjs', args).stderr, /one shot per narration cue/);
  plan.shots[0].camera = plan.shots[0].target;
  json(input, plan);
  assert.match(run('motion-guide.mjs', [input, out]).stderr, /Degenerate camera/);
});

const transcript = { audio_duration_secs: 8, words: [
  { text: '안녕하세요.', start: 1, end: 2 },
  { text: '시작합니다.', start: 4, end: 5 },
] };
function fixture(t) {
  const dir = workspace(t);
  const input = join(dir, 'source.json');
  const cuts = join(dir, 'cuts.json');
  json(input, transcript);
  json(cuts, { cuts: [{ start: 2, end: 3 }, { start: 2.5, end: 4 }] });
  return { dir, input, cuts };
}

test('beat grid covers the full requested frame range', () => {
  const result = run('beatgrid.mjs', ['--bpm', '120', '--fps', '30', '--length', '8', '--chapters', '도입:4,변형:8,마무리:rest']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /180-240/);
  assert.match(result.stdout, /total 8\.00s = 240 frames/);
});

test('beat grid rejects infinite, negative, incomplete and nonfinal rest ranges', () => {
  for (const args of [
    ['--bpm', 'Infinity', '--chapters', 'A:rest'],
    ['--bpm', '-120', '--chapters', 'A:rest'],
    ['--bpm', '120', '--length', '2', '--chapters', 'A:8'],
    ['--bpm', '120', '--length', '2', '--chapters', 'A:1'],
    ['--bpm', '120', '--length', '2', '--chapters', 'A:rest,B:1'],
    ['--bpm', '120', '--length', '2', '--chapters', 'A:0,B:rest'],
  ]) assert.notEqual(run('beatgrid.mjs', args).status, 0, args.join(' '));
});

test('a longer narration take shifts downstream captions and emphasis without changing the text', (t) => {
  const dir = workspace(t);
  const input = join(dir, 'script.json');
  const script = readJSON(join(root, 'assets/narration-demo.json'));
  script.cues[1].say = '읽는 법만 기록';
  script.cues[0].durationMs = 1501;
  const generate = (file) => {
    const output = join(dir, file);
    json(input, script);
    const result = run('narration-timeline.mjs', [input, '--out', output]);
    assert.equal(result.status, 0, result.stderr);
    const data = readFileSync(output, 'utf8');
    assert.match(data, /^window\.narrationTimeline = /);
    return JSON.parse(data.slice(data.indexOf('{'), data.lastIndexOf('}') + 1));
  };

  const original = generate('original.js');
  assert.equal(original.totalFrames, 118);
  assert.equal(original.cues[0].endFrame, 46);
  assert.deepEqual(original.cues[1], {
    id: 'energy', text: '빛 에너지로 당을 만들어요.', startMs: 1701, endMs: 3501,
    startFrame: 52, endFrame: 106, marks: [{ label: '당', timeMs: 2701, frame: 82 }],
  });

  script.cues[0].durationMs += 300;
  const revised = generate('revised.js');
  assert.equal(revised.totalFrames, 127);
  assert.equal(revised.cues[1].text, original.cues[1].text);
  assert.equal(revised.cues[1].startFrame, 61);
  assert.deepEqual(revised.cues[1].marks, [{ label: '당', timeMs: 3001, frame: 91 }]);
});

test('narration timeline rejects invalid cues before writing and protects an existing output', (t) => {
  const dir = workspace(t);
  const input = join(dir, 'script.json');
  const output = join(dir, 'timeline.js');
  const cue = { id: 'a', text: '빛', durationMs: 1000 };
  for (const cues of [[cue, cue], [{ ...cue, durationMs: 0 }], [{ ...cue, gapAfterMs: -1 }],
    [{ ...cue, marks: [{ label: '빛', offsetMs: 1000 }] }],
    [{ ...cue, marks: [{ label: '빛', offsetMs: 999 }] }]]) {
    json(input, { cues });
    assert.notEqual(run('narration-timeline.mjs', [input, '--out', output]).status, 0);
    assert.ok(!existsSync(output));
  }
  json(input, { cues: [cue] });
  writeFileSync(output, 'previous timeline');
  assert.notEqual(run('narration-timeline.mjs', [input, '--out', output]).status, 0);
  assert.equal(readFileSync(output, 'utf8'), 'previous timeline');
});

function fishFixture(t) {
  const dir = workspace(t);
  const script = {
    leadIn: 0.2, gap: 0.1, tail: 0.4, cues: [
      { id: 'c01', text: '수치는 5개입니다.', say: '수치는 다섯 개입니다.', durationMs: 1000, marks: [{ label: '5개', offsetMs: 400 }] },
      { id: 'c02', text: '계속 진행합니다.', durationMs: 1000, marks: [{ label: '계속', offsetMs: 200 }] },
    ],
  };
  const save = () => json(join(dir, 'script.json'), script);
  save();
  writeFileSync(join(dir, '.env'), 'FISH_API_KEY=test-secret\nFISH_VOICE=voice-fixture\n');
  const mock = join(dir, 'fetch.mjs');
  writeFileSync(mock, `import assert from 'node:assert/strict';
    import { appendFileSync } from 'node:fs';
    globalThis.fetch = async (url, options) => {
      assert.equal(url, 'https://api.fish.audio/v1/tts');
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer test-secret');
      assert.equal(options.headers.model, 'drama-3');
      const body = JSON.parse(options.body);
      assert.equal(body.reference_id, 'voice-fixture');
      assert.equal(body.format, 'pcm');
      assert.equal(body.sample_rate, 44100);
      assert.deepEqual(body.prosody, { speed: 1, volume: 0 });
      appendFileSync(${JSON.stringify(join(dir, 'calls.txt'))}, body.text + '\\n');
      if (process.env.CHOJEMA_TEST_FISH === 'fail' && body.text.startsWith('계속')) {
        return new Response('private response content', { status: 402 });
      }
      const seconds = body.text.startsWith('수치는') ? (process.env.CHOJEMA_TEST_FISH === 'retake' ? 2 : 1.5) : 1;
      return new Response(Buffer.alloc(44100 * seconds * 2, 16), { headers: { 'Content-Type': 'application/octet-stream' } });
    };`);
  const command = (output, args = [], mode = '') => spawnSync(process.execPath, [
    '--import', pathToFileURL(mock).href,
    join(root, 'scripts/fish-narration.mjs'), dir, '--out-dir', join(dir, output), '--ffmpeg', join(dir, 'missing-ffmpeg'), ...args,
  ], { encoding: 'utf8', windowsHide: true, env: { ...process.env, FISH_API_KEY: '', FISH_AUDIO_API_KEY: '', FISH_VOICE: '', CHOJEMA_TEST_FISH: mode } });
  const execute = (output, args, mode) => {
    const result = command(output, args, mode);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /test-secret/);
    return readJSON(join(dir, output, 'narration-state.json'));
  };
  const calls = () => {
    const path = join(dir, 'calls.txt');
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : [];
  };
  return { dir, script, save, command, execute, calls };
}

test('Fish Audio sends only approved lines, caches takes and retimes reviewed audio', (t) => {
  const { dir, script, save, command, execute, calls } = fishFixture(t);
  script.narration = 'false';
  save();
  assert.notEqual(command('invalid', ['--approved']).status, 0);
  delete script.narration;
  save();
  const draft = execute('draft');
  assert.deepEqual(calls(), []);
  assert.ok(draft.cues.every(({ placeholder }) => placeholder));
  assert.ok(readFileSync(join(dir, 'draft/audio/narration.wav')).subarray(44).every((sample) => sample === 0));
  assert.notEqual(command('forbidden', ['--only', 'c01']).status, 0);
  const recorded = execute('recorded', ['--approved']);
  assert.equal(recorded.ready, false);
  assert.deepEqual(calls(), script.cues.map(({ say, text }) => say ?? text));
  assert.equal(recorded.cues[0].rawDurationMs, 1500);
  assert.equal(readFileSync(join(dir, 'recorded/script.txt'), 'utf8'), '수치는 5개입니다.\n계속 진행합니다.\n');

  for (const [index, cue] of script.cues.entries()) {
    const take = recorded.cues[index].take;
    cue.cut = { take, ranges: index === 0 ? [[0, 0.1], [0.4, 0.5]] : [] };
    cue.at = { take, phrases: index === 0 ? { '5개': 0.7 } : { 계속: 0.2 } };
  }
  save();
  const reviewed = execute('reviewed');
  assert.equal(reviewed.ready, true);
  assert.equal(reviewed.generated, 0);
  assert.equal(calls().length, 2);
  const timed = readJSON(join(dir, 'reviewed/timed-script.json'));
  assert.equal(timed.leadInMs, 200);
  assert.equal(timed.cues[0].durationMs, 1300);
  assert.deepEqual(timed.cues[0].marks, [{ label: '5개', offsetMs: 500 }]);
  const wav = readFileSync(join(dir, 'reviewed/audio/narration.wav'));
  assert.equal(wav.readUInt32LE(40), Math.round(reviewed.totalMs * 44.1) * 2);
  assert.equal(wav[44 + 200 * 44.1 * 2], 16);

  const retake = execute('retake', ['--approved', '--only', 'c01'], 'retake');
  assert.equal(calls().length, 3);
  assert.notEqual(retake.cues[0].take, reviewed.cues[0].take);
  assert.deepEqual(retake.cues[0].missingMarks, ['5개']);
  assert.equal(retake.cues[1].take, reviewed.cues[1].take);
  assert.equal(retake.ready, false);
  assert.notEqual(command('reviewed', ['--approved', '--force']).status, 0);
  assert.equal(calls().length, 3);
});

test('Fish Audio retains completed takes when a later request fails', (t) => {
  const { dir, command, execute, calls } = fishFixture(t);
  const failed = command('failed', ['--approved'], 'fail');
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /402/);
  assert.doesNotMatch(failed.stderr, /test-secret|private response content/);
  assert.ok(!existsSync(join(dir, 'failed')));
  const resumed = execute('resumed', ['--approved']);
  assert.equal(resumed.generated, 1);
  assert.equal(calls().filter((line) => line.startsWith('수치는')).length, 1);
  assert.equal(calls().filter((line) => line.startsWith('계속')).length, 2);
});

function voxcpmFixture(t) {
  const dir = workspace(t);
  const script = {
    engine: 'voxcpm', cues: [
      { id: 'c01', text: '수치는 5개입니다.', say: '[차분하게] 수치는 다섯 개입니다.', marks: [{ label: '5개', offsetMs: 400 }] },
      { id: 'c02', text: '계속 진행합니다.' },
    ],
  };
  const save = () => json(join(dir, 'script.json'), script);
  save();
  writeFileSync(join(dir, 'ref.wav'), 'reference-audio');
  writeFileSync(join(dir, 'ref.txt'), '참조 대본입니다.\n');
  writeFileSync(join(dir, '.env'), 'VOXCPM_REFERENCE_AUDIO=ref.wav\nVOXCPM_REFERENCE_TEXT=ref.txt\n');
  const mock = join(dir, 'fetch.mjs');
  writeFileSync(mock, `import assert from 'node:assert/strict';
    import { appendFileSync, readFileSync } from 'node:fs';
    const api = 'http://127.0.0.1:8808/gradio_api';
    const served = 'C:\\\\Temp\\\\audio #1.wav';
    let text;
    globalThis.fetch = async (url, options) => {
      appendFileSync(${JSON.stringify(join(dir, 'requests.txt'))}, url + '\\n');
      assert.equal(options.redirect, 'error');
      if (process.env.CHOJEMA_TEST_VOXCPM === 'down') throw new TypeError('fetch failed');
      if (url === api + '/upload') {
        const file = options.body.get('files');
        assert.equal(file.name, 'reference.wav');
        assert.equal(await file.text(), readFileSync(${JSON.stringify(join(dir, 'ref.wav'))}, 'utf8'));
        return Response.json(['uploaded.wav']);
      }
      if (url === api + '/call/generate') {
        const { data } = JSON.parse(options.body);
        text = data[0];
        appendFileSync(${JSON.stringify(join(dir, 'calls.txt'))}, JSON.stringify(data) + '\\n');
        return Response.json({ event_id: 'job' });
      }
      if (url === api + '/call/generate/job') {
        return new Response(process.env.CHOJEMA_TEST_VOXCPM === 'fail' && text.startsWith('계속')
          ? 'event: error\\ndata: null\\n\\n'
          : 'event: heartbeat\\ndata: null\\n\\nevent: complete\\ndata: ' + JSON.stringify([{ path: served }, 42]) + '\\n\\n');
      }
      assert.equal(url, api + '/file=' + encodeURIComponent(served));
      const wav = Buffer.alloc(44 + 48000 * 2, 16);
      wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28);
      wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
      return new Response(wav);
    };`);
  const command = (output, args = [], mode = '', env = {}) => spawnSync(process.execPath, [
    '--import', pathToFileURL(mock).href, join(root, 'scripts/fish-narration.mjs'), dir, '--out-dir', join(dir, output), ...args,
  ], { encoding: 'utf8', windowsHide: true, env: { ...process.env, VOXCPM_URL: '', VOXCPM_REFERENCE_AUDIO: '', VOXCPM_REFERENCE_TEXT: '',
    CHOJEMA_TEST_VOXCPM: mode, ...env } });
  const execute = (output, args, mode) => {
    const result = command(output, args, mode);
    assert.equal(result.status, 0, result.stderr);
    return readJSON(join(dir, output, 'narration-state.json'));
  };
  const lines = (file) => existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8').trim().split('\n') : [];
  return { dir, script, save, command, execute, requests: () => lines('requests.txt'), calls: () => lines('calls.txt').map((line) => JSON.parse(line)) };
}
const noFfmpeg = () => spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status !== 0;

test('VoxCPM sends only approved lines and keys its cache on the reference and settings', (t) => {
  if (noFfmpeg()) return t.skip('FFmpeg is not installed');
  const { dir, script, save, execute, requests, calls } = voxcpmFixture(t);
  assert.ok(execute('draft').cues.every(({ placeholder }) => placeholder));
  assert.deepEqual(requests(), []);

  const recorded = execute('recorded', ['--approved']);
  assert.equal(recorded.generated, 2);
  assert.equal(recorded.model, 'voxcpm2');
  assert.deepEqual(recorded.cues.map(({ rawDurationMs }) => rawDurationMs), [1000, 1000]);
  const upload = { path: 'uploaded.wav', meta: { _type: 'gradio.FileData' } };
  assert.deepEqual(calls(), ['수치는 다섯 개입니다.', '계속 진행합니다.'].map((text) =>
    [text, '', upload, true, '참조 대본입니다.', 2, false, false, 10, 42]));
  assert.equal(readFileSync(join(dir, 'recorded/script.txt'), 'utf8'), '수치는 5개입니다.\n계속 진행합니다.\n');

  const sent = requests().length;
  assert.equal(execute('cached', ['--approved']).generated, 0);
  for (const [index, cue] of script.cues.entries()) {
    const { take } = recorded.cues[index];
    cue.cut = { take, ranges: index === 0 ? [[0, 0.1]] : [] };
    cue.at = { take, phrases: index === 0 ? { '5개': 0.6 } : {} };
  }
  save();
  const reviewed = execute('reviewed');
  assert.equal(reviewed.ready, true);
  assert.deepEqual(readJSON(join(dir, 'reviewed/timed-script.json')).cues[0].marks, [{ label: '5개', offsetMs: 500 }]);
  assert.equal(requests().length, sent);
  assert.equal(execute('only', ['--approved', '--only', 'c02']).generated, 1);
  assert.equal(execute('force', ['--approved', '--force']).generated, 2);

  script.cues[1].seed = 7;
  save();
  assert.equal(execute('cue-seed', ['--approved']).generated, 1);
  assert.equal(calls().at(-1).at(-1), 7);
  const changes = [
    () => { script.seed = 43; }, () => { script.cfg_value = 2.5; }, () => { script.dit_steps = 12; },
    () => writeFileSync(join(dir, 'ref.wav'), 'another-voice'), () => writeFileSync(join(dir, 'ref.txt'), '다른 대본입니다.'),
  ];
  for (const [i, change] of changes.entries()) {
    change();
    save();
    const state = execute(`change-${i}`, ['--approved']);
    assert.equal(state.generated, i === 0 ? 1 : 2);   // c02 keeps its own seed
  }
});

test('VoxCPM retains completed takes when a later line fails or the app is not running', (t) => {
  if (noFfmpeg()) return t.skip('FFmpeg is not installed');
  const { dir, command, execute, calls, requests } = voxcpmFixture(t);
  const down = command('down', ['--approved'], 'down');
  assert.notEqual(down.status, 0);
  assert.match(down.stderr, /VoxCPM app did not respond/);
  assert.equal(requests().length, 1);
  const failed = command('failed', ['--approved'], 'fail');
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /VoxCPM could not generate/);
  assert.ok(!existsSync(join(dir, 'down')) && !existsSync(join(dir, 'failed')));
  assert.ok(requests().every((url) => url.startsWith('http://127.0.0.1:8808/')));
  assert.equal(execute('resumed', ['--approved']).generated, 1);
  assert.equal(calls().filter(([text]) => text.startsWith('수치는')).length, 1);
});

test('VoxCPM rejects speed, remote addresses and missing settings before any request', (t) => {
  const { dir, script, save, command, requests } = voxcpmFixture(t);
  const rejects = (pattern, args = ['--approved'], env = {}) => {
    const result = command('rejected', args, '', env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, pattern);
  };
  for (const url of ['http://192.168.0.10:8808', 'http://127.0.0.1.example.com:8808', 'http://127.0.0.1@example.com', 'https://example.com', 'nonsense']) {
    rejects(/VOXCPM_URL/, undefined, { VOXCPM_URL: url });
  }
  rejects(/needs FFmpeg/, ['--approved', '--ffmpeg', join(dir, 'missing-ffmpeg')]);
  rejects(/VOXCPM_REFERENCE_AUDIO/, undefined, { VOXCPM_REFERENCE_AUDIO: join(dir, 'missing.wav') });
  const change = (target, values, pattern) => {
    const previous = { ...target };
    Object.assign(target, values);
    save();
    rejects(pattern, []);
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, previous);
  };
  change(script, { speed: 1.1 }, /no speed control/);
  change(script.cues[0], { speed: 0.9 }, /c01: VoxCPM has no speed control/);
  change(script.cues[0], { speed: 0.9, speedBy: 'user' }, /c01: VoxCPM has no speed control/);
  change(script.cues[0], { say: '[차분하게]' }, /no spoken text/);
  change(script.cues[0], { seed: -1 }, /seed/);
  change(script, { cfg_value: 4 }, /cfg_value/);
  change(script, { dit_steps: 0 }, /dit_steps/);
  change(script, { engine: 'voxcmp' }, /engine/);
  save();
  writeFileSync(join(dir, 'ref.txt'), ' \n');
  rejects(/must not be empty/);
  writeFileSync(join(dir, '.env'), '');
  rejects(/needs VOXCPM_REFERENCE_AUDIO/);
  assert.deepEqual(requests(), []);
  assert.ok(!existsSync(join(dir, 'rejected')));
});

test('overlapping cuts merge once and the surviving words are retimed', (t) => {
  const { dir, input, cuts } = fixture(t);
  const result = run('apply-cuts.mjs', [input, '--cuts', cuts, '--out-dir', join(dir, 'edit')]);
  assert.equal(result.status, 0, result.stderr);
  const edl = readJSON(join(dir, 'edit/source.mistakes-edl.json'));
  const output = readJSON(join(dir, 'edit/source.mistakes-transcript.json'));
  assert.equal(edl.removed, 2);
  assert.equal(edl.edited_duration, 6);
  assert.equal(edl.delete_ranges.length, 1);
  assert.deepEqual(output.words.map(w => [w.text, w.start, w.end]), [
    ['안녕하세요.', 1, 2], ['시작합니다.', 2, 3],
  ]);
  assert.deepEqual(readJSON(input), transcript);
});

test('empty cuts preserve the timeline', (t) => {
  const { dir, input, cuts } = fixture(t);
  json(cuts, { cuts: [] });
  const result = run('apply-cuts.mjs', [input, '--cuts', cuts, '--out-dir', join(dir, 'edit')]);
  assert.equal(result.status, 0, result.stderr);
  const output = readJSON(join(dir, 'edit/source.mistakes-transcript.json'));
  assert.equal(output.audio_duration_secs, 8);
  assert.deepEqual(output.words.map(w => [w.start, w.end]), [[1, 2], [4, 5]]);
});

test('silence trimming preserves all spoken words and shortens only the gaps', (t) => {
  const { dir, input } = fixture(t);
  const result = run('cut-silences.mjs', [input, '--out-dir', join(dir, 'edit')]);
  assert.equal(result.status, 0, result.stderr);
  const output = readJSON(join(dir, 'edit/source.silence-transcript.json'));
  assert.equal(output.audio_duration_secs, 2.76);
  assert.deepEqual(output.words.map(w => [w.text, w.start, w.end]), [
    ['안녕하세요.', 0.22, 1.22], ['시작합니다.', 1.42, 2.42],
  ]);
  assert.deepEqual(readJSON(input), transcript);
});

test('invalid transcript times and padding fail before writing outputs', (t) => {
  const { dir, input, cuts } = fixture(t);
  for (const script of ['cut-silences.mjs', 'apply-cuts.mjs']) {
    for (const words of [
      [{ text: 'bad', start: -1, end: 2 }],
      [{ text: 'bad', start: 2, end: 1 }],
      [{ text: 'bad', start: '1', end: 2 }],
      [{ text: 'bad', start: 1, end: 9 }],
      [{ text: 'a', start: 1, end: 3 }, { text: 'b', start: 2, end: 4 }],
    ]) {
      json(input, { audio_duration_secs: 8, words });
      const outDir = join(dir, 'invalid');
      const args = [input, '--out-dir', outDir, ...(script === 'apply-cuts.mjs' ? ['--cuts', cuts] : [])];
      assert.notEqual(run(script, args).status, 0);
      assert.equal(existsSync(outDir), false);
    }
  }
  json(input, transcript);
  assert.notEqual(run('cut-silences.mjs', [input, '--head-pad', '-1']).status, 0);
  assert.notEqual(run('cut-silences.mjs', [input, '--tail-pad', 'NaN']).status, 0);
});

test('a silence edit feeds the next cut without changing its time basis', (t) => {
  const { dir, input, cuts } = fixture(t);
  const silenceDirectory = join(dir, 'silence');
  assert.equal(run('cut-silences.mjs', [input, '--out-dir', silenceDirectory]).status, 0);
  const current = join(silenceDirectory, 'source.silence-transcript.json');
  json(cuts, [{ start: 1.22, end: 1.42 }]);
  const result = run('apply-cuts.mjs', [current, '--cuts', cuts, '--out-dir', join(dir, 'final')]);
  assert.equal(result.status, 0, result.stderr);
  const output = readJSON(join(dir, 'final/source.mistakes-transcript.json'));
  assert.equal(output.audio_duration_secs, 2.56);
  assert.deepEqual(output.words.map(word => [word.start, word.end]), [[0.22, 1.22], [1.22, 2.22]]);
});

test('missing CLI values and apply without a video do not create files', (t) => {
  const { dir, input, cuts } = fixture(t);
  for (const script of ['cut-silences.mjs', 'apply-cuts.mjs']) {
    const extras = script === 'apply-cuts.mjs' ? ['--cuts', cuts] : [];
    const destination = join(dir, 'invalid');
    assert.notEqual(run(script, [input, ...extras, '--out-dir', destination, '--video']).status, 0);
    assert.notEqual(run(script, [input, ...extras, '--out-dir', destination, '--apply']).status, 0);
    assert.equal(existsSync(destination), false);
  }
});

test('invalid, out-of-bounds and total-deletion cuts fail before output', (t) => {
  const { dir, input, cuts } = fixture(t);
  for (const range of [{ start: -1, end: 1 }, { start: 3, end: 2 }, { start: 0, end: 9 }, { start: 0, end: 8 }]) {
    json(cuts, { cuts: [range] });
    const outDir = join(dir, 'invalid');
    assert.notEqual(run('apply-cuts.mjs', [input, '--cuts', cuts, '--out-dir', outDir]).status, 0);
    assert.equal(existsSync(outDir), false);
  }
});

test('existing video and metadata are protected in both editors', (t) => {
  const { dir, input, cuts } = fixture(t);
  const video = join(dir, 'source.mp4');
  writeFileSync(video, 'source sentinel');
  for (const script of ['cut-silences.mjs', 'apply-cuts.mjs']) {
    const extras = script === 'apply-cuts.mjs' ? ['--cuts', cuts] : [];
    const outDir = join(dir, script);
    assert.notEqual(run(script, [input, ...extras, '--video', video, '--output', video, '--out-dir', outDir]).status, 0);
    assert.equal(readFileSync(video, 'utf8'), 'source sentinel');
    assert.equal(existsSync(outDir), false);
    assert.equal(run(script, [input, ...extras, '--out-dir', outDir]).status, 0);
    const output = join(outDir, script === 'cut-silences.mjs' ? 'source.silence-transcript.json' : 'source.mistakes-transcript.json');
    const before = readFileSync(output);
    assert.notEqual(run(script, [input, ...extras, '--out-dir', outDir]).status, 0);
    assert.deepEqual(readFileSync(output), before);
  }
});

test('both editors render synthetic audio/video cuts when FFmpeg is installed', (t) => {
  if (spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status !== 0) return t.skip('FFmpeg unavailable');
  const { dir, input, cuts } = fixture(t);
  const video = join(dir, 'source.mp4');
  const generated = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-n', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=8', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video], { encoding: 'utf8', windowsHide: true });
  assert.equal(generated.status, 0, generated.stderr);
  for (const [script, duration] of [['cut-silences.mjs', 2.76], ['apply-cuts.mjs', 6]]) {
    const output = join(dir, `${script}.mp4`);
    const result = run(script, [input, ...(script === 'apply-cuts.mjs' ? ['--cuts', cuts] : []), '--video', video, '--output', output, '--out-dir', join(dir, script), '--apply']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).video.rendered, true);
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', output], { encoding: 'utf8', windowsHide: true });
    assert.equal(probe.status, 0, probe.stderr);
    const info = JSON.parse(probe.stdout);
    assert.ok(Math.abs(Number(info.format.duration) - duration) <= 0.1);
    assert.deepEqual(info.streams.map(stream => stream.codec_type).sort(), ['audio', 'video']);
  }
});

test('whisper outputs from FFmpeg, whisper.cpp and segment JSON become a valid transcript', (t) => {
  const dir = workspace(t);
  const sources = {
    'ffmpeg.jsonl': '{"start":0,"end":1560,"text":" Hello."}\n{"start":2971,"end":5951,"text":"Next part"}\n{"start":5943,"end":9000,"text":"ends"}\n',
    'cpp.json': JSON.stringify({ transcription: [{ offsets: { from: 0, to: 1560 }, text: ' Hello.' }, { offsets: { from: 2971, to: 5951 }, text: 'Next part' }] }),
    'segments.json': JSON.stringify({ segments: [{ start: 0, end: 2, text: 'Hi there', words: [{ word: ' Hi', start: 0, end: 0.5 }, { word: ' there', start: 0.6, end: 1 }] }, { start: 3, end: 4, text: 'later' }] }),
  };
  for (const [name, content] of Object.entries(sources)) {
    writeFileSync(join(dir, name), content);
    const out = join(dir, name + '.transcript.json');
    const result = run('whisper-transcript.mjs', [join(dir, name), '--duration', '8', '--out', out]);
    assert.equal(result.status, 0, result.stderr);
    const { words, audio_duration_secs } = readJSON(out);
    assert.equal(audio_duration_secs, 8);
    assert.equal(words[0].text, words[0].text.trim());
    for (let i = 0; i < words.length; i++) {
      assert.ok(words[i].start < words[i].end && words[i].end <= 8);
      if (i) assert.ok(words[i].start >= words[i - 1].end, 'entries must not overlap');
    }
    assert.equal(run('cut-silences.mjs', [out, '--out-dir', join(dir, name + '-plan')]).status, 0);
  }
  assert.equal(readJSON(join(dir, 'segments.json.transcript.json')).words.length, 3, 'word timings are preferred over segments');
  assert.notEqual(run('whisper-transcript.mjs', [join(dir, 'cpp.json'), '--duration', '8', '--out', join(dir, 'cpp.json.transcript.json')]).status, 0, 'existing output is protected');
  assert.notEqual(run('whisper-transcript.mjs', [join(dir, 'cpp.json'), '--out', join(dir, 'x.json')]).status, 0, 'duration is required');
});

test('HTML renderer rejects bad arguments before creating output', (t) => {
  const dir = workspace(t);
  const out = join(dir, 'out.mp4');
  for (const args of [
    [join(root, 'assets/demo.html'), out],
    [join(root, 'assets/demo.html'), out, '--width', '481', '--height', '270', '--fps', '30', '--frames', '1'],
    [join(root, 'assets/demo.html'), join(dir, 'out.mov'), '--width', '480', '--height', '270', '--fps', '30', '--frames', '1'],
    [join(root, 'assets/demo.html'), out, '--width', '480', '--height', '270', '--fps', '30', '--frames', '1', '--scale', '2'],
    [join(root, 'assets/demo.html'), join(dir, 'out.png'), '--width', '480', '--height', '270', '--frames', '1'],
    [join(root, 'assets/demo.html'), join(dir, 'out.png'), '--width', '480', '--height', '270', '--scale', '0'],
  ]) assert.notEqual(run('render-html.mjs', args).status, 0, args.join(' '));
  assert.deepEqual(readdirSync(dir), []);
});

test('HTML renderer writes a scaled still and keeps transparency when CHOJEMA_PLAYWRIGHT is set', (t) => {
  if (!process.env.CHOJEMA_PLAYWRIGHT) return t.skip('Set CHOJEMA_PLAYWRIGHT (and optionally CHOJEMA_BROWSER) to run');
  const dir = workspace(t);
  const input = join(dir, 'still.html');
  writeFileSync(input, '<!doctype html><style>html,body{margin:0}div{width:20px;height:20px;background:#f00}</style><div></div>');
  const browser = process.env.CHOJEMA_BROWSER ? ['--browser', process.env.CHOJEMA_BROWSER] : [];
  const render = (name, args) => run('render-html.mjs', [input, join(dir, name), '--playwright', process.env.CHOJEMA_PLAYWRIGHT, ...browser, '--width', '41', '--height', '30', '--ffmpeg', 'no-such-ffmpeg', ...args]);
  const pixels = (name) => spawnSync('ffmpeg', ['-v', 'error', '-i', join(dir, name), '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:']).stdout;
  for (const [name, args, scale, corner] of [['opaque.png', [], 2, [255, 255, 255, 255]], ['clear.png', ['--scale', '3', '--transparent'], 3, [0, 0, 0, 0]]]) {
    const result = render(name, args);
    assert.equal(result.status, 0, result.stderr);
    const png = readFileSync(join(dir, name));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [41 * scale, 30 * scale]);
    const data = pixels(name);
    assert.deepEqual([...data.subarray(0, 4)], [255, 0, 0, 255]);
    assert.deepEqual([...data.subarray(-4)], corner);
  }
  const before = readFileSync(join(dir, 'opaque.png'));
  assert.notEqual(render('opaque.png', []).status, 0, 'an existing PNG must not be overwritten');
  assert.deepEqual(readFileSync(join(dir, 'opaque.png')), before);
  writeFileSync(input, '<!doctype html><img src="missing.png">');
  assert.notEqual(render('missing-image.png', []).status, 0, 'a missing image must fail');
  assert.deepEqual(readdirSync(dir).sort(), ['clear.png', 'opaque.png', 'still.html']);
});

test('HTML renderer outputs the requested frames when CHOJEMA_PLAYWRIGHT is set', (t) => {
  if (!process.env.CHOJEMA_PLAYWRIGHT) return t.skip('Set CHOJEMA_PLAYWRIGHT (and optionally CHOJEMA_BROWSER) to run');
  const dir = workspace(t);
  const out = join(dir, 'demo.mp4');
  const browser = process.env.CHOJEMA_BROWSER ? ['--browser', process.env.CHOJEMA_BROWSER] : [];
  const result = run('render-html.mjs', [join(root, 'assets/demo.html'), out, '--playwright', process.env.CHOJEMA_PLAYWRIGHT, ...browser, '--width', '320', '--height', '180', '--fps', '30', '--frames', '6']);
  assert.equal(result.status, 0, result.stderr);
  const probe = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames,color_space,color_transfer,color_primaries', '-of', 'json', out], { encoding: 'utf8' });
  const stream = JSON.parse(probe.stdout).streams[0];
  assert.equal(stream.nb_read_frames, '6');
  assert.deepEqual([stream.color_space, stream.color_transfer, stream.color_primaries], ['bt709', 'bt709', 'bt709']);
});

test('HTML renderer draws WebGL from a local ES module on the first frame when CHOJEMA_PLAYWRIGHT is set', (t) => {
  if (!process.env.CHOJEMA_PLAYWRIGHT) return t.skip('Set CHOJEMA_PLAYWRIGHT (and optionally CHOJEMA_BROWSER) to run');
  const dir = workspace(t);
  writeFileSync(join(dir, 'color.mjs'), 'export const red = [1, 0, 0, 1];');
  writeFileSync(join(dir, 'gl.html'), `<!doctype html><style>html,body{margin:0;overflow:hidden;background:#000}canvas{display:block;width:100vw;height:100vh}</style>
<canvas></canvas><script type="module">
import { red } from './color.mjs';
const gl = document.querySelector('canvas').getContext('webgl2', { preserveDrawingBuffer: true });
window.renderFrame = () => { gl.clearColor(...red); gl.clear(gl.COLOR_BUFFER_BIT); };
</script>`);
  const out = join(dir, 'gl.mp4');
  const browser = process.env.CHOJEMA_BROWSER ? ['--browser', process.env.CHOJEMA_BROWSER] : [];
  const result = run('render-html.mjs', [join(dir, 'gl.html'), out, '--playwright', process.env.CHOJEMA_PLAYWRIGHT, ...browser, '--width', '64', '--height', '36', '--fps', '30', '--frames', '2']);
  assert.equal(result.status, 0, result.stderr);
  const pixel = spawnSync('ffmpeg', ['-v', 'error', '-i', out, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:']).stdout;
  assert.ok(pixel[0] > 200 && pixel[1] < 50, `frame 0 must show the WebGL canvas, got rgb(${[...pixel]})`);
});

test('Blender sample scene builds and renders when CHOJEMA_BLENDER is set', (t) => {
  if (!process.env.CHOJEMA_BLENDER) return t.skip('Set CHOJEMA_BLENDER to blender.exe (not blender-launcher.exe) to run');
  const dir = workspace(t);
  const blend = join(dir, 'scene.blend');
  const blender = (args) => spawnSync(process.env.CHOJEMA_BLENDER, args, { encoding: 'utf8', windowsHide: true });
  const built = blender(['-b', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1', '--python', join(root, 'assets/build-scene.py'), '--', blend]);
  assert.equal(built.status, 0, built.stderr);
  assert.doesNotMatch(built.stdout + built.stderr, /DeprecationWarning/);
  const rendered = blender(['-b', '--disable-autoexec', blend, '-o', join(dir, 'frame_####'), '-F', 'PNG', '-x', '1', '-f', '1']);
  assert.equal(rendered.status, 0, rendered.stderr);
  assert.ok(existsSync(join(dir, 'frame_0001.png')));
  const again = blender(['-b', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1', '--python', join(root, 'assets/build-scene.py'), '--', blend]);
  assert.notEqual(again.status, 0, 'an existing .blend must not be overwritten');
});

test('editors use the FFmpeg and FFprobe paths given on the command line', (t) => {
  const { dir } = fixture(t);
  writeFileSync(join(dir, 'source.mp4'), '');
  const missing = join(dir, 'no-such-ffmpeg.exe');
  const probe = run('cut-silences.mjs', [join(dir, 'source.json'), '--video', join(dir, 'source.mp4'), '--out-dir', join(dir, 'a'), '--apply', '--ffmpeg', missing]);
  assert.notEqual(probe.status, 0, 'a missing --ffmpeg must fail');
  assert.equal(existsSync(join(dir, 'a/source.silenced.mp4')), false);
  const noDuration = join(dir, 'nodur.json');
  json(noDuration, { words: transcript.words });
  assert.notEqual(run('cut-silences.mjs', [noDuration, '--video', join(dir, 'source.mp4'), '--out-dir', join(dir, 'b'), '--ffprobe', missing]).status, 0, 'a missing --ffprobe must fail');
});

test('every bundled font ships with its OFL notice', () => {
  const fonts = join(root, 'assets/fonts');
  const files = readdirSync(fonts);
  const families = new Set(files.filter((f) => f.endsWith('.woff2')).map((f) => f.replace(/(-(Regular|Bold))?\.woff2$|Variable\.woff2$/, '')));
  assert.ok(families.size >= 3);
  for (const family of families) {
    const notice = join(fonts, family + '-OFL.txt');
    assert.ok(existsSync(notice), 'missing ' + notice);
    assert.match(readFileSync(notice, 'utf8'), /SIL OPEN FONT LICENSE Version 1\.1/);
  }
});
