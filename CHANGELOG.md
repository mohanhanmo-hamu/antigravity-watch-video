# Changelog

All notable changes to the `watch-video` Antigravity plugin will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-09

### Added
- **Model-Selectable Quality Presets & Timing Controls** (`src/utils/presets.mjs`):
  - Added `qualityPreset` (`draft`: 480p/15fps/crf28, `balanced`: 720p/30fps/crf23, `high`: 900p/30fps/crf19, `ultra`: 1080p/60fps/crf16) plus per-field overrides (`width`, `height`, `targetFps`, `jpegQuality`, `crf`).
  - Added one-shot **`record_timed`** MCP tool for fixed-duration Web or Desktop captures in a single tool call.
- **Web In-Page Audio Capture** (`src/overlay/audio-capture-script.mjs`, `src/engines/web-engine.mjs`):
  - Captures in-page Web Audio (`AudioContext` / `webkitAudioContext`) and `<audio>`/`<video>` playback via non-intrusive `MediaRecorder` hook with drift-free silent keepalive, even in headless Chrome (`recordAudio: true`), and mixes multi-page audio segments into `recording.mp4` with exact millisecond alignment.
- **Desktop System Audio & Device Enumeration** (`src/engines/wasapi-loopback.mjs`, `src/engines/desktop-engine.mjs`):
  - Added zero-dependency **Windows WASAPI Loopback** capture (records default speaker output without requiring Stereo Mix) with wall-clock silence padding for tight A/V sync (`audioMode: "system"`), plus DirectShow mic/device capture, macOS `avfoundation` audio, and Linux PulseAudio/PipeWire `*.monitor` capture.
  - Added **`list_audio_devices`** MCP tool.
- **Audio Diagnostics, Waveform Rendering & Clip Audio Export** (`src/media/video-processor.mjs`):
  - Added **`analyze_audio`** MCP tool (`volumedetect`, `silencedetect`, active sound intervals, `possibleClipping` / `effectivelySilent` flags, high-contrast `waveform.png`, and optional MP3 export with pitch-preserved `atempo`).
  - Upgraded `stop_recording` to auto-mux recorded audio, auto-run audio diagnostics & waveform rendering, and optionally export a standalone MP3 (`exportAudioMp3: true`).
  - Upgraded `inspect_clip` to extract synchronized `clipAudioPath` MP3 (supporting `audioTempo: 0.5` slow listening) and `clipWaveformPath` alongside slow-motion MP4 and NxM contact sheet PNG.
- **Upgraded Skill, Rule & Audio+Animation Test Lab**:
  - Updated `skills/watch-video/SKILL.md` and `rules/AGENTS.md` for quality/duration selection and audio QA workflows.
  - Added Web Audio chime, intentional clipping distortion buzz, and arpeggio SFX to `test/fixtures/animation-bug-lab.html` and expanded `test/smoke-test.mjs` across all 14 MCP tools.

## [0.1.0] - 2026-12-09

### Added
- Initial release of the **Watch Video QA (`watch-video`)** dual-engine Antigravity plugin.
- **Web Recording Engine** (`src/engines/web-engine.mjs`): Playwright-core + Chrome DevTools Protocol (`Page.startScreencast`) compositor-cadence recording with exact per-frame timing assembly via bundled FFmpeg, zero dependency on `playwright install ffmpeg`, and automatic Chrome/Edge/Chromium discovery.
- **Visual Telemetry Overlay** (`src/overlay/telemetry-script.mjs`): Shadow DOM non-intrusive virtual cursor, click ripple rings, live `requestAnimationFrame` FPS & millisecond timer, and step label banner.
- **Desktop Recording Engine** (`src/engines/desktop-engine.mjs`): Cross-platform FFmpeg screen/region/window recording (`gdigrab` on Windows with DPI-aware Per-Monitor V2 window bounds enumeration, `avfoundation` on macOS, `x11grab` on Linux), safe Matroska intermediate capture, and graceful stop handling.
- **Media Processor** (`src/media/video-processor.mjs`): H.264 MP4 export with optional static-frame trimming, real-time timestamp burn-in (`drawtext`), `inspect_clip` slow-motion time-stretching (4x–20x) with original-time HUD burn-in, and NxM timestamped Contact Sheet PNG rendering.
- **MCP Server** (`src/mcp-server.mjs`): 11 stdio MCP tools covering environment diagnostics, window enumeration, Web & Desktop recording, timeline markers, slow-motion inspection, video probing, and cleanup.
- **Skill & Routing Rule**: `skills/watch-video/SKILL.md` two-pass Video QA SOP (1x overview + slow-mo/contact-sheet deep inspection) and `rules/AGENTS.md` routing rule.
- **Verification Suite**: `test/fixtures/animation-bug-lab.html` (planted transient flicker/jump, main-thread jank, and layout shift bugs) and `test/smoke-test.mjs` end-to-end MCP client verification.
- **Local Install Helper**: `scripts/install-global.ps1` to link the plugin into `~/.gemini/config/plugins/watch-video`.
