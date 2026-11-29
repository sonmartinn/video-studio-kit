#!/usr/bin/env node
// The kit's only voice: CIT Voice Studio, a local Vietnamese TTS app (API spec: <kit>/cit-voice-studio.md).
// Every tool that needs a voice-over goes through here (video-studio stitch, tvhead studio/lib/voice.mjs, motion-studio…).
//   default voice: CIT_VOICE env, else "Giọng Phong - Elevenlabs" (a voice the user saved in the app)
//   server:        CIT_VOICE_URL env, else http://127.0.0.1:8001 (CIT_API_KEY only when it runs on another machine)
// CLI:
//   node cit-voice.mjs check [voice]                    is the app up, which model, is the voice there
//   node cit-voice.mjs voices                           list the running model's voices
//   node cit-voice.mjs say "<text>" <out.wav|out.mp3> [--voice "<id>"] [--speed 1.0]
// Everything CIT returns is AI-generated voice: the files keep CIT's AI-generated tag, and anything published with it must
// tell listeners so ("Giọng đọc được tạo bằng AI"; Luật AI 134/2025, Điều 11).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const CIT_URL = (process.env.CIT_VOICE_URL || 'http://127.0.0.1:8001').replace(/\/+$/, '');
export const DEFAULT_VOICE = process.env.CIT_VOICE || 'Giọng Phong - Elevenlabs';
export const AI_LABEL = 'Giọng đọc được tạo bằng AI';
const headers = (extra = {}) => (process.env.CIT_API_KEY ? { ...extra, 'X-API-Key': process.env.CIT_API_KEY } : extra);

export async function citHealth() {
  try { const r = await fetch(CIT_URL + '/health', { headers: headers(), signal: AbortSignal.timeout(5000) }); return r.ok ? await r.json() : null; } catch { return null; }
}
export async function citVoices() {
  const r = await fetch(CIT_URL + '/voices', { headers: headers(), signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`CIT /voices HTTP ${r.status}`);
  return r.json();
}
// Throws a clear message unless the app is ready and the voice exists in the running model. Returns { health, voice }.
export async function citCheck(voice = DEFAULT_VOICE) {
  const health = await citHealth();
  if (!health) throw new Error(`CIT Voice Studio is not running at ${CIT_URL}: open the app (it is the kit's voice) and try again.`);
  if (health.status !== 'ok') throw new Error(`CIT Voice Studio is not ready yet (${health.message || health.status}); wait for "Sẵn sàng".`);
  const langs = health.languages || [];
  if (langs.length && !langs.some((l) => (l.code || l) === 'vi')) throw new Error(`CIT is running ${health.engine}, which can't read Vietnamese: pick VieNeu-TTS v3 Turbo in the app (Cài đặt → Mô hình).`);
  const ids = (await citVoices()).map((v) => v.id);
  if (!ids.includes(voice)) throw new Error(`CIT voice "${voice}" is not in the running model (${health.engine}). Voices: ${ids.join(', ')}`);
  return { health, voice };
}

let queue = Promise.resolve(); // the app reads one request at a time: keep calls in line
// Reads `text` with `voice` into `out` (.wav or .mp3; converted with ffmpeg if CIT answers in the other format). Returns seconds.
export function citSpeak(text, out, { voice = DEFAULT_VOICE, speed = 1.0 } = {}) {
  const job = queue.then(async () => {
    const wantMp3 = /\.mp3$/i.test(out);
    const r = await fetch(CIT_URL + '/api/tts/generate', {
      method: 'POST', headers: headers({ 'Content-Type': 'application/json; charset=utf-8' }), signal: AbortSignal.timeout(30 * 60 * 1000),
      body: JSON.stringify({ text, voice_id: voice, speed, format: wantMp3 ? 'mp3' : 'wav', use_pronunciation_dict: true }),
    });
    if (!r.ok) throw new Error(`CIT HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const buf = Buffer.from(await r.arrayBuffer());
    const gotMp3 = /mpeg|mp3/i.test(r.headers.get('content-type') || '');
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    if (gotMp3 === wantMp3) fs.writeFileSync(out, buf);
    else { // CIT falls back to WAV when it can't encode MP3: convert here
      const tmp = out + (gotMp3 ? '.src.mp3' : '.src.wav'); fs.writeFileSync(tmp, buf);
      const c = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', tmp, ...(wantMp3 ? ['-c:a', 'libmp3lame', '-b:a', '192k'] : []), '-metadata', 'comment=AI-generated', out], { encoding: 'utf8' });
      fs.rmSync(tmp, { force: true });
      if (c.status !== 0) throw new Error('ffmpeg convert failed: ' + c.stderr.slice(-300));
    }
    return +(r.headers.get('x-duration-seconds') || 0);
  });
  queue = job.catch(() => {});
  return job;
}

// ---------- CLI ----------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...a] = process.argv.slice(2);
  const opt = (k, d) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : d; };
  try {
    if (cmd === 'check') { const { health, voice } = await citCheck(a[0] || DEFAULT_VOICE); console.log(`ok: ${health.engine} on ${health.device}, ${health.sample_rate} Hz, voice "${voice}"`); }
    else if (cmd === 'voices') for (const v of await citVoices()) console.log(`${v.id}${v.isCloned ? '  (saved/cloned)' : ''}  · ${v.description || ''}`);
    else if (cmd === 'say' && a[0] && a[1]) { const voice = opt('--voice', DEFAULT_VOICE); await citCheck(voice); const d = await citSpeak(a[0], a[1], { voice, speed: +opt('--speed', 1) }); console.log(`${a[1]}: ${d.toFixed(2)} s, voice "${voice}" (${AI_LABEL})`); }
    else { console.error('usage: node cit-voice.mjs check [voice] | voices | say "<text>" <out.wav|out.mp3> [--voice "<id>"] [--speed 1.0]'); process.exit(2); }
  } catch (e) { console.error(e.message); process.exit(1); }
}
