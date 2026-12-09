---
name: watch-video
description: >-
  Dual-engine video & audio QA workflow (Playwright CDP Web + Zero-Focus
  Background HWND & Per-PID WASAPI Desktop + opt-in MCP App player). Use when
  testing UI animations, CSS/JS transitions, Canvas/WebGL motion, video/audio
  playback, sound effects, A/V sync, scroll choreography, native desktop apps
  (standalone or paired with cua-driver), or recording Antigravity's built-in
  browser sidebar without replacing it.
---

# Watch Video QA — Visual & Audio Verification SOP (`v0.3.0`)

`watch-video` complements Antigravity's built-in browser (it does **not** replace
it for routine browsing or interactive live preview). Use it whenever time-based
visual motion or audio behavior matters.

## Step 0: Choose Engine, Mode, Quality Preset & Audio

Call `check_environment` once if you have not verified tools yet.

1. **Web Engine (`start_web_recording` + `run_web_actions`, or `record_timed(engine="web")`)**
   - Best for URLs, localhost dev servers, HTML/Canvas/WebGL, and web sound effects when you want **maximum fidelity in the background (0 focus steal, up to 60fps, virtual cursor/click ripple/rAF FPS HUD, console/network logs, and isolated in-page `recordAudio: true`)**.
2. **Desktop Engine (`list_windows` + `start_desktop_recording`, or `record_timed(engine="desktop")`)**
   - Best for native desktop apps, Electron apps, games, simulators, OR **recording Antigravity's own built-in browser sidebar pane** so the user keeps watching live in the sidebar.
   - **Zero-Focus Occlusion-Proof Mode (Windows default for windows)**: pass `hwnd` (or `windowTitle`) with `captureMode: "window_background"` (default under `"auto"`). Uses `PrintWindow(PW_RENDERFULLCONTENT)` to capture GPU-accelerated windows **even when completely covered behind other windows, without stealing focus**. (Window must not be minimized.)
   - Use `cropRect: { x, y, width, height }` (window-relative) to record only a sub-pane (e.g., Antigravity's right-hand built-in browser sidebar).
   - **Audio modes**:
     - `audioMode: "process"` + `audioPid` *(Windows 10 20H1+/Win11)*: **Per-PID WASAPI Process Loopback** captures ONLY the target app's process tree, ignoring background music/calls from other apps!
     - `audioMode: "system"`: full system speaker loopback (Windows WASAPI / Linux Pulse `*.monitor`).
     - `audioMode: "mic"` / `"dshow"`: microphone or specific device from `list_audio_devices`.
3. **Collaborating with `cua-driver` (Optional — Works With or Without It)**
   - If `cua-driver` is installed:
     1. Get the target window's `window_id` (`hwnd`) and `pid` from `cua-driver` `list_windows`.
     2. Call `start_desktop_recording({ hwnd: window_id, captureMode: "window_background", audioMode: "process", audioPid: pid })` (zero focus steal!).
     3. Drive the app in the background with `cua-driver` `run_steps` (optionally calling `add_marker` around transitions).
     4. Call `stop_recording` and inspect via `read_file` + `inspect_clip`.
   - If `cua-driver` is NOT installed, `watch-video` works completely standalone (`list_windows` + `window_background` + user/script interaction, or Web Engine).

4. **Quality Presets**
   - `draft` (`854×480`, `15fps`, `crf 28`): Long flows, lowest tokens.
   - `balanced` (`1280×720`, `30fps`, `crf 23`): Default everyday QA.
   - `high` (`1600×900`, `30fps`, `crf 19`): Crisp typography & subtle polish.
   - `ultra` (`1920×1080`, `60fps`, `crf 16`): 60fps micro-animations & Canvas/WebGL.

## Step 1: Record Cleanly

1. Drop `marker` bookmarks before key transitions/sounds (`{ type: "marker", label: "modal-open" }`).
2. Add `pauseAfterMs` (`500`–`1200` ms) after triggers so easing curves and sound tails finish.
3. Call `stop_recording` (returns `videoPath`, `waveformPath`, `audioAnalysis`, `timeline`, `markers`).

## Step 2: Two-Pass Native Inspection via `read_file`

1. **Pass 1 (1× Overview — Watch + Listen)**:
   - Call `read_file` on `videoPath` (`recording.mp4`).
   - If audio was recorded, check `audioAnalysis` (`meanVolumeDb`, `maxVolumeDb`, `possibleClipping`, `activeAudioIntervals`) and call `read_file` on `waveformPath` (and `audioMp3Path` if exported).
2. **Pass 2 (Defeat ~1 FPS Sampling Blindspot — Mandatory for Animations!)**:
   - Never declare an animation bug-free from 1× overview alone.
   - Call `inspect_clip` tightly bracketing each key marker/transition with `slowFactor: 5`–`10`, `burnTimestamp: true`, `includeContactSheet: true` (`4×4`), and `extractAudio: true` (optional `audioTempo: 0.5` for half-speed pitch-preserved listening).
   - Call `read_file` on `slowmoVideoPath` + `contactSheetPath` (and `clipAudioPath` / `clipWaveformPath` when audio is present).

## Step 3: Opt-In Side-Pane Playback UI (OFF by Default!)

- **NEVER call `open_video_player` automatically** after `stop_recording` or `inspect_clip`.
- ONLY invoke `open_video_player({ videoPathOrSessionId, autoLoad: true })` when the user **explicitly asks** to preview/replay/scrub a recording in the side pane. (Users can also open **Watch Video Player** manually anytime from the side pane `+` menu.)

## Step 4: Report Defects with Precision

Include exact real-world timestamp (`t=X.XXXs`), trigger action, defect category (`Flicker/Flash`, `Layout Jump`, `Jank/Frame Drop`, `Broken Easing`, `Z-Index/Clipping`, `Input-to-Visual Lag`, `Missing Audio`, `Audio Clipping`, `Audio Dropout`, `A/V Desync`), visual/audio evidence, correlated console/network errors, and actionable fix.
