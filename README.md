<div align="center">
  <img src="./assets/logo.svg" width="112" height="112" alt="Watch Video QA Logo" />
  <h1>Antigravity Watch Video (<code>watch-video</code>)</h1>
  <p>
    <strong>Dual-engine video &amp; audio recording + slow-motion QA plugin for Google Antigravity &amp; Gemini.</strong><br/>
    Give AI agents real eyes &amp; ears — natively watch test recordings, listen to UI audio, inspect 6&times; slow-motion clips, 4&times;4 timestamped contact sheets, and audio clipping waveforms.
  </p>

  <p>
    <strong>English</strong> &nbsp;|&nbsp; <a href="./README.zh-CN.md">简体中文</a>
  </p>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/Version-0.2.0-indigo.svg" alt="Version 0.2.0" />
    <img src="https://img.shields.io/badge/Antigravity-Plugin%20(MCP%20%2B%20Skill%20%2B%20Rule)-purple.svg" alt="Antigravity Plugin" />
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg" alt="Cross Platform" />
  </p>
</div>

---

## Why Watch Video QA?

Static screenshots only verify **settled states** — they miss transient animation defects. Even standard browser video recorders fail AI agents because multimodal models typically sample normal-speed video at **~1 FPS**, allowing 100ms–500ms flickers, jank, or layout jumps to fall completely between sampled frames.

| Capability | Low-Freq Screenshots | `@playwright/mcp` Video | Desktop Recorder MCPs | **Watch Video QA (`v0.2.0`)** |
| :--- | :---: | :---: | :---: | :---: |
| **Web Headless Recording (No Occlusion)** | ❌ | ✅ | ❌ | ✅ (CDP `Page.startScreencast`, up to 60fps) |
| **Desktop / Electron / Game / Built-in Browser** | ❌ | ❌ | ✅ | ✅ (FFmpeg `gdigrab` / `avfoundation` / `x11grab` + DPI-aware bounds) |
| **Defeat ~1 FPS Sampling Blindspot** | ❌ | ❌ | ❌ | ✅ (**4&times;–20&times; Slow-Mo** + Original ms Burn-In + **N&times;M Contact Sheet**) |
| **In-Page Telemetry HUD (Cursor / Click Ripple / Live rAF FPS)** | ❌ | Partial | ❌ | ✅ (Shadow DOM non-intrusive overlay) |
| **Headless Web Audio Capture (`AudioContext` + `<video>/<audio>`)** | ❌ | ❌ | ❌ | ✅ (Drift-free in-page Audio Hook, zero system bleed) |
| **System Speaker Audio (Windows WASAPI Loopback)** | ❌ | ❌ | Rare | ✅ (Zero-dependency C# WASAPI, no Stereo Mix needed) |
| **Audio Loudness, Clipping & Waveform Diagnostics** | ❌ | ❌ | ❌ | ✅ (`volumedetect` + `silencedetect` + Waveform PNG + `0.5&times;` MP3) |
| **Model-Selectable Quality Presets & Timed Capture** | ❌ | ❌ | ❌ | ✅ (`draft` / `balanced` / `high` / `ultra` + `record_timed`) |
| **Zero Extra API Keys (Native Antigravity `read_file`)** | ✅ | ✅ | ✅ | ✅ + Built-in QA `SKILL.md` & `AGENTS.md` Routing Rule |

---

## Visual & Audio Proof

Captured end-to-end against [`test/fixtures/animation-bug-lab.html`](./test/fixtures/animation-bug-lab.html) using `npm test`:

### 1. Catching a 140ms Flash + 120px Jump Bug Missed by 1&times; Video
At real-time 1&times; playback (~1 FPS sampling), frame `00:00` shows the idle dashboard and frame `00:01` shows the settled modal — **the 140ms crimson flash & leftward jump fell completely between frames**. Running `inspect_clip(slowFactor: 6, includeContactSheet: true)` immediately exposed every single glitch frame with original millisecond timestamps (`t=0.955s`–`1.305s`):

![4x4 Contact Sheet catching 140ms crimson flash and horizontal jump](./assets/docs/contact-sheet-bug-demo.png)

### 2. Catching Web Audio Clipping & Verifying Trigger Sync
With `recordAudio: true` in headless Chrome, all 3 Web Audio SFX events were captured cleanly (`0.783s–1.188s` chime, `2.549s–2.873s` sawtooth buzz, `3.674s–4.105s` arpeggio). FFmpeg `analyze_audio` automatically flagged `maxVolumeDb: 0 dB` / `possibleClipping: true`, visually confirmed by the brick-walled center peak in the generated waveform:

![Audio Waveform exposing 0dB clipping block vs clean chime and arpeggio](./assets/docs/waveform-clipping-demo.png)

---

## Installation

### Prerequisites
- **Node.js &ge; 20**
- Any Chromium browser already installed (Chrome, Edge, Brave, or Playwright Chromium) — **no separate browser or Playwright FFmpeg download needed** (`ffmpeg-static`, `ffprobe-static`, and Windows WASAPI Loopback are all bundled).

Choose whichever installation method fits your workflow:

### Option 1: Direct Global Install for Antigravity *(Recommended, 1 Command)*

Clone straight into Antigravity's global plugins folder and install npm dependencies — no extra scripts required:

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

> Antigravity discovers it automatically on the next conversation turn — no restart required.  
> *(Note: on Windows, avoid directory junctions/symlinks inside `~/.gemini/config/plugins/`, as Antigravity's plugin scanner skips reparse points. If developing from a separate local repo, run `.\scripts\install-global.ps1` to mirror changes into the global plugin folder.)*

### Option 2: Install via Antigravity CLI (`agy`)

If you use the Antigravity CLI:

```bash
agy plugin install https://github.com/mohanhanmo-hamu/antigravity-watch-video
cd ~/.gemini/config/plugins/watch-video && npm install
```

### Option 3: One-Prompt Install Inside Antigravity

Simply tell Antigravity in chat:

```text
Clone https://github.com/mohanhanmo-hamu/antigravity-watch-video into ~/.gemini/config/plugins/watch-video and run npm install
```

### Option 4: Workspace-Scoped Install (Per-Project / Team Sharing)

Clone into your project's `.agents/plugins/watch-video` and run `npm install`, or reference an external plugins folder from `.agents/plugins.json`:

```json
{
  "entries": [
    { "path": "path/to/plugins-parent-dir" }
  ]
}
```

### Option 5: Standalone MCP Server (Claude Desktop / Cursor / Gemini CLI / Any MCP Client)

Clone anywhere, run `npm install`, and register the stdio server in your client's MCP config:

```json
{
  "mcpServers": {
    "watch-video": {
      "command": "node",
      "args": ["/absolute/path/to/antigravity-watch-video/src/mcp-server.mjs"]
    }
  }
}
```

---

## Quality Presets & Audio Modes

The agent can autonomously pick capture quality, framerate, duration, and audio recording per test:

| Preset (`qualityPreset`) | Resolution | FPS | CRF | Best For |
| :--- | :--- | :---: | :---: | :--- |
| `draft` | `854x480` | `15` | `28` | Long multi-step user journeys (minimal tokens, ~0.04MB / 2s) |
| `balanced` *(default)* | `1280x720` | `30` | `23` | Everyday UI, animation, and audio QA |
| `high` | `1600x900` | `30` | `19` | Crisp typography, thin borders, subtle visual polish |
| `ultra` | `1920x1080` | `60` | `16` | 60fps micro-animations, Canvas/WebGL shaders, fast motion |

- **Web Audio**: Pass `recordAudio: true` to `start_web_recording` or `record_timed` to capture `AudioContext` + `<audio>`/`<video>` headlessly without leaking system audio.
- **Desktop Audio**: Pass `audioMode: "system"` (Windows WASAPI Loopback / Linux PulseAudio `*.monitor`), `"mic"`, or `"dshow"` (discover devices via `list_audio_devices`).

---

## MCP Tools Reference (14 Tools)

| Tool | Engine / Role | Description |
| :--- | :--- | :--- |
| `check_environment` | Diagnostics | Check browser binary, FFmpeg/FFprobe capabilities, audio devices, quality presets, and active sessions |
| `list_windows` | Desktop | Enumerate visible desktop windows with DPI-accurate physical pixel bounds |
| `list_audio_devices` | Audio | Enumerate system loopback (WASAPI / Pulse monitor) and microphone/input devices |
| `start_web_recording` | Web | Start Playwright + CDP recording with `qualityPreset`, `targetFps`, `recordAudio`, and telemetry HUD |
| `run_web_actions` | Web | Execute batched `goto`, `click`, `hover`, `type`, `press`, `scroll`, `drag`, `wait`, `evaluate`, `marker`, `set_viewport` with exact video timestamps |
| `start_desktop_recording` | Desktop | Start FFmpeg screen / region / DPI window bounds recording (`window_bounds` avoids black frames on Electron/GPU windows) + optional audio |
| `record_timed` | Unified | One-shot timed recording (`engine: "web" \| "desktop"`, `durationSec`, `qualityPreset`, audio options) that records, stops, and exports in one call |
| `add_marker` | Unified | Drop a named timestamp bookmark during an active recording |
| `stop_recording` | Unified | Export Gemini-ready H.264 MP4 (auto-muxing audio if enabled), optional MP3, auto audio diagnostics & waveform PNG, and `session-report.json` |
| `inspect_clip` | Deep QA | Slice `[startSec, endSec]` into a **slow-motion MP4 (4&times;–20&times;)** with original timestamp burn-in + **N&times;M Contact Sheet PNG** + isolated clip MP3 (supports `audioTempo: 0.5`) + clip waveform |
| `analyze_audio` | Audio QA | Run `volumedetect` + `silencedetect`, report active sound intervals & clipping, render waveform PNG, and optionally export MP3 |
| `probe_video` | Diagnostics | Inspect duration, resolution, FPS, video/audio codecs, and Gemini sampling guidance |
| `list_sessions` | Management | List active and recent completed sessions |
| `cleanup_recordings` | Management | Prune old recording directories while keeping the latest N sessions |

---

## Environment Variables (Optional)

- `WATCH_VIDEO_BROWSER_PATH`: Custom Chrome / Edge / Chromium executable path
- `WATCH_VIDEO_FFMPEG_PATH` / `WATCH_VIDEO_FFPROBE_PATH`: Custom FFmpeg / FFprobe binary path
- `WATCH_VIDEO_OUTPUT_DIR`: Override default recordings output directory

## Testing & Development

```bash
npm test
```

Runs the end-to-end MCP stdio smoke test against `test/fixtures/animation-bug-lab.html`, verifying all 14 MCP tools, Web Audio capture & clipping detection, 6&times; slow-motion + 4&times;4 contact sheet + `0.5&times;` audio export, `draft` preset timed capture, and Windows WASAPI Loopback recording.

---

## License

MIT &copy; 2026 [mohanhanmo-hamu](https://github.com/mohanhanmo-hamu) — See [LICENSE](./LICENSE) and [CHANGELOG.md](./CHANGELOG.md).
