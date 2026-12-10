<div align="center">
  <img src="https://raw.githubusercontent.com/mohanhanmo-hamu/antigravity-watch-video/main/assets/logo.svg" width="112" height="112" alt="Watch Video QA Logo" />
  <h1>Watch Video QA (<code>antigravity-watch-video</code>)</h1>
  <p>
    <strong>Give AI coding agents real eyes &amp; ears — catch 140ms UI animation glitches &amp; audio clipping that screenshots and 1 FPS video miss.</strong><br/>
    Dual-engine video &amp; audio QA <strong>MCP Server</strong> for <strong>Antigravity, Claude Code, Cursor, Gemini CLI &amp; any MCP client</strong> — featuring headless Playwright Web A/V capture, zero-focus Windows background window capture, per-PID audio isolation, 4&times;–20&times; slow-motion clips, timestamped contact sheets, audio waveform diagnostics, and an opt-in Antigravity side-pane player.
  </p>

  <p>
    <strong>English</strong> &nbsp;|&nbsp; <a href="./README.zh-CN.md">简体中文</a>
  </p>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/Version-0.3.1-indigo.svg" alt="Version 0.3.1" />
    <img src="https://img.shields.io/badge/MCP-Antigravity%20%7C%20Claude%20Code%20%7C%20Cursor%20%7C%20Gemini-purple.svg" alt="MCP Server and Antigravity Plugin" />
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg" alt="Cross Platform" />
  </p>
</div>

---

## Why Watch Video QA?

Static screenshots only verify **settled states** — they miss transient animation defects. Even standard browser video recorders fail AI agents because multimodal models typically sample normal-speed video at **~1 FPS**, allowing 100ms–500ms flickers, jank, or layout jumps to fall completely between sampled frames.

> **Works everywhere via MCP, native plugin in Antigravity**: Use `antigravity-watch-video` as a standalone **stdio MCP server** in Claude Code, Cursor, Claude Desktop, Gemini CLI, or Codex — or install it as a full **Antigravity Plugin** (MCP + Skill + Routing Rule + Opt-In Side-Pane Player). In Antigravity, it **complements and does NOT replace** the built-in browser: keep using the built-in browser for routine browsing and live previews, and invoke `watch-video` for high-fidelity animation/audio QA or zero-focus background capture of desktop apps and the built-in browser pane itself.

| Capability | Low-Freq Screenshots | `@playwright/mcp` Video | Desktop Recorder MCPs | **Watch Video QA (`v0.3.1`)** |
| :--- | :---: | :---: | :---: | :---: |
| **Works with Any MCP Client (`npx` / stdio)** | — | ✅ | Varies | ✅ (Antigravity, Claude Code, Cursor, Gemini CLI, Codex) |
| **Web Headless Recording (Zero Focus Steal)** | ❌ | ✅ | ❌ | ✅ (CDP `Page.startScreencast`, up to 60fps) |
| **Occlusion-Proof Background Desktop Window Recording** | ❌ | ❌ | Rare | ✅ (Windows `PrintWindow(PW_RENDERFULLCONTENT)` by `HWND` + window-relative `cropRect`) |
| **Zero-Focus `cua-driver` Collaboration (Optional)** | ❌ | ❌ | ❌ | ✅ (Pairs `cua-driver` `window_id/pid` with background capture; works standalone without it) |
| **Defeat ~1 FPS Sampling Blindspot** | ❌ | ❌ | ❌ | ✅ (**4&times;–20&times; Slow-Mo** + Original ms Burn-In + **N&times;M Contact Sheet**) |
| **Headless Web Audio Capture (`AudioContext` + `<video>/<audio>`)** | ❌ | ❌ | ❌ | ✅ (Drift-free in-page Audio Hook, zero system bleed) |
| **Per-Process Isolated System Audio (No Bleed)** | ❌ | ❌ | ❌ | ✅ (Win10/11 **WASAPI Process Loopback** by PID + system loopback fallback) |
| **Audio Loudness, Clipping & Waveform Diagnostics** | ❌ | ❌ | ❌ | ✅ (`volumedetect` + `silencedetect` + Waveform PNG + `0.5&times;` MP3) |
| **Interactive Antigravity Side-Pane Player (OFF by Default)** | ❌ | ❌ | ❌ | ✅ (Opt-in MCP App: frame stepping, 0.1&times;–2&times; speed, click-waveform seek; **never auto-opens**) |

---

## Visual & Audio Proof

Captured end-to-end against [`test/fixtures/animation-bug-lab.html`](./test/fixtures/animation-bug-lab.html) using `npm test`:

### 1. Catching a 140ms Flash + 120px Jump Bug Missed by 1&times; Video
At real-time 1&times; playback (~1 FPS sampling), frame `00:00` shows the idle dashboard and frame `00:01` shows the settled modal — **the 140ms crimson flash & leftward jump fell completely between frames**. Running `inspect_clip(slowFactor: 6, includeContactSheet: true)` immediately exposed every single glitch frame with original millisecond timestamps (`t=0.955s`–`1.305s`):

![4x4 Contact Sheet catching 140ms crimson flash and horizontal jump](https://raw.githubusercontent.com/mohanhanmo-hamu/antigravity-watch-video/main/assets/docs/contact-sheet-bug-demo.png)

### 2. Catching Web Audio Clipping & Verifying Trigger Sync
With `recordAudio: true` in headless Chrome, all 3 Web Audio SFX events were captured cleanly (`0.783s–1.188s` chime, `2.549s–2.873s` sawtooth buzz, `3.674s–4.105s` arpeggio). FFmpeg `analyze_audio` automatically flagged `maxVolumeDb: 0 dB` / `possibleClipping: true`, visually confirmed by the brick-walled center peak in the generated waveform:

![Audio Waveform exposing 0dB clipping block vs clean chime and arpeggio](https://raw.githubusercontent.com/mohanhanmo-hamu/antigravity-watch-video/main/assets/docs/waveform-clipping-demo.png)

---

## Quick Start & Installation

### Prerequisites
- **Node.js &ge; 20**
- Any Chromium browser already installed (Chrome, Edge, Brave, or Playwright Chromium) — **no extra browser or Playwright FFmpeg download required**.

### Option A: Universal MCP Server via `npx` *(Claude Code, Cursor, Claude Desktop, Gemini CLI, Codex)*

Add to your MCP client config (e.g. Cursor `.cursor/mcp.json`, Claude Desktop `claude_desktop_config.json`, Gemini CLI `settings.json`):
```json
{
  "mcpServers": {
    "watch-video": {
      "command": "npx",
      "args": ["-y", "antigravity-watch-video"]
    }
  }
}
```

Or add directly in **Claude Code**:
```bash
claude mcp add watch-video -- npx -y antigravity-watch-video
```

> When launched via `npx`, recordings default cleanly to `~/.watch-video/recordings` (override anytime via `WATCH_VIDEO_OUTPUT_DIR`). If you prefer running from source without npm, clone the repo, run `npm install`, and point `"command": "node", "args": ["/abs/path/to/antigravity-watch-video/bin/watch-video.mjs"]`.

### Option B: Full Antigravity Plugin *(MCP + Skill + Routing Rule + Opt-In Side-Pane Player)*

#### 1. Direct Global Install *(Recommended for Antigravity)*

**Windows (PowerShell):**
```powershell
git clone https://github.com/mohanhanmo-hamu/antigravity-watch-video.git "$HOME\.gemini\config\plugins\watch-video"
cd "$HOME\.gemini\config\plugins\watch-video"
npm install
```

**macOS / Linux:**
```bash
git clone https://github.com/mohanhanmo-hamu/antigravity-watch-video.git ~/.gemini/config/plugins/watch-video
cd ~/.gemini/config/plugins/watch-video && npm install
```

> Antigravity discovers it automatically on the next turn (no restart needed). On Windows, avoid directory junctions/symlinks inside `~/.gemini/config/plugins/`; if developing from a separate folder, run `.\scripts\install-global.ps1` to sync.

#### 2. Antigravity CLI (`agy`)
```bash
agy plugin install https://github.com/mohanhanmo-hamu/antigravity-watch-video
cd ~/.gemini/config/plugins/watch-video && npm install
```

#### 3. One-Prompt Install Inside Antigravity
```text
Clone https://github.com/mohanhanmo-hamu/antigravity-watch-video into ~/.gemini/config/plugins/watch-video and run npm install
```

#### 4. Workspace-Scoped Install *(Per-Project / Team Sharing)*
Clone into `.agents/plugins/watch-video` and run `npm install`, or reference a plugins parent folder from `.agents/plugins.json`:
```json
{ "entries": [{ "path": "path/to/plugins-parent-dir" }] }
```

---

## Key Capabilities (`v0.3.1`)

1. **Zero-Focus Occlusion-Proof Window Capture (`captureMode: "window_background"`)**: Captures DWM offscreen compositor content directly by `hwnd` or `windowTitle` via `PrintWindow(PW_RENDERFULLCONTENT)` — works even when the target app is completely covered behind other windows (never steals focus; window must not be minimized). Supports window-relative `cropRect` (e.g., record only Antigravity's built-in browser side pane).
2. **Per-Process Audio Isolation (`audioMode: "process"` + `audioPid`)**: Native Windows 10 20H1+ / Windows 11 `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK` records ONLY the target process tree's audio (no music/browser bleed), gracefully falling back to system loopback on older builds.
3. **Optional `cua-driver` Synergy**: When `cua-driver` is installed, drive desktop apps in the background while `watch-video` records that exact `window_id` (`hwnd`) + `pid` without stealing focus. Works 100% standalone when `cua-driver` is absent.
4. **Opt-In Antigravity MCP App Player (`open_video_player`, OFF by Default)**: Recording tools never auto-open playback UI. Open **Watch Video Player** only when you explicitly ask or choose it from the side-pane `+` menu — streams local MP4/PNG safely via app-only chunks into `blob:` URLs with frame-by-frame stepping and click-to-seek waveforms.

---

## Quality Presets

| Preset (`qualityPreset`) | Resolution | FPS | CRF | Best For |
| :--- | :--- | :---: | :---: | :--- |
| `draft` | `854x480` | `15` | `28` | Long multi-step journeys (minimal tokens, ~40KB / 2s) |
| `balanced` *(default)* | `1280x720` | `30` | `23` | Everyday UI, animation, and audio QA |
| `high` | `1600x900` | `30` | `19` | Crisp typography, thin borders, subtle polish |
| `ultra` | `1920x1080` | `60` | `16` | 60fps micro-animations, Canvas/WebGL shaders |

---

## MCP Tools Reference (15 Model Tools + 2 App-Only UI Tools)

| Tool | Engine / Role | Description |
| :--- | :--- | :--- |
| `check_environment` | Diagnostics | Check browser, FFmpeg/FFprobe, background window capture, per-PID audio, presets, and player status |
| `list_windows` | Desktop | Enumerate visible windows with `hwnd`, `pid`, and DPI-accurate physical bounds |
| `list_audio_devices` | Audio | Enumerate WASAPI system loopback, per-PID process loopback, and microphone/DirectShow devices |
| `start_web_recording` | Web | Start headless Playwright + CDP recording with `qualityPreset`, `targetFps`, `recordAudio`, and telemetry HUD |
| `run_web_actions` | Web | Execute batched interactions with exact video timestamps |
| `start_desktop_recording` | Desktop | Start zero-focus `window_background` (default for windows on Windows) or region/screen recording with `hwnd`, `cropRect`, and `audioMode: "process"\|"system"\|"mic"\|"dshow"` |
| `record_timed` | Unified | One-shot timed capture for Web or Desktop in a single call |
| `add_marker` | Unified | Drop a named timestamp bookmark during recording |
| `stop_recording` | Unified | Export H.264 MP4 (with audio muxing), audio diagnostics & waveform PNG (**never auto-opens player**) |
| `inspect_clip` | Deep QA | Slice `[startSec, endSec]` into **4&times;–20&times; slow-mo MP4 + N&times;M contact sheet + clip MP3 (`0.5&times;` pitch-preserved) + waveform** |
| `analyze_audio` | Audio QA | Loudness, clipping, silence & active sound interval detection + waveform PNG + optional MP3 |
| `probe_video` | Diagnostics | Inspect media stream metadata and 1 FPS sampling advice |
| `list_sessions` | Management | List active and recent completed sessions |
| `cleanup_recordings` | Management | Prune older recording directories while keeping latest N |
| `open_video_player` | **Opt-In UI** | **OFF by default**: opens the Antigravity side-pane interactive video/frame/waveform player only when explicitly requested |

---

## Testing & Development

```bash
npm run build:ui   # Rebuild self-contained MCP App UI bundle (ui/dist/player.html)
npm test           # Run full MCP stdio smoke test (CLI bin, Web A/V, MCP App streaming, per-PID WASAPI, live background HWND capture)
```

### Optional Environment Variables
- `WATCH_VIDEO_BROWSER_PATH` / `WATCH_VIDEO_FFMPEG_PATH` / `WATCH_VIDEO_FFPROBE_PATH`
- `WATCH_VIDEO_OUTPUT_DIR`: Override default recordings directory
- `WATCH_VIDEO_PLAYER_HTML`: Custom player HTML bundle path for local UI development

---

## License

MIT &copy; 2026 [mohanhanmo-hamu](https://github.com/mohanhanmo-hamu) — See [LICENSE](./LICENSE) and [CHANGELOG.md](./CHANGELOG.md).
