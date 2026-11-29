# Makes tvhead's lib/voice.mjs speak with CIT Voice Studio (the kit's only voice, a local Vietnamese TTS app)
# instead of Fish/OpenRouter. Re-apply after tvhead's bootstrap.sh replaces lib/voice.mjs:
#   python studio/patch_voice.py studio/lib/voice.mjs
# The CIT client lives in video-studio/tools/cit-voice.mjs (default voice: CIT_VOICE env, else "Giọng Phong - Elevenlabs").
# VOICE_PROVIDER=openrouter|fish in .env still forces the original providers.
import sys

p = sys.argv[1]
s = open(p, encoding="utf-8").read()


def rep(a, b):
    global s
    assert s.count(a) == 1, a[:60]
    s = s.replace(a, b)


rep(
    "import path from 'node:path';",
    "import path from 'node:path';\nimport { fileURLToPath, pathToFileURL } from 'node:url';",
)
rep(
    "import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';",
    "import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';",
)
rep(
    """export function provider() {
  const forced = process.env.VOICE_PROVIDER;
  if (forced) return forced;
  if (process.env.OPENROUTER_API_KEY) return 'openrouter';
  if (process.env.FISH_AUDIO_API_KEY) return 'fish';
  return null;
}""",
    """// [video-studio-kit patch] narration = CIT Voice Studio (local app, http://127.0.0.1:8001). Re-apply: python studio/patch_voice.py
const CIT_MODULE = process.env.CIT_VOICE_MODULE || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'video-studio', 'tools', 'cit-voice.mjs');
let citLib = null;
const cit = async () => (citLib ??= await import(pathToFileURL(CIT_MODULE).href));
// a story's voice is used when the CIT app has it; Fish ids and other names fall back to the kit's default CIT voice
export async function citVoiceFor(voice) {
  const c = await cit();
  const ids = (await c.citVoices()).map(v => v.id);
  return ids.includes(voice) ? voice : c.DEFAULT_VOICE;
}

export function provider() {
  const forced = process.env.VOICE_PROVIDER;
  if (forced) return forced;
  return existsSync(CIT_MODULE) ? 'cit' : null;
}""",
)
rep(
    """async function tts(text, voice, model) {
  const p = provider();""",
    """async function tts(text, voice, model) {
  const p = provider();
  if (p === 'cit') {
    const tmp = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', `cit-line-${process.pid}-${Math.random().toString(36).slice(2)}.mp3`);
    await (await cit()).citSpeak(text, tmp, { voice, speed: +(process.env.TVHEAD_CIT_SPEED || 1.0) });
    const buf = readFileSync(tmp);
    try { unlinkSync(tmp); } catch {}
    return buf;
  }""",
)
rep(
    """  const prov = offline ? null : provider();""",
    """  const prov = offline ? null : provider();
  if (prov === 'cit') {   // check the app once, then one line at a time (CIT reads one request at a time)
    const c = await cit();
    voice = await citVoiceFor(voice); await c.citCheck(voice); model = 'cit'; jobs = 1;
  }""",
)
rep(
    "  if (estimated) console.warn",
    "  if (prov === 'cit' && generated) console.log(`voice[${lang}]: ${generated} line(s) voiced with CIT Voice Studio (${voice}) - AI voice: label it when publishing`);\n  if (estimated) console.warn",
)
open(p, "w", encoding="utf-8").write(s)
print("patched")
