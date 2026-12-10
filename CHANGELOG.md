# Changelog

All notable changes to the `watch-video` Antigravity plugin will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.1] - 2026-12-10

### Added
- **Universal `npx` CLI Entry Point (`bin/watch-video.mjs`)**: Added `antigravity-watch-video` and `watch-video-mcp` bin commands (`--version`, `--help`, default stdio MCP server) for one-line usage across Claude Code, Cursor, Claude Desktop, Gemini CLI, Codex, and any MCP client.
- **Official MCP Registry & Glama Metadata**: Added `server.json` (aligned with `server.schema.json`), `package.json#mcpName`, `glama.json`, npm `files` whitelist, and discovery `keywords`.
- **Safe `npx` / `node_modules` Default Output Directory**: Automatically writes recordings to `~/.watch-video/recordings` when launched from `node_modules` (e.g. via `npx`) instead of inside ephemeral package caches.

### Changed
- Broadened English (`README.md`) and Chinese (`README.zh-CN.md`) documentation and package metadata to clearly support both universal MCP clients and full Antigravity Plugin installation.
- Synced MCP server and environment version dynamically from `package.json`.

## [0.3.0] - 2026-12-09

### Added
- **Zero-Focus Occlusion-Proof Background Window Capture** (`src/engines/window-bg-capture.mjs`, `src/engines/desktop-engine.mjs`):
  - Added Windows `captureMode: "window_background"` (new default under `"auto"` when targeting a window via `hwnd` or `windowTitle`) using `PrintWindow(hWnd, hdc, PW_RENDERFULLCONTENT)` streamed directly into FFmpeg stdin.
  - Captures GPU-accelerated Electron, Chrome, Edge, Antigravity, and native Windows apps even when completely covered behind other windows — **zero focus steal**.
  - Added direct `hwnd` targeting (compatible with `cua-driver`'s `window_id`) and window-relative `cropRect` (e.g., to record only Antigravity's right-hand built-in browser pane without replacing it).
- **Per-Process Audio Isolation on Windows** (`src/engines/wasapi-loopback.mjs`):
  - Added `audioMode: "process"` + `audioPid` using native Windows 10 20H1+/Win11 `ActivateAudioInterfaceAsync` + `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK` (`PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`) to record ONLY the target app's audio with zero system audio bleed (auto-falls back to system loopback on older builds).
- **Opt-In Antigravity MCP App Side-Pane Player — OFF by Default** (`ui/src/player.js`, `scripts/build-ui.mjs`, `ui/dist/player.html`):
  - Built self-contained single-file MCP App (`ui://watch-video/player.html`) using `@modelcontextprotocol/ext-apps` with frame-by-frame `-1f/+1f` stepping, `0.1×`–`2×` playback speed, session/slow-mo/contact-sheet switcher, clickable marker & sound-burst jump list, click-to-seek audio waveform strip, and "Ask Gemini @ t" action.
  - Strictly **OFF by default**: `stop_recording` and `inspect_clip` never attach UI or auto-open playback; `open_video_player` defaults `autoLoad: false` and streams local media securely via allowlisted app-only `app_read_media_chunk` calls into CSP-compliant `blob:` URLs.
- **Non-Replacing Built-In Browser Coexistence & `cua-driver` Collaboration**:
  - Updated `rules/AGENTS.md` and `skills/watch-video/SKILL.md` to explicitly preserve Antigravity's built-in browser for routine browsing/preview and document zero-focus `cua-driver` + `watch-video` collaboration.

### Changed
- Set Simplified Chinese as default `README.md` with full symmetric English documentation in `README.en.md`.
- Upgraded `scripts/install-global.ps1` to mirror real directories on Windows so Antigravity's plugin scanner discovers it reliably.

## [0.2.0] - 2026-12-09

### Added
- **Model-Selectable Quality Presets & Timing Controls** (`src/utils/presets.mjs`): `draft`, `balanced`, `high`, `ultra` presets plus one-shot `record_timed` MCP tool.
- **Web In-Page Audio Capture** (`src/overlay/audio-capture-script.mjs`): captures Web Audio (`AudioContext`) and `<audio>`/`<video>` headlessly with drift-free silent keepalive and multi-page segment mixing.
- **Desktop System Audio** (`src/engines/wasapi-loopback.mjs`): zero-dependency Windows WASAPI Loopback + `list_audio_devices`.
- **Audio Diagnostics & Clip Audio Export** (`src/media/video-processor.mjs`): `analyze_audio`, `volumedetect`/`silencedetect`, clipping alerts, `waveform.png`, and `0.5×` pitch-preserved MP3 clips.

## [0.1.0] - 2026-12-09

### Added
- Initial dual-engine Watch Video QA plugin (Playwright CDP Web + FFmpeg Desktop, telemetry overlay HUD, slow-motion time-stretching with original timestamp burn-in, and NxM Contact Sheet PNGs).
