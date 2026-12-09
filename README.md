<p align="center">
  <img src="./assets/logo.svg" width="108" height="108" alt="Watch Video QA Logo" />
</p>

<h1 align="center">Watch Video QA (<code>watch-video</code> v0.2.0)</h1>

<p align="center">
  <strong>Dual-engine video &amp; audio recording + slow-motion visual QA plugin for Google Antigravity / Gemini.</strong><br/>
  让 Gemini 原生“看视频 + 听声音 + 查慢动作 + 看波形图”，精准捕捉动画闪烁、卡顿掉帧、布局抖动、音效缺失、削波爆音与音画不同步。
</p>

## 核心特性（v0.2.0）

- **双引擎录屏 + 录音**
  - **Web 引擎（Playwright + CDP `Page.startScreencast` + 页面内 Audio Hook）**：后台无头运行、零遮挡、无需单独下载 Playwright FFmpeg；内置无侵入 Shadow DOM 视觉探针（虚拟光标、点击涟漪、实时 `rAF` 毫秒时钟/FPS HUD、步骤横幅）以及**页面内音频捕获**（`recordAudio: true` 可在无头模式下干净录制 `AudioContext` 与 `<audio>`/`<video>` 音轨，不串入本机其他软件声音）。
  - **Desktop 引擎（FFmpeg `gdigrab` / `avfoundation` / `x11grab` + 系统回环录音）**：支持全屏、自定义区域、DPI 感知窗口边界录制（Windows 默认 `window_bounds` 防 Electron/GPU 黑屏），**Windows 内置零依赖 WASAPI Loopback 捕获扬声器系统音频**（无需启用“立体声混音”），同时支持 `dshow` / `avfoundation` / `pulse` 麦克风或虚拟声卡设备。
- **模型自主选画质、帧率与时长**
  - 4 档画质预设 `qualityPreset`（同时支持单项参数覆盖）：
    - `draft`：`854×480` / `15fps` / `crf 28`（长流程低 Token）
    - `balanced`：`1280×720` / `30fps` / `crf 23`（默认日常 QA）
    - `high`：`1600×900` / `30fps` / `crf 19`（细腻字体/微动效）
    - `ultra`：`1920×1080` / `60fps` / `crf 16`（60fps 高帧率动效/WebGL）
  - 支持一次性定时录制工具 `record_timed`（直接传 `durationSec` 一步录完并导出）与多轮交互录制（`start_*` → `run_web_actions` → `stop_recording`）。
- **打破 1 FPS 视觉与听觉盲区**
  - `inspect_clip`：任意 `[startSec, endSec]` 区间导出 **4×–20× 慢动作 MP4（带原片真实毫秒时间戳烧录）+ N×M 关键帧 Contact Sheet PNG + 独立切片 MP3（支持 `atempo=0.5` 保音调慢听）+ 片段波形图**。
  - `analyze_audio`：FFmpeg `volumedetect` / `silencedetect` 自动检测平均/峰值响度、削波爆音（`possibleClipping`）、静音区间与精确有声时段，并渲染高对比度波形图 `waveform.png`。

## 快速安装与启用

```powershell
cd watch_video
npm install
.\scripts\install-global.ps1   # 联接挂载到 ~/.gemini/config/plugins/watch-video（卸载传 -Uninstall）
```

> 零额外二进制依赖：自动发现本机 Chrome / Edge / Playwright Chromium，并自带 `ffmpeg-static`、`ffprobe-static` 与原生 Windows WASAPI Loopback 模块。

## MCP 工具清单（14 个）

| 工具名 | 引擎/用途 | 核心能力 |
| :--- | :--- | :--- |
| `check_environment` | 诊断 | 检查浏览器、FFmpeg/FFprobe、系统录音能力、画质预设与活跃会话 |
| `list_windows` | Desktop | 枚举可见桌面窗口及其 DPI 物理像素坐标 |
| `list_audio_devices` | Audio | 列出系统回环（WASAPI / Pulse monitor）与麦克风/DirectShow 设备 |
| `start_web_recording` | Web | 启动 Web 录制会话（可选 `qualityPreset`、`targetFps`、`recordAudio`、HUD 开关） |
| `run_web_actions` | Web | 批量执行交互步骤（`goto`/`click`/`hover`/`type`/`scroll`/`drag`/`wait`/`marker` 等）并记录精确时间轴 |
| `start_desktop_recording` | Desktop | 启动桌面/窗口/区域录制（可选 `qualityPreset`、`fps`、`audioMode: "none"\|"system"\|"mic"\|"dshow"`） |
| `record_timed` | 通用 | 单次定时录制（指定 `engine`、`durationSec`、`qualityPreset` 与音频开关，一步录完导出） |
| `add_marker` | 通用 | 在录制过程中插入命名时间书签 |
| `stop_recording` | 通用 | 导出 H.264 MP4（自动混流音轨）、可选导出独立 MP3、自动生成音频诊断与波形图 |
| `inspect_clip` | 精查 | 输出慢动作 MP4（带原片时间戳）+ N×M Contact Sheet PNG + 切片音频 MP3（支持 `0.5×` 保音调）+ 片段波形图 |
| `analyze_audio` | 音频分析 | 响度/峰值/削波/静音与活跃发声区间检测 + 波形 PNG + 可选 MP3 导出 |
| `probe_video` | 诊断 | 查看视频/音频流元数据、编码与 1 FPS 采样建议 |
| `list_sessions` | 管理 | 查看活跃及近期完成的会话与产物路径 |
| `cleanup_recordings` | 管理 | 按保留数量清理历史录制目录 |

## 运行端到端测试

```powershell
npm test
```

测试脚本通过真实 MCP Stdio 协议驱动内置动画与音效靶场 `test/fixtures/animation-bug-lab.html`，端到端验证：
- 14 个 MCP 工具与音频设备枚举；
- Web 引擎 `recordAudio: true` 捕获 Web Audio 音轨、自动混流 MP4、导出 MP3 与波形图，并自动检出埋藏的削波爆音（`possibleClipping: true`）；
- `inspect_clip` 生成 6× 慢动作 MP4 + 4×4 关键帧拼图 + 0.5× 保音调慢放音频 + 片段波形图；
- `record_timed` 在 `draft` 档位导出 854×480 @ 15fps 精简视频；
- Windows WASAPI Loopback 原生系统录音模块直测验证。

## 版本历史

遵循 [SemVer](https://semver.org/)，详见 [CHANGELOG.md](./CHANGELOG.md)。
