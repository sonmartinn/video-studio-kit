#!/usr/bin/env node
// Stitch a Video Studio project: clips (one per scene) → fitted to each scene's length and the format → narration per
// scene (CIT Voice Studio, local) placed at the scene's start → optional generated music under it → final.mp4 at -14 LUFS.
//   node tools/stitch.mjs <slug> [--music lofi|ambient|upbeat|epic|none] [--no-voice]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = path.resolve(ROOT, '..');
const slug = process.argv[2];
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const dir = path.join(ROOT, 'projects', slug), P = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
const work = path.join(dir, 'stitch'); fs.mkdirSync(work, { recursive: true });
const SIZE = { '9:16': [1080, 1920], '16:9': [1920, 1080], '1:1': [1080, 1080] }[P.format || '9:16'];
const run = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26 }); if (r.status !== 0) { console.error(r.stderr?.slice(-1500)); throw new Error(`${cmd} failed`); } return r.stdout; };
const ff = (args) => run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const dur = (f) => +run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).trim();

// 1. every scene clip → exact length, format, 30 fps (freeze the last frame if a clip is short; fit inside with a dark pad)
const parts = [];
for (const s of P.scenes) {
  const len = +(s.end - s.start).toFixed(3);
  if (!(len > 0)) continue;
  const src = s.clip ? path.join(dir, s.clip) : null;
  const out = path.join(work, `part-${String(s.n).padStart(2, '0')}.mp4`);
  const [W, H] = SIZE;
  const fit = `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x101018,fps=30,format=yuv420p,setsar=1`;
  if (src && fs.existsSync(src)) {
    const have = dur(src);
    const vf = have < len ? `${fit},tpad=stop_mode=clone:stop_duration=${(len - have + 0.1).toFixed(2)}` : fit;
    ff(['-i', src, '-t', String(len), '-vf', vf, '-an', '-c:v', 'libx264', '-crf', '18', '-preset', 'fast', out]);
  } else {
    console.warn(`scene ${s.n}: no clip, using a placeholder card`);
    ff(['-f', 'lavfi', '-i', `color=c=0x101018:s=${W}x${H}:r=30:d=${len}`, '-vf', `drawtext=text='scene ${s.n}':fontcolor=white:fontsize=60:x=(w-tw)/2:y=(h-th)/2`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
  }
  parts.push(out);
}
const list = path.join(work, 'list.txt'); fs.writeFileSync(list, parts.map((p) => `file '${p.replace(/\\/g, '/')}'`).join('\n'));
const video = path.join(work, 'video.mp4'); ff(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', video]);
const total = dur(video);

// 2. narration: one CIT Voice Studio line per scene (the kit's only voice, see tools/cit-voice.mjs), placed at the scene's start
const { citCheck, citSpeak, DEFAULT_VOICE } = await import(pathToFileURL(path.join(ROOT, 'tools', 'cit-voice.mjs')).href);
// voice.on === false (the studio's "No voice-over") or --no-voice turns it off; a voice that isn't a CIT one (old Kokoro projects) → default
const voiceName = P.voice?.engine === 'cit' && P.voice?.voice && P.voice.voice !== 'none' ? P.voice.voice : DEFAULT_VOICE;
const useVoice = !process.argv.includes('--no-voice') && P.voice?.on !== false && !P.scenes.every((s) => !(s.narration || '').trim());
if (useVoice) await citCheck(voiceName); // stops here with a clear message if the app is closed or the voice is missing
const lines = [];
if (useVoice) for (const s of P.scenes) {
  const text = (s.narration || '').trim(); if (!text) continue;
  const room = s.end - s.start;
  const f = path.join(work, `vo-${String(s.n).padStart(2, '0')}.wav`);
  try {
    await citSpeak(text, f, { voice: voiceName });
    const d0 = dur(f);
    // a line that would run past its scene is read again a little faster (at most 1.3x)
    if (d0 > room - 0.2) await citSpeak(text, f, { voice: voiceName, speed: Math.min(1.3, +((d0 + 0.3) / room).toFixed(2)) });
  } catch (e) { console.warn(`scene ${s.n}: CIT voice failed: ${e.message}`); continue; }
  const d = dur(f);
  if (d > room + 0.05) console.warn(`scene ${s.n}: narration is ${d.toFixed(1)} s for a ${room.toFixed(1)} s scene (it will run over)`);
  lines.push({ f, at: s.start + 0.15 });
}
// CIT audio is AI-generated voice: label the final file too (Luật AI 134/2025, Điều 11; see cit-voice-studio.md §3)
const aiTag = lines.length ? ['-metadata', 'comment=AI-generated voice (CIT Voice Studio)', '-metadata', 'AI-generated=true'] : [];

// 3. music from tvhead's free generator (optional)
let music = null; const preset = arg('--music', P.music && P.music !== 'auto' ? P.music : 'lofi');
if (preset !== 'none') {
  try {
    const { renderMusic } = await import(pathToFileURL(path.join(BUILD, 'studio', 'lib', 'music.mjs')).href);
    music = path.join(work, 'music.mp3');
    await renderMusic({ preset, duration: total + 0.5, seed: 7 }, music);
  } catch (e) { console.warn('music skipped: ' + e.message); music = null; }
}

// 4. mix and mux
const inputs = ['-i', video]; const filters = []; const mixIn = [];
lines.forEach((l, i) => { inputs.push('-i', l.f); filters.push(`[${i + 1}:a]adelay=${Math.round(l.at * 1000)}|${Math.round(l.at * 1000)},aresample=48000[v${i}]`); mixIn.push(`[v${i}]`); });
if (music && fs.existsSync(music)) { const k = lines.length + 1; inputs.push('-i', music); filters.push(`[${k}:a]volume=${lines.length ? 0.22 : 0.6},aresample=48000[m]`); mixIn.push('[m]'); }
const final = path.join(dir, 'final.mp4');
if (mixIn.length) {
  filters.push(`${mixIn.join('')}amix=inputs=${mixIn.length}:normalize=0:duration=longest,loudnorm=I=-14:TP=-1.5:LRA=11[a]`);
  ff([...inputs, '-filter_complex', filters.join(';'), '-map', '0:v', '-map', '[a]', '-t', String(total), '-c:v', 'copy', '-c:a', 'aac', '-ar', '48000', '-b:a', '192k', ...aiTag, '-movflags', '+faststart', final]);
} else ff(['-i', video, '-c', 'copy', '-movflags', '+faststart', final]);
console.log(`final.mp4: ${total.toFixed(2)} s, ${SIZE.join('x')}, ${lines.length} narration line(s), music: ${music ? preset : 'none'}`);
