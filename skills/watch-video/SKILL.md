---
name: watch-video
description: >-
  Dual-engine video & audio recording and slow-motion visual QA workflow
  (Playwright CDP Web engine + FFmpeg/WASAPI Desktop engine). Use whenever
  testing or reviewing UI animations, CSS/JS transitions, Canvas/WebGL motion,
  video/audio playback, sound effects, A/V sync, scroll choreography,
  interaction fluidity, or native desktop/Electron app visual & audio behavior
  so Gemini can natively watch and listen to recordings via read_file.
---

# Watch Video QA — Visual & Audio Verification SOP (`v0.2.0`)

Static screenshots miss transient visual defects, and muted recordings miss
audio bugs (missing click SFX, clipping distortion, unexpected silence
dropouts, A/V desync). This skill defines how to choose quality/duration,
capture video + audio, and inspect recordings natively with `read_file`.

## Step 0: Choose Engine, Quality Preset, Duration & Audio Mode

Call `check_environment` once if you have not verified capabilities yet.

1. **Choose Recording Engine**
   - **Web Engine (`start_web_recording` + `run_web_actions`, or `record_timed(engine="web")`)**: Preferred for URLs, localhost apps, HTML/Canvas/WebGL, and web sound effects. Runs headlessly with zero occlusion, virtual cursor/click ripple/FPS HUD, console/network error capture, and **in-page audio capture (`recordAudio: true`)** that captures Web Audio (`AudioContext`) and `<audio>`/`<video>` cleanly without system audio bleed.
   - **Desktop Engine (`list_windows` + `start_desktop_recording`, or `record_timed(engine="desktop")`)**: Use for native desktop apps, Electron apps, games, emulators, or Antigravity's built-in browser pane. Prefer `captureMode: "window_bounds"` on Windows for GPU-accelerated apps. For sound, set `audioMode: "system"` (Windows **WASAPI Loopback** captures speaker output without Stereo Mix; Linux uses PulseAudio/PipeWire `*.monitor`), or call `list_audio_devices` to pick a specific mic/virtual cable.

2. **Choose Quality Preset & Duration Autonomously**
   - `draft` (`854×480`, `15fps`, `crf 28`): Long user journeys (20–60s) where token economy matters.
   - `balanced` (`1280×720`, `30fps`, `crf 23`): Default everyday animation & audio QA.
   - `high` (`1600×900`, `30fps`, `crf 19`): Fine typography, glassmorphism, thin borders, subtle color shifts.
   - `ultra` (`1920×1080`, `60fps`, `crf 16`): 60fps micro-animations, Canvas/WebGL shaders, high-speed motion.
   - For simple passive observation ("watch this animation/video play for N seconds"), use **`record_timed`** with exact `durationSec` instead of manually orchestrating start/wait/stop.
   - Only enable `recordAudio: true` / `audioMode: "system"` when audio matters, keeping non-audio runs lean.

## Step 1: Record Cleanly

1. Place `marker` actions right before key animations or sound triggers (`{ type: "marker", label: "chime-and-modal" }`).
2. Add `pauseAfterMs` (`500`–`1200` ms) after interactions so full easing curves and trailing sound tails finish on camera.
3. Call `stop_recording` (pass `exportAudioMp3: true` if you also want an isolated MP3 alongside the muxed MP4). When audio is recorded, `stop_recording` automatically runs `volumedetect`, `silencedetect`, clipping checks, and renders `waveformPath` (`recording_audio_waveform.png`).

## Step 2: Two-Pass Native Video + Audio Inspection

### Pass 1 — Full-Flow Overview (Watch + Listen)
1. Call `read_file` on `videoPath` (`recording.mp4`) to watch motion AND listen to audio natively.
2. If audio was recorded:
   - Inspect `audioAnalysis` (`meanVolumeDb`, `maxVolumeDb`, `possibleClipping`, `effectivelySilent`, `activeAudioIntervals`, `silenceIntervals`).
   - Call `read_file` on `waveformPath` (and `audioMp3Path` if exported) to visually verify sound onset latency against click markers, clipping spikes (`maxVolumeDb >= -0.5 dB`), and unexpected silence dropouts.

### Pass 2 — Defeat 1 FPS Visual Sampling Blindspots (Mandatory for Animations!)
Never sign off an animation as bug-free from a 1× overview alone. For every key transition or suspect time range:
1. Call `inspect_clip` with:
   - `startSec` / `endSec` tightly bracketing the marker or glitch
   - `slowFactor`: `5`–`6` for normal transitions, `8`–`10` for sub-400ms micro-interactions
   - `burnTimestamp: true` (burns original real-world timestamps before stretching!)
   - `includeContactSheet: true` (`4×4` frame grid PNG)
   - `extractAudio: true` (when source has audio, also outputs `clipAudioPath` MP3 — optionally set `audioTempo: 0.5` for pitch-preserved half-speed listening — plus `clipWaveformPath`!)
2. Call `read_file` on `slowmoVideoPath` + `contactSheetPath` (and `clipAudioPath` / `clipWaveformPath` when checking audio sync or glitches).

## Step 3: Structured QA Report

Report each visual or audio defect with:
- **Exact Real-World Timestamp (`t=X.XXXs`)** and **Trigger Action**
- **Defect Category**: `Flicker / Flash`, `Layout Jump`, `Jank / Frame Drop`, `Broken Easing`, `Z-Index / Clipping`, `Input-to-Visual Lag`, `Missing / Silent Audio`, `Audio Clipping / Distortion`, `Audio Dropout`, or `A/V Desync`
- **Evidence**: Observations from slow-mo frames, contact sheet tiles, heard audio, waveform peaks/gaps, dB readings, and correlated console/network errors.
- **Root Cause & Fix**: Concrete CSS/JS/Web Audio/media fix.

## Guardrails

- Always stop active sessions (`stop_recording`) even after action errors so browsers/FFmpeg/WASAPI helpers are never orphaned.
- Use `cleanup_recordings` periodically to keep disk usage tidy.
