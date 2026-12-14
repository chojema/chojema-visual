import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildTimeline } from './narration-timeline.mjs';
import { execute, readJSON } from './media-edit.mjs';

const usage = 'Usage: node motion-guide.mjs PLAN.json NEW_DIR [--narration SCRIPT.json] [--cpp] [--three THREE_BUILD_DIR]';
const assets = new URL('../assets/', import.meta.url);
const vector = v => Array.isArray(v) && v.length === 3 && v.every(n => Number.isFinite(n) && Math.abs(n) <= 1e6);
const size = v => vector(v) && v.every(n => n > 0);
const pair = p => Array.isArray(p) && p.length === 2 && p.every(vector);
const label = s => typeof s === 'string' && s.trim();

function plan({ fps, subject, size: dimensions, set, shots }, narration) {
  if (!Number.isInteger(fps) || fps < 1 || fps > 240 || !label(subject) || !size(dimensions) ||
      !Array.isArray(set) || !set.every(b => pair(b) && size(b[1])) || !Array.isArray(shots) || !shots.length)
    throw Error('Check fps, subject, size, set and shots.');
  const timeline = narration && buildTimeline(narration, fps);
  if (timeline && timeline.cues.length !== shots.length) throw Error('Use one shot per narration cue.');
  let totalFrames = 0;
  const cuts = shots.map(({ prompt, frames, lens, camera, target, lead }, i) => {
    const first = totalFrames;
    if (timeline) frames = (timeline.cues[i + 1]?.startFrame ?? timeline.totalFrames) - first;
    totalFrames += frames;
    if (!label(prompt) || !Number.isSafeInteger(frames) || frames < 1 || totalFrames > 1e7 ||
        !Number.isFinite(lens) || lens <= 0 || lens > 10000 || ![camera, target, lead].every(pair))
      throw Error('Invalid shot ' + (i + 1));
    // A vertical view has no unique horizontal axis. Check the closest approach along the path.
    const delta = j => target[j].map((n, k) => n - camera[j][k]);
    const [x,,z] = delta(0), [a,,b] = delta(1);
    const dx = a - x, dz = b - z;
    const u = Math.max(0, Math.min(1, -(x*dx + z*dz) / (dx*dx + dz*dz || 1)));
    if (Math.hypot(x + u*dx, z + u*dz) < 1e-6) throw Error('Degenerate camera in shot ' + (i + 1));
    return { first, frames, prompt, lens, camera, target, lead };
  });
  return { fps, totalFrames, subject, size: dimensions, set, shots: cuts };
}

function cpp({ fps, size, set, shots }) {
  const v = xyz => 'V{' + xyz.join(',') + '}';
  const move = ([a,b]) => `mix(${v(a)},${v(b)},t.u)`;
  return `#include "film.hpp"
void stage(Scene& s, Beat& t) {
    s.group=SET;
${set.map(([p,d]) => `    s.box({},${v(p)},${v(d)},0x8194a3);`).join('\n')}
    s.group=LEAD;
    switch(t.shot) {
${shots.map((s,i) => `    case ${i}:
        s.camera(${move(s.camera)},${move(s.target)},${s.lens});
        if(!s.empty) s.box({},${move(s.lead)},${v(size)},0xe75a27);
        break;`).join('\n')}
    }
}
const Film film{${fps},{${shots.map((s,i) => `{"Shot-${i+1}",${s.frames},stage}`).join(',')}}};
`;
}

execute(() => {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    narration: { type: 'string' }, cpp: { type: 'boolean' }, three: { type: 'string' }, help: { type: 'boolean' }
  }});
  if (values.help) return console.log(usage);
  const [input, out] = positionals;
  if (positionals.length !== 2) throw Error(usage);
  const p = plan(readJSON(input), values.narration ? readJSON(values.narration) : undefined);
  // Check the three.js files first so a wrong path leaves no output folder behind.
  const license = values.three && join(dirname(resolve(values.three)), 'LICENSE');
  if (values.three) for (const file of [license, join(values.three, 'three.module.js')])
    if (!existsSync(file)) throw Error('Missing three.js file: ' + file);
  mkdirSync(out);
  const save = (name, data) => writeFileSync(join(out, name), data, { flag: 'wx' });
  save('shots.json', JSON.stringify(p, null, 2) + '\n');
  const time = frame => (frame / p.fps).toFixed(3);
  save('prompt.txt', [p.subject, ...p.shots.map((s,i) =>
    `#${i+1} ${time(s.first)}–${time(s.first+s.frames)} s, ${s.lens} mm — ${s.prompt}`)].join('\n') + '\n');
  if (values.cpp) {
    cpSync(new URL('cpp-motion-guide/', assets), out, { recursive: true });
    mkdirSync(join(out, 'films', 'preview'), { recursive: true });
    save('films/preview/film.cpp', cpp(p));
  }
  if (values.three) {
    cpSync(license, join(out, 'three-LICENSE.txt'));
    for (const name of ['three.module.js', 'three.core.js']) {
      const file = join(values.three, name);
      if (name === 'three.module.js' || existsSync(file)) cpSync(file, join(out, name));
    }
    const html = readFileSync(new URL('motion-guide.html', assets), 'utf8');
    save('preview.html', html.replace('/*PLAN*/', () => JSON.stringify(p).replaceAll('<', '\\u003c')));
  }
  console.log(JSON.stringify({ out, fps: p.fps, totalFrames: p.totalFrames }));
});
