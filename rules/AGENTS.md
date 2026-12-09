# Watch Video QA Routing Rule

`watch-video` **complements — and does NOT replace — Antigravity's built-in browser**:
- Keep using Antigravity's built-in browser for routine browsing, live sidebar previews, quick static UI checks, and authenticated user workflows.
- Activate and follow the `watch-video` skill when testing, inspecting, or debugging **UI animations, transitions, motion smoothness, Canvas/WebGL rendering, video/audio playback, sound effects, A/V synchronization, scroll choreography, hover/drag micro-interactions, or temporal visual/audio regressions**, or when the user explicitly requests video recording.

When using `watch-video`:
1. Pick the right engine without unnecessarily disturbing the user:
   - **Web Engine** (`start_web_recording` / `record_timed`): headless background capture + in-page audio (`recordAudio: true`), zero focus steal.
   - **Desktop Engine** (`start_desktop_recording` / `record_timed`): on Windows, prefer zero-focus occlusion-proof `captureMode: "window_background"` (with `hwnd` or `windowTitle`, optional `cropRect`, and `audioMode: "process"` for per-PID audio isolation). Use this for native apps, Electron apps, games, OR recording Antigravity's own built-in browser sidebar pane while keeping live preview visible.
   - **`cua-driver` collaboration**: when `cua-driver` is installed, pair `cua-driver`'s background UIA actions with `watch-video`'s `window_background` (`hwnd` + `audioPid`) for 100% zero-focus desktop QA.
2. Always inspect exported `.mp4` recordings, audio tracks, and waveform PNGs natively using `read_file`, and run `inspect_clip` (slow-motion video + contact sheet + isolated audio clip) on key animation/audio intervals to defeat 1 FPS sampling blindspots.
3. **Interactive playback UI (`open_video_player`) is OFF by default** — NEVER call `open_video_player` automatically after recording; only invoke it when the user explicitly asks to preview or replay a recording inside Antigravity.
