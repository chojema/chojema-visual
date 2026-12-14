import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { SR, pcmBuffer } from './narration-audio.mjs';

export function checkSeed(seed, owner) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error(`${owner}: seed must be an integer from 0 to 4294967295.`);
  return seed;
}

export function voxcpmConfig({ seed = 42, cfg_value = 2, dit_steps = 10, speed = 1 }) {
  if (speed !== 1) throw new Error('script.json: VoxCPM has no speed control. Remove speed.');
  if (!Number.isFinite(cfg_value) || cfg_value < 1 || cfg_value > 3) throw new Error('cfg_value must be between 1 and 3.');
  if (!Number.isInteger(dit_steps) || dit_steps < 1 || dit_steps > 50) throw new Error('dit_steps must be an integer from 1 to 50.');
  return { model: 'voxcpm2', seed: checkSeed(seed, 'script.json'), cfg_value, dit_steps };
}

export function localApp(address) {
  let url;
  try { url = new URL(address); } catch { throw new Error('VOXCPM_URL is not a valid address.'); }
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('VOXCPM_URL must be a loopback address on this PC, such as http://127.0.0.1:8808.');
  }
  return url.origin;
}

export function readReference(root, audioPath, textPath) {
  if (!audioPath || !textPath) return null;
  const read = (name, path) => {
    try { return readFileSync(resolve(root, path)); } catch { throw new Error(`Cannot read the file set in ${name}.`); }
  };
  const audio = read('VOXCPM_REFERENCE_AUDIO', audioPath);
  const text = read('VOXCPM_REFERENCE_TEXT', textPath).toString('utf8').replace(/^﻿/, '').trim();
  // The app silently leaves Ultimate Cloning when the transcript is empty.
  if (!audio.length || !text) throw new Error('The VoxCPM reference audio and its transcript must not be empty.');
  return { audio, text, sha256: createHash('sha256').update(audio).digest('hex'), name: `reference${extname(audioPath).toLowerCase()}` };
}

export function checkFfmpeg(ffmpeg) {
  if (spawnSync(ffmpeg, ['-version'], { windowsHide: true }).status !== 0) throw new Error('VoxCPM narration needs FFmpeg. Set --ffmpeg PATH.');
}

async function request(url, read, options = {}) {
  let response;
  try {
    // The first line also waits for the app to load its model.
    response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(600_000) });
    if (response.ok) return await read(response);
  } catch {
    throw new Error('The VoxCPM app did not respond. Start it, check VOXCPM_URL, then run again. Completed takes are kept.');
  }
  throw new Error(`The VoxCPM app returned HTTP ${response.status}. Completed takes are kept.`);
}

export async function synthesizeVoxcpm(body, reference, origin, ffmpeg) {
  const api = `${origin}/gradio_api`;
  const form = new FormData();
  form.append('files', new Blob([reference.audio]), reference.name);
  const uploaded = await request(`${api}/upload`, (r) => r.json(), { method: 'POST', body: form });
  const data = [body.text, '', { path: uploaded?.[0], meta: { _type: 'gradio.FileData' } }, true, body.prompt_text,
    body.cfg_value, body.do_normalize, body.denoise, body.dit_steps, body.seed];
  const job = await request(`${api}/call/generate`, (r) => r.json(), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data }),
  });
  const events = await request(`${api}/call/generate/${encodeURIComponent(job?.event_id)}`, (r) => r.text());
  // Gradio reports generation failures as an SSE event inside an HTTP 200 response.
  const result = events.match(/^event: complete\r?\ndata: (.+)$/m);
  const path = result && JSON.parse(result[1])?.[0]?.path;
  if (!path) throw new Error('VoxCPM could not generate this line. Check the app window for the cause. Completed takes are kept.');
  const audio = await request(`${api}/file=${encodeURIComponent(path)}`, async (r) => Buffer.from(await r.arrayBuffer()));
  const converted = spawnSync(ffmpeg, ['-v', 'error', '-i', 'pipe:0', '-f', 's16le', '-ac', '1', '-ar', String(SR), 'pipe:1'],
    { input: audio, maxBuffer: Infinity, windowsHide: true });
  if (converted.status !== 0) throw new Error('FFmpeg could not convert the VoxCPM audio. Completed takes are kept.');
  return pcmBuffer(converted.stdout);
}
