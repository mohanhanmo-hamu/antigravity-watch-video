# Changelog

All notable changes to the `watch-video` Antigravity plugin will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
