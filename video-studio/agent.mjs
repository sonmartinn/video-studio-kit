// Runs Claude Code headless (your subscription) for the Video Studio UI:
//   writeScript(prompt, format) → a new project with title + second-by-second scenes, status "script-ready"
//   buildProject(slug)         → Claude renders every scene with its tool and stitches final.mp4, logging into the project
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_VOICE } from './tools/cit-voice.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const BUILD = path.resolve(ROOT, '..');
const PROJECTS = path.join(ROOT, 'projects');
const SCRIPT_MODEL = process.env.VS_SCRIPT_MODEL || 'sonnet';
const BUILD_MODEL = process.env.VS_BUILD_MODEL || 'opus';
const now = () => new Date().toISOString();
const pfile = (slug) => path.join(PROJECTS, slug, 'project.json');
export const load = (slug) => JSON.parse(fs.readFileSync(pfile(slug), 'utf8'));
export const save = (p) => { fs.mkdirSync(path.join(PROJECTS, p.slug), { recursive: true }); const f = pfile(p.slug), t = f + '.tmp'; p.updatedAt = now(); fs.writeFileSync(t, JSON.stringify(p, null, 2)); fs.renameSync(t, f); return p; };
const update = (slug, fn) => { const p = load(slug); fn(p); return save(p); };
const logTo = (slug, text) => update(slug, (p) => { p.log.push({ at: now(), text }); if (p.log.length > 400) p.log.splice(0, p.log.length - 400); });

// ---------- narration length check ----------
// The voice reads about 2.4 words a second (Vietnamese words = space-separated syllables). A scene whose narration
// needs longer than the scene would push the voice past the picture.
export const WORDS_PER_SEC = 2.4;
export const narrationWords = (s) => String(s || '').trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
export const secondsNeeded = (text) => Math.ceil((narrationWords(text) / WORDS_PER_SEC) * 2) / 2; // rounded up to 0.5 s
export const overBudget = (scenes) => scenes
  .map((s) => ({ n: s.n, words: narrationWords(s.narration), max: Math.floor(WORDS_PER_SEC * (s.end - s.start) + 1e-9), seconds: +(s.end - s.start).toFixed(2), need: secondsNeeded(s.narration) }))
  .filter((x) => x.words > x.max);
// Last resort: lengthen every scene that is too short for its narration, and lay the scenes out again contiguous from 0.
export function fitTiming(scenes) {
  let t = 0; const stretched = [];
  const out = scenes.map((s) => {
    const len = s.end - s.start, need = secondsNeeded(s.narration), use = Math.max(len, need);
    if (need > len + 1e-9) stretched.push({ n: s.n, from: +len.toFixed(2), to: use });
    const r = { ...s, start: +t.toFixed(2), end: +(t + use).toFixed(2) }; t += use; return r;
  });
  return { scenes: out, stretched };
}

const running = new Map(); // slug -> child process
const writing = new Set(); // slugs whose script Claude is writing right now
export const isRunning = (slug) => running.has(slug);
export const isBusy = (slug) => running.has(slug) || writing.has(slug); // a job still writes into this project

function emptyMcp() {
  const f = path.join(ROOT, '.empty-mcp.json');
  if (!fs.existsSync(f)) fs.writeFileSync(f, '{"mcpServers":{}}');
  return f;
}

function catalogSummary() {
  const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalog.json'), 'utf8'));
  return c.tools.map((t) => `- ${t.id} (${t.name}): ${t.what} Speed: ${t.speed || '?'}. Styles: ${t.styles.map((s) => `${t.id}/${s.id} = ${s.name}`).join('; ')}`).join('\n');
}

const SCENE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['title', 'slug', 'format', 'source', 'scenes'],
  properties: {
    title: { type: 'string' }, slug: { type: 'string' }, format: { type: 'string', enum: ['9:16', '16:9', '1:1'] },
    source: { type: 'string', enum: ['brief', 'script'] }, // what the user gave: an idea/brief (narration invented) or a script (narration improved)
    music: { type: 'string', enum: ['lofi', 'ambient', 'upbeat', 'epic', 'none'] },
    scenes: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['n', 'start', 'end', 'tool', 'visual', 'narration', 'onscreen', 'sound'],
      properties: { n: { type: 'integer' }, start: { type: 'number' }, end: { type: 'number' }, tool: { type: 'string' }, visual: { type: 'string' }, narration: { type: 'string' }, onscreen: { type: 'string' }, sound: { type: 'string' } } } },
  },
};

// Windows: `claude` is an npm .cmd shim, which spawn() can't start without a shell (ENOENT).
// Find the real claude.exe the shim points to, so args (JSON schema, prompts) pass through unquoted.
function claudeBin() {
  if (process.platform !== 'win32') return 'claude';
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const c of [path.join(dir, 'claude.exe'), path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')]) {
      if (fs.existsSync(c)) return c;
    }
  }
  return 'claude.exe';
}

function claude(args, input, { cwd, onEvent }) {
  return new Promise((resolve, reject) => {
    const child = spawn(claudeBin(), args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, TVHEAD_STUDIO: path.join(BUILD, 'studio'), HYPERFRAMES_NO_TELEMETRY: '1', DO_NOT_TRACK: '1' } });
    let buf = '', result = null, err = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue;
        try { const ev = JSON.parse(line); if (ev.type === 'result') result = ev; else onEvent?.(ev); } catch { /* not json */ }
      }
    });
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => reject(new Error('could not start Claude Code: ' + e.message)));
    child.on('close', () => {
      if (!result && buf.trim()) { try { result = JSON.parse(buf.trim()); } catch {} }
      if (!result) return reject(new Error('Claude Code stopped without a result. ' + err.slice(-400)));
      if (result.is_error) return reject(new Error('Claude Code: ' + result.result));
      resolve(result);
    });
    child.stdin.end(input);
    resolve.child = child;
    onEvent?.({ type: '_spawned', child });
  });
}

const leanFlags = () => ['--no-session-persistence', '--strict-mcp-config', '--mcp-config', emptyMcp(), '--setting-sources', '', '--disable-slash-commands'];

export async function writeScript(prompt, format = '9:16', style = null) {
  const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalog.json'), 'utf8'));
  const [tid, sid] = String(style || '').split('/');
  const tool = c.tools.find((t) => t.id === tid), st = tool?.styles.find((s) => s.id === sid);
  if (!st) throw new Error('Pick a style on the left first');
  const styleName = st.name === tool.name ? tool.name : `${st.name} (${tool.name})`;
  const base = (prompt.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'video');
  let slug = base, k = 2; while (fs.existsSync(pfile(slug))) slug = `${base}-${k++}`;
  save({ slug, title: prompt.slice(0, 60), idea: prompt, style, styleName, format, voice: { engine: 'cit', voice: DEFAULT_VOICE, on: true }, music: 'lofi', status: 'writing-script', scenes: [], notes: [], log: [{ at: now(), text: `Claude is writing the script in ${styleName}…` }], final: null, createdAt: now() });
  const system = 'You are a short-form video director and voice-over scriptwriter. You turn what the user gives you (a brief or a script of their own) into a video told scene by scene, second by second, and you write the narration yourself: invented from a brief, improved from a script. Never just paste the user\'s text in as narration. Return only the JSON requested.';
  const input = `What the user wrote:\n"""${prompt}"""\n\nFormat: ${format}.\n\nThe user chose ONE style for the whole video: ${styleName}, tool id "${style}". About it: ${tool.what}\nEvery scene uses this style and only this style. Design every scene for what this style does well.

First decide what the user gave you, and set source:
- "brief": an idea, topic, outline or instructions (what the video should be about or do), not lines meant to be read aloud. Create the narration yourself.
- "script": text written to be spoken (a voice-over, lines, a story told sentence by sentence), even if rough. Improve it into the narration.

Narration from a brief (source "brief"): you are the writer, so be creative. Find the angle that makes this topic worth watching; open on a hook in the first scene (a question, a surprising fact, a tension), build one clear line of thought or story scene after scene, give each line a concrete image or detail rather than a general statement, and end on a line that lands (a payoff, a twist, a takeaway or a call to act). Keep every fact the brief gives; do not invent statistics, dates or quotes presented as real.

Narration from the user's script (source "script"): keep their meaning, facts, names, order and point of view; keep any line they put in quotes or mark as fixed word for word. Improve the rest: tighten it for the ear, cut filler and repetition, use short natural spoken Vietnamese, fix clumsy or unclear phrasing, sharpen the opening and the ending, and split it across scenes so each line matches the picture it is spoken over. If it is too long for the format, condense it; if it is too thin, add only connective lines, never new claims.

Write the video:
- title (short), slug (lowercase-with-hyphens), music (lofi/ambient/upbeat/epic/none), source ("brief" or "script").
- scenes: one picture each, 2-6 s, contiguous from 0, total 20-45 s unless the user asks for another length (a script may set the length: give it the time it needs at the pace below).
- visual: exactly what we see (subject, action, framing), concrete enough to animate, and showing what that scene's narration says.
- narration: what the voice says in that scene, at most 2.4 words per second of the scene ("" for a silent beat, used on purpose). The lines read one after another must flow as a single voice-over. The voice-over is a Vietnamese voice (CIT Voice Studio): write the narration in Vietnamese unless the user asks for another language or wrote their script in another language. Write numbers, units and abbreviations the way they are spoken.
- onscreen: text burned into the picture ("" if none); short, and it does not repeat the narration word for word. sound: the sound moment.
- tool: always "${style}".`;
  const args = ['-p', '--model', SCRIPT_MODEL, '--output-format', 'json', '--tools', '', '--system-prompt', system, '--json-schema', JSON.stringify(SCENE_SCHEMA), ...leanFlags()];
  writing.add(slug);
  (async () => {
    try {
      const r = await claude(args, input, { cwd: ROOT });
      let d = r.structured_output || JSON.parse(r.result);
      d.scenes = d.scenes.map((s, i) => ({ ...s, n: i + 1 }));
      // Check 1: narration over the 2.4 words/s budget → Claude shortens those lines once.
      let over = overBudget(d.scenes), shortened = 0;
      if (over.length) {
        logTo(slug, `Narration check: ${over.length} scene(s) too long for the voice (${over.map((x) => `scene ${x.n}: ${x.words} words, max ${x.max}`).join('; ')}). Claude is tightening them…`);
        const fix = `${input}\n\nYour draft:\n${JSON.stringify(d, null, 2)}\n\nThese scenes have more narration than the voice can read in the scene's time (at most ${WORDS_PER_SEC} words per second; a Vietnamese word is one space-separated syllable):\n${over.map((x) => `- scene ${x.n}: ${x.words} words in ${x.seconds} s, max ${x.max}`).join('\n')}\n\nRewrite only those scenes' narration so each fits its budget: cut filler, keep the meaning and the flow with the scenes around it. A line the user put in quotes or marked as fixed stays word for word: for that scene, lengthen the scene instead (up to the time its words need) and shift the later scenes so they stay contiguous from 0. Leave every other scene as it is. Return the whole video again in the same JSON.`;
        try {
          const r2 = await claude(args, fix, { cwd: ROOT });
          const d2 = r2.structured_output || JSON.parse(r2.result);
          if (Array.isArray(d2.scenes) && d2.scenes.length) {
            const d2s = d2.scenes.map((s, i) => ({ ...s, n: i + 1 })), left = overBudget(d2s);
            shortened = over.length - left.length; d = { ...d, ...d2, source: d.source, scenes: d2s }; over = left;
          }
        } catch (e) { logTo(slug, 'Narration check: the rewrite failed (' + e.message.slice(0, 160) + '), lengthening the scenes instead'); }
      }
      // Check 2: whatever is still too long gets the time it needs.
      const fit = fitTiming(d.scenes); d.scenes = fit.scenes;
      const total = d.scenes.length ? d.scenes.at(-1).end : 0;
      const checkNote = !shortened && !fit.stretched.length ? 'narration fits every scene'
        : [shortened && `${shortened} line(s) shortened`, fit.stretched.length && `${fit.stretched.length} scene(s) lengthened to fit their narration (${fit.stretched.map((x) => `scene ${x.n}: ${x.from}→${x.to} s`).join(', ')})`].filter(Boolean).join(', ');
      update(slug, (p) => { p.title = d.title; p.format = d.format || format; p.music = d.music || 'lofi'; p.scenes = d.scenes.map((s) => ({ ...s, tool: style, notes: '' })); p.status = 'script-ready'; p.log.push({ at: now(), text: `Script ready: ${d.scenes.length} scenes, ${total} s, narration ${d.source === 'script' ? 'improved from your script' : 'written from your brief'}; ${checkNote}. Edit anything, then validate to generate the video.` }); });
    } catch (e) { update(slug, (p) => { p.status = 'error'; p.log.push({ at: now(), text: 'Script failed: ' + e.message }); }); }
  })().catch(() => {}).finally(() => writing.delete(slug));
  return slug;
}

export function buildProject(slug) {
  if (running.has(slug)) return;
  update(slug, (p) => { p.status = 'building'; p.final = null; p.savedPath = null; p.scenes.forEach((s) => { delete s.clip; s.status = 'pending'; }); p.log.push({ at: now(), text: `Claude Code (${BUILD_MODEL}) started building the video` }); });
  const skill = path.join(BUILD, '.claude', 'skills', 'video-studio', 'SKILL.md');
  const input = `Build the Video Studio project "${slug}". The user already validated its script: the scenes in ${pfile(slug)} are the contract (tool, timing, visual, narration, on-screen text, sound, notes).
Read ${skill} first (sections 4 "Build", "Tool notes" and "Rules") and ${path.join(ROOT, 'catalog.json')}, then build every scene, register each clip with node "${path.join(ROOT, 'vs.mjs')}" progress ${slug} "…" --scene N --clip clips/scene-NN.mp4, stitch with node "${path.join(ROOT, 'tools', 'stitch.mjs')}" ${slug}, check the result, and finish with node "${path.join(ROOT, 'vs.mjs')}" done ${slug} final.mp4. Report short progress lines with vs.mjs progress as you go. Work only inside ${path.join(PROJECTS, slug)} (copy templates from ${path.join(BUILD, 'demos')} there). Do not ask questions: decide and build.`;
  const args = ['-p', '--model', BUILD_MODEL, '--output-format', 'stream-json', '--verbose', '--tools', 'Bash,Read,Write,Edit,Glob,Grep', '--allowedTools', 'Bash,Read,Write,Edit,Glob,Grep', '--add-dir', BUILD, ...leanFlags()];
  let lastLog = 0;
  claude(args, input, {
    cwd: BUILD,
    onEvent: (ev) => {
      if (ev.type === '_spawned') { running.set(slug, ev.child); return; }
      if (ev.type !== 'assistant') return;
      for (const c of ev.message?.content ?? []) {
        if (c.type === 'tool_use' && Date.now() - lastLog > 1500) {
          const i = c.input ?? {};
          const what = c.name === 'Bash' ? String(i.description || i.command || '').slice(0, 110) : `${c.name.toLowerCase()} ${path.basename(String(i.file_path || i.pattern || ''))}`;
          if (!/vs\.mjs/.test(what)) { logTo(slug, 'Claude · ' + what); lastLog = Date.now(); }
        }
      }
    },
  }).then(() => {
    running.delete(slug);
    const p = load(slug);
    if (p.status !== 'done') update(slug, (x) => { x.status = x.final ? 'done' : 'error'; x.log.push({ at: now(), text: x.final ? 'Finished' : 'Claude stopped before the final video' }); });
  }).catch((e) => { running.delete(slug); update(slug, (p) => { p.status = 'error'; p.log.push({ at: now(), text: 'Build failed: ' + e.message }); }); });
}

export function stopBuild(slug) {
  const c = running.get(slug); if (!c) return false;
  try { process.platform === 'win32' ? spawn('taskkill', ['/pid', String(c.pid), '/T', '/F']) : c.kill(); } catch {}
  running.delete(slug); update(slug, (p) => { p.status = 'script-ready'; p.log.push({ at: now(), text: 'Build stopped' }); });
  return true;
}
