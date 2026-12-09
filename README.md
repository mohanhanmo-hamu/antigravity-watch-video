<p align="center">
  <img src="./assets/logo.svg" width="112" height="112" alt="Watch Video QA Logo" />
</p>

<h1 align="center">Antigravity Watch Video (<code>watch-video</code> v0.2.0)</h1>

<p align="center">
  <strong>Dual-engine video &amp; audio recording + slow-motion QA plugin for Google Antigravity &amp; Gemini.</strong><br/>
  Give AI agents real eyes &amp; ears — natively watch test videos, listen to UI audio, inspect 6&times; slow-motion clips, 4&times;4 timestamped contact sheets, and audio clipping waveforms.
</p>

<p align="center">
  <em>面向 Google Antigravity / Gemini 的双引擎“看视频 + 听声音”视觉与音频 QA 插件：打破低频截图与 1 FPS 视频采样盲区，精准抓出瞬态闪屏、卡顿掉帧、布局抖动、音效缺失与削波爆音。</em>
</p>

<p align="center">
  <a href="#why-watch-video-qa">Why?</a> &bull;
  <a href="#visual--audio-proof">Live Proof</a> &bull;
  <a href="#quick-start--快速安装">Quick Start</a> &bull;
  <a href="#mcp-tools-14">14 MCP Tools</a> &bull;
  <a href="#中文说明">中文说明</a>
</p>

---

## Why Watch Video QA?

Static screenshots only check **settled states** — they miss transient animation defects. Even standard browser video recorders fail AI agents because multimodal models typically sample normal-speed video at **~1 FPS**, allowing 100ms–500ms flickers, jank, or layout jumps to fall completely between sampled frames.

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
At real-time 1&times; playback (1 FPS sampling), frame `00:00` shows the idle dashboard and frame `00:01` shows the settled modal — **the 140ms crimson flash & leftward jump fell completely between frames**. Running `inspect_clip(slowFactor: 6, includeContactSheet: true)` immediately exposed every single glitch frame with original millisecond timestamps (`t=0.955s`–`1.305s`):

![4x4 Contact Sheet catching 140ms crimson flash and horizontal jump](./assets/docs/contact-sheet-bug-demo.png)

### 2. Catching Web Audio Clipping & Verifying Trigger Sync
With `recordAudio: true` in headless Chrome, all 3 Web Audio SFX events were captured cleanly (`0.783s–1.188s` chime, `2.549s–2.873s` sawtooth buzz, `3.674s–4.105s` arpeggio). FFmpeg `analyze_audio` automatically flagged `maxVolumeDb: 0 dB` / `possibleClipping: true`, visually confirmed by the brick-walled center peak in the generated waveform:

![Audio Waveform exposing 0dB clipping block vs clean chime and arpeggio](./assets/docs/waveform-clipping-demo.png)

---

## Quick Start / 快速安装

### Prerequisites
- **Node.js &ge; 20**
- Any Chromium browser already installed (Chrome, Edge, Brave, or Playwright Chromium) — **zero extra browser or Playwright FFmpeg downloads required** (`ffmpeg-static`, `ffprobe-static`, and Windows WASAPI Loopback are all bundled).

### 1. Clone & Install

```bash
git clone https://github.com/mohanhanmo-hamu/antigravity-watch-video.git watch_video
cd watch_video
npm install
```

### 2. Enable Globally in Antigravity

- **Windows (PowerShell)**:
  ```powershell
  .\scripts\install-global.ps1
  # Uninstall anytime: .\scripts\install-global.ps1 -Uninstall
  ```
- **macOS / Linux**:
  ```bash
  ln -s "$(pwd)" ~/.gemini/config/plugins/watch-video
  ```

Antigravity automatically discovers and loads `watch-video` (its 14 MCP tools, `watch-video` Skill, and `AGENTS.md` routing rule) on the next conversation turn — no restart required.

### 3. Run End-to-End Verification

```bash
npm test
```

---

## Quality Presets & Audio Modes

The AI agent can autonomously choose capture quality, framerate, duration, and audio recording per test:

| Preset (`qualityPreset`) | Resolution | FPS | CRF | Best For |
| :--- | :--- | :---: | :---: | :--- |
| `draft` | `854x480` | `15` | `28` | Long multi-step user journeys (minimal tokens, ~0.04MB / 2s) |
| `balanced` *(default)* | `1280x720` | `30` | `23` | Everyday UI, animation, and audio QA |
| `high` | `1600x900` | `30` | `19` | Crisp typography, thin borders, subtle visual polish |
| `ultra` | `1920x1080` | `60` | `16` | 60fps micro-animations, Canvas/WebGL shaders, fast motion |

- **Web Audio**: Pass `recordAudio: true` to `start_web_recording` or `record_timed` to capture `AudioContext` + `<audio>`/`<video>` headlessly without leaking system audio.
- **Desktop Audio**: Pass `audioMode: "system"` (Windows WASAPI Loopback / Linux PulseAudio `*.monitor`), `"mic"`, or `"dshow"` (with `list_audio_devices`).

---

## MCP Tools (14)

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

## 中文说明

### 插件解决了什么痛点？
1. **静态/低频截图看不见动效过程**：弹窗闪屏、缓动跳变、掉帧卡顿、层叠穿透和布局抖动往往只出现在过渡中的 100ms–500ms，稳态截图完全正常。
2. **原速录屏仍会被 ~1 FPS 采样漏掉**：把原速视频直接喂给模型，短促闪屏依然会落在两帧采样缝隙里。本插件通过 `inspect_clip` 先烧录原片毫秒时间戳再做 **4×–20× 慢动作拉伸** + **4×4 关键帧拼图**，把瞬态缺陷 100% 暴露出来。
3. **支持原生“听声音”验收**：Web 引擎可在无头浏览器内干净抓取网页音效与 `<video>/<audio>`；Desktop 引擎在 Windows 下自带零依赖 **WASAPI Loopback** 系统扬声器回环录音（无需开启“立体声混音”），并自动生成响度/削波/静音报告与可视化波形图，直接通过 Antigravity 内置 `read_file` 看视频、听音频、查波形。

### 环境变量（可选）
- `WATCH_VIDEO_BROWSER_PATH`：自定义 Chrome / Edge / Chromium 可执行文件路径
- `WATCH_VIDEO_FFMPEG_PATH` / `WATCH_VIDEO_FFPROBE_PATH`：自定义 FFmpeg / FFprobe 路径
- `WATCH_VIDEO_OUTPUT_DIR`：自定义录制产物默认保存目录

---

## License

MIT &copy; 2026 — See [LICENSE](./LICENSE) and [CHANGELOG.md](./CHANGELOG.md).
