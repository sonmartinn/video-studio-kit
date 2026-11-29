---
name: video-studio
description: Make a video from an idea with every video tool installed in this build (animation styles, tvhead, animate, painted, kinetic, what-if, HyperFrames, Remotion, Blender clay/3D, motion-studio, lemo-opuscar…). Claude turns the idea into a script and a second-by-second scene table, opens the Video Studio UI where the user edits it and picks a style per scene (each tool has a 5-second example), then builds every scene with the chosen tool and stitches the final MP4 with free local music and a Vietnamese voice-over from CIT Voice Studio (local app). Use for "/video-studio", "make a video about…", "turn this idea into a video", or when the user presses Build in the Video Studio UI.
---

# Video Studio

Paths: `BUILD` = the `AI Video generator` folder (this skill lives in `BUILD/.claude/skills/video-studio`). `VS` = `BUILD/video-studio`.
Everything is free and local: Claude (this session) writes and builds, the repos render, **CIT Voice Studio** speaks (the kit's only voice; on by default, "No voice-over" in the studio turns it off). Kokoro is gone: never use it.

## 1. Open the studio
- Is the UI already up? `curl -s -o /dev/null -w "%{http_code}" http://localhost:4790/api/catalog`. If not, start it **in the background**: `node "$VS/vs.mjs" serve`.
- Read `$VS/catalog.json` once: every tool, its styles, status, speed and how to build with it (`build`), plus the example clip.

## 2. Idea → script → scenes (don't ask questions first)
From the user's idea, decide: title, format (default 9:16), length (default 30–45 s), and write the **scenes**:
- One scene = one picture, 2–6 s. Fields: `n`, `start`, `end` (seconds, contiguous from 0), `tool` (`<toolId>/<styleId>` from the catalog), `visual` (what we see, concrete), `narration` (≤ 2.4 words per second of the scene), `onscreen` (text burned in), `sound`, `notes` (empty: for the user).
- **You write the narration, never paste the user's text in.** First tell what they gave you:
  - a **brief** (idea, topic, outline, instructions) → create the narration: a hook in scene 1, one clear line of thought or story, a concrete image or detail per line, an ending that lands. Keep the brief's facts; don't invent statistics, dates or quotes as real.
  - a **script** (text meant to be spoken, even rough) → improve it: keep their meaning, facts, names, order and point of view, and any line in quotes or marked fixed word for word; tighten it for the ear, cut filler, use natural spoken Vietnamese, sharpen the opening and ending, split it so each line matches its picture; condense if too long, add only connective lines if too thin.
  - Either way: Vietnamese unless they ask for or wrote in another language; the lines read in order flow as one voice-over; numbers and abbreviations written as spoken; `onscreen` short and not the narration word for word. Say in chat which case you applied.
- **Pick the tool per scene by what the picture needs** and keep one look unless the user wants a style change per beat (animation-styles is built for switching). Favour fast tools (tvhead, animation-styles 2D, HyperFrames, Remotion, kinetic) and warn in a note when a scene uses a slow one (Blender clay ≈ 6 min per second of video, lemo ≈ 30–60 min per film).
- Only tools in groups `makers` and `demo-only`; never `paid` ones.
Write it to a temp JSON `{ "title", "idea", "format", "voice": {"engine":"cit","voice":"Giọng Phong - Elevenlabs","on":true}, "music": "lofi", "scenes": [...] }`, then `node "$VS/vs.mjs" new <slug> <file>`. It counts each scene's narration (a Vietnamese word = one space-separated syllable) and refuses (exit 3, listing the scenes) when a line has more than 2.4 words per second of its scene: shorten those lines and run it again; only for lines that must stay word for word, add `--fit` to lengthen those scenes instead.
Open it in the browser: `http://localhost:4790/?p=<slug>` (Windows: `start "" "<url>"`, macOS: `open "<url>"`; if the user has a preferred browser profile in their memory or CLAUDE.md, use that).
In chat: 3–5 lines (title, length, scenes, tools) and "edit anything in the studio, add notes, then press **Build**".

## 3. Wait for the user
Run `node "$VS/vs.mjs" wait <slug> --timeout 3600` **in the background**. When it returns:
- `event: "note"` → do what the notes ask (re-write scenes in the project file with `vs.mjs show` → edit → `vs.mjs new <slug> <file>` keeps the slug; keep the user's own edits), answer with `node vs.mjs reply <slug> "…"`, wait again.
- `event: "build"` → the project JSON in the output is the final word: the user's edits win over your first draft. Build it (section 4).

## 4. Build
For every scene, in order (report each with `node vs.mjs progress <slug> "scene N: …" --scene N`):
1. Make a clip of exactly `end - start` seconds in the scene's tool/style, at the project's format, **silent** (music and the CIT voice-over are added at the end by `stitch.mjs`). Put it in `VS/projects/<slug>/clips/scene-NN.mp4` and register it: `vs.mjs progress <slug> "scene N rendered" --scene N --clip clips/scene-NN.mp4`.
2. Use the tool's working setup in `BUILD/demos/…` (see `catalog.json` → `build`, and the notes below) as the template: copy it to `VS/projects/<slug>/work/<tool>-<n>/`, never edit the demo in place.
3. Check before moving on: `ffmpeg -i clip -vf "fps=2,scale=200:-2,tile=8x1" -frames:v 1 sheet.jpg`, then Read it. Does it show the scene's `visual`? Any blank frames, zoom flashes, cut-off subjects? Fix once.
Keep the subject identical across scenes (same character, colours) when it is the same story.
When all scenes are done: `node "$VS/tools/stitch.mjs" <slug> [--music lofi|ambient|upbeat|epic|none]` → `projects/<slug>/final.mp4`. Watch it as a contact sheet (1 frame per second) and fix real problems, then `node vs.mjs done <slug> final.mp4` and `vs.mjs reply` a 2-line summary (length, tools, anything you couldn't do). Tell the user to listen once: Claude can't hear the mix.

## Tool notes (learned on this PC: Windows, Intel GPU, user name with "Á")
- **animation-styles** (`demos/animation-styles`): one beat per scene in `story.json`; new subjects = new draw functions like `lib/fire.js` / `lib/fire3d.js`, used by every style. 3D looks ≈ 2–7 s/frame.
- **tvhead** (`studio/`): story.json in `studio/episodes/<slug>/`. Always top-level `"transition": "cut"`, `"flips": false`, scene `"cam": "still"`, cast `"enter": "none"` (the defaults read as zoom flashes). Standing props need `"y": 615`. CIT Voice Studio is the voice (patched in `studio/lib/voice.mjs`; re-apply `python studio/patch_voice.py studio/lib/voice.mjs` after tvhead's bootstrap). Story voices that aren't CIT ids fall back to the default CIT voice. For a silent clip use `--offline` or mute it.
- **animate**: pieces in `demos/animate/pieces/<name>`; `node .claude/skills/animate/tools/build.mjs`, `still.mjs`, `export.mjs --share`.
- **painted**: `demos/painted` (copy, don't use its rsync scaffold); 16:9; 1–4 s/frame.
- **kinetic**: `demos/kinetic`; cue names in `reel/cues.js` must match `music/score.mjs`; 16:9.
- **what-if**: `demos/whatif/src/episodes/<slug>`; register in `episodes/index.ts`; Remotion render.
- **hyperframes**: `demos/hyperframes-fire` as template; always `export HYPERFRAMES_NO_TELEMETRY=1 DO_NOT_TRACK=1`; `npx hyperframes@0.9.33 check`, `snapshot --at`, `render --output`.
- **remotion / cartoon3d / motion-studio**: set `TEMP`/`TMP` to `BUILD/tmp-remotion` and `--gl=angle`. cartoon-3d only renders with `--props='{"post":{"off":true}}'` here. motion-studio needs `TVHEAD_STUDIO=BUILD/studio`; its styles cue animations on spoken words (`W(scene, line, word)`), so the script must contain those words.
- **Blender clay** (`demos/claymation/scenes`): use `plocal()` for parenting, even video sizes (406 not 405), 720×406 / 28 samples ≈ 30 s per frame.
- **lemo-opuscar**: `LEMO_OPUSCAR_HOME=BUILD/repos/lemomo-ai_lemo-opuscar`, follow its `AGENTS.md`; budget 30–60 min.
- **Voice = CIT Voice Studio, always** (local app, `http://127.0.0.1:8001`, API in `BUILD/cit-voice-studio.md`; Kokoro was removed). One client for every tool: `VS/tools/cit-voice.mjs` (`check`, `voices`, `say "<text>" out.mp3 [--voice] [--speed]`, or import `citCheck`/`citSpeak`). Default voice `Giọng Phong - Elevenlabs` (env `CIT_VOICE` changes it); the studio's picker lists the app's voices live (`/api/voices`). `stitch.mjs` voices each scene, re-reads a line faster (≤1.3×) if it would overrun, and tags final.mp4 as AI voice. Before a build run `node "$VS/tools/cit-voice.mjs" check`: if the app is closed, ask the user to open it (VieNeu model, "Sẵn sàng"). Narration in Vietnamese. Any tool that wants its own voice track (animate, animation-styles, HyperFrames…) makes it with `cit-voice.mjs say`, never Kokoro/ElevenLabs. Remind the user to label the voice "Giọng đọc được tạo bằng AI" when publishing.
- Disk C: is nearly full: clean `BUILD/tmp-remotion` after big Remotion renders.

## Rules
- The user's scene table is the contract: build what it says; if something can't be done with the chosen tool, say so in a note and use the closest tool rather than silently changing the story.
- Never copy a real film's characters, logos or footage; styles are looks, stories are the user's.
- Report honestly: what rendered, what was approximated, what failed.
