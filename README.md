<div align="center">
  <img src="./assets/logo.svg" width="112" height="112" alt="Watch Video QA Logo" />
  <h1>Antigravity Watch Video (<code>watch-video</code>)</h1>
  <p>
    <strong>面向 Google Antigravity 与 Gemini 的双引擎“看视频 + 听声音”慢动作 QA 插件。</strong><br/>
    给 AI Agent 装上真正的眼睛和耳朵 —— 原生观看测试录屏、试听界面音效、复核 6&times; 慢动作切片、4&times;4 时间戳关键帧拼图与音频削波波形图。
  </p>

  <p>
    <strong>简体中文</strong> &nbsp;|&nbsp; <a href="./README.en.md">English</a>
  </p>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/Version-0.2.0-indigo.svg" alt="Version 0.2.0" />
    <img src="https://img.shields.io/badge/Antigravity-Plugin%20(MCP%20%2B%20Skill%20%2B%20Rule)-purple.svg" alt="Antigravity Plugin" />
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg" alt="Cross Platform" />
  </p>
</div>

---

## 为什么需要 Watch Video QA？

静态/低频截图只能验证**结束后的稳态画面**，根本看不见动画过渡过程中的闪屏、掉帧和布局抖动。哪怕用常规浏览器插件把测试录成视频，由于多模态大模型读原速视频时通常按 **~1 FPS** 抽帧，持续 100ms–500ms 的瞬态动画 Bug 依然会直接落在两帧采样缝隙里被漏掉。

| 核心能力 | 低频静态截图 | `@playwright/mcp` 录屏 | 常规桌面录屏 MCP | **Watch Video QA (`v0.2.0`)** |
| :--- | :---: | :---: | :---: | :---: |
| **Web 无头后台录屏（不怕窗口遮挡）** | ❌ | ✅ | ❌ | ✅（CDP `Page.startScreencast`，最高 60fps） |
| **桌面 App / Electron / 游戏 / 内置浏览器录屏** | ❌ | ❌ | ✅ | ✅（FFmpeg `gdigrab` / `avfoundation` / `x11grab` + DPI 感知边界） |
| **彻底打破 ~1 FPS 视频采样盲区** | ❌ | ❌ | ❌ | ✅（**4&times;–20&times; 慢动作** + 烧录原片毫秒时间戳 + **N&times;M 关键帧拼图**） |
| **页面内可观测 HUD（虚拟光标 / 点击涟漪 / 实时 rAF FPS）** | ❌ | 部分支持 | ❌ | ✅（Shadow DOM 零侵入视觉探针） |
| **无头网页内录音（`AudioContext` + `<video>/<audio>`）** | ❌ | ❌ | ❌ | ✅（防漂移页面内 Audio Hook，完全不串本机杂音） |
| **系统扬声器内录（Windows WASAPI Loopback）** | ❌ | ❌ | 极少 | ✅（零依赖 C# WASAPI，无需开启“立体声混音”） |
| **音频响度、削波爆音检测与波形图** | ❌ | ❌ | ❌ | ✅（`volumedetect` + `silencedetect` + 波形 PNG + `0.5&times;` 保音调慢听） |
| **模型自主选画质档位与定时一键录制** | ❌ | ❌ | ❌ | ✅（`draft` / `balanced` / `high` / `ultra` + `record_timed`） |
| **零额外 API Key（直连 Antigravity 原生 `read_file`）** | ✅ | ✅ | ✅ | ✅ + 内置 QA `SKILL.md` 审查规范与 `AGENTS.md` 路由规则 |

---

## 实拍效果对比

以下结果均通过 `npm test` 在内置音画缺陷靶场 [`test/fixtures/animation-bug-lab.html`](./test/fixtures/animation-bug-lab.html) 上端到端自动录制生成：

### 1. 抓出 1&times; 原速视频完全漏掉的 140ms 闪红 + 120px 位移 Bug
在 1&times; 原速视频（~1 FPS 采样）下，第 `00:00` 帧还是正常主界面，第 `00:01` 帧弹窗已经稳定居中，**中间 140ms 的弹窗闪红与向左跳变完全隐身**。调用 `inspect_clip(slowFactor: 6, includeContactSheet: true)` 后，每一帧异常都被带上原片毫秒时间戳（`t=0.955s`–`1.305s`）完整定格：

![4x4 关键帧拼图完整抓出 140ms 弹窗闪红与水平跳变](./assets/docs/contact-sheet-bug-demo.png)

### 2. 抓出无头网页音效中的 0 dB 削波爆音并核对发声时机
开启 `recordAudio: true` 后，无头 Chrome 干净录下了全部 3 段 Web Audio 音效（`0.783s–1.188s` 双音提示、`2.549s–2.873s` 过载锯齿波爆音、`3.674s–4.105s` 三音琶音）。`analyze_audio` 自动报出 `maxVolumeDb: 0 dB / possibleClipping: true`，波形图中间顶满上下轨的削波砖墙块一目了然：

![音频波形图清晰对比正常提示音与中段 0dB 削波爆音](./assets/docs/waveform-clipping-demo.png)

---

## 安装方式（5 种任选）

### 环境要求
- **Node.js &ge; 20**
- 本机已安装任意 Chromium 系浏览器（Chrome、Edge、Brave 或 Playwright Chromium）即可 —— **无需单独下载浏览器或 Playwright FFmpeg**（插件自带 `ffmpeg-static`、`ffprobe-static` 与零依赖 Windows WASAPI Loopback 模块）。

### 方式一：直接克隆到 Antigravity 全局插件目录 *(最推荐，一步到位)*

直接把仓库克隆进 `~/.gemini/config/plugins/watch-video` 并安装依赖即可，无需运行额外脚本：

**Windows (PowerShell)：**
```powershell
git clone https://github.com/mohanhanmo-hamu/antigravity-watch-video.git "$HOME\.gemini\config\plugins\watch-video"
cd "$HOME\.gemini\config\plugins\watch-video"
npm install
```

**macOS / Linux：**
```bash
git clone https://github.com/mohanhanmo-hamu/antigravity-watch-video.git ~/.gemini/config/plugins/watch-video
cd ~/.gemini/config/plugins/watch-video && npm install
```

> 安装后无需重启 Antigravity，下一轮对话会自动加载插件、14 个 MCP 工具与 Skill。  
> *（提示：Windows 下请勿使用目录联接 Junction/软链接放进全局插件目录，Antigravity 插件扫描器会跳过重解析点；如果你在独立源码目录二次开发，改完后直接运行 `.\scripts\install-global.ps1` 同步镜像即可。）*

### 方式二：使用 Antigravity CLI (`agy`) 安装

如果本机已安装 `agy` 命令行工具：

```bash
agy plugin install https://github.com/mohanhanmo-hamu/antigravity-watch-video
cd ~/.gemini/config/plugins/watch-video && npm install
```

### 方式三：在 Antigravity 对话框里“一句话代装”

懒得开终端的话，直接把下面这句话发给 Antigravity：

```text
帮我把 https://github.com/mohanhanmo-hamu/antigravity-watch-video 克隆到 ~/.gemini/config/plugins/watch-video 并运行 npm install
```

### 方式四：仅在单个项目工作区启用（项目隔离 / 团队共享）

把仓库克隆到项目的 `.agents/plugins/watch-video` 并运行 `npm install`；或者在 `.agents/plugins.json` 中指向外部插件父目录：

```json
{
  "entries": [
    { "path": "path/to/plugins-parent-dir" }
  ]
}
```

### 方式五：作为标准 MCP Server 接入其他 AI 客户端（Claude Desktop / Cursor / Gemini CLI 等）

克隆到任意目录并运行 `npm install`，然后在对应客户端的 MCP 配置文件中添加：

```json
{
  "mcpServers": {
    "watch-video": {
      "command": "node",
      "args": ["/绝对路径/antigravity-watch-video/src/mcp-server.mjs"]
    }
  }
}
```

---

## 模型自主画质预设与录音模式

模型可根据测试目标动态选择清晰度、帧率、时长与录音方式（同时支持传参单独覆盖）：

| 画质预设 (`qualityPreset`) | 分辨率 | 帧率 | CRF | 适用场景 |
| :--- | :--- | :---: | :---: | :--- |
| `draft` | `854x480` | `15` | `28` | 长流程多步验收（极致省 Token，2 秒仅约 40KB） |
| `balanced` *(默认)* | `1280x720` | `30` | `23` | 日常动画、交互与音画同步 QA |
| `high` | `1600x900` | `30` | `19` | 细腻字体、细边框、玻璃态与色彩过渡检查 |
| `ultra` | `1920x1080` | `60` | `16` | 60fps 微动效、Canvas/WebGL 着色器与高速运动 |

- **Web 录音**：调用 `start_web_recording` 或 `record_timed` 时传 `recordAudio: true`，即可在无头浏览器内干净录制 `AudioContext` 与 `<audio>`/`<video>` 声音，不混入系统其他软件声音。
- **Desktop 录音**：传 `audioMode: "system"`（Windows 自动启用 WASAPI Loopback 录扬声器，Linux 自动用 PulseAudio `*.monitor`），或 `"mic"` / `"dshow"`（先调 `list_audio_devices` 查看设备列表）。

---

## MCP 工具清单（共 14 个）

| 工具名 | 引擎 / 职责 | 核心能力 |
| :--- | :--- | :--- |
| `check_environment` | 环境诊断 | 检查浏览器路径、FFmpeg/FFprobe 能力、录音设备、画质预设与活跃会话 |
| `list_windows` | Desktop | 枚举可见桌面窗口及其 DPI 感知的精确物理像素坐标 |
| `list_audio_devices` | 音频 | 枚举系统回环（WASAPI / Pulse monitor）与麦克风/DirectShow 音频设备 |
| `start_web_recording` | Web | 启动 Playwright + CDP 录屏会话（可选 `qualityPreset`、`targetFps`、`recordAudio` 与视觉探针 HUD） |
| `run_web_actions` | Web | 批量执行 `goto`/`click`/`hover`/`type`/`press`/`scroll`/`drag`/`wait`/`evaluate`/`marker`/`set_viewport` 并返回精确视频时间轴 |
| `start_desktop_recording` | Desktop | 启动 FFmpeg 屏幕/区域/DPI 窗口边界录制（`window_bounds` 规避 Electron/GPU 窗口黑屏）+ 可选系统/麦克风录音 |
| `record_timed` | 双引擎通用 | 一键定时录制（指定 `engine`、`durationSec`、`qualityPreset` 与录音开关，单次调用完成录制与导出） |
| `add_marker` | 通用 | 在录制过程中插入命名时间书签，方便后续精准切片 |
| `stop_recording` | 通用 | 导出 Gemini 原生可读的 H.264 MP4（自动音画混流）、可选导出独立 MP3、自动输出音频诊断报告、波形 PNG 与 `session-report.json` |
| `inspect_clip` | 深度精查 | 截取 `[startSec, endSec]` 生成 **4&times;–20&times; 慢动作 MP4（带原片真实毫秒时间戳）+ N&times;M 关键帧 Contact Sheet PNG + 独立切片 MP3（支持 `audioTempo: 0.5` 保音调慢听）+ 片段波形图**，支持 `crop` 局部放大 |
| `analyze_audio` | 音频诊断 | 运行 `volumedetect` + `silencedetect`，输出平均/峰值响度、削波告警、静音与精确发声区间，渲染波形 PNG 并可选导出 MP3 |
| `probe_video` | 媒体诊断 | 查看音视频时长、分辨率、帧率、编码与 1 FPS 采样建议 |
| `list_sessions` | 会话管理 | 查看正在录制与近期完成的会话及文件产物路径 |
| `cleanup_recordings` | 磁盘管理 | 清理旧录制目录，仅保留最近 N 次测试记录 |

---

## 可选环境变量

- `WATCH_VIDEO_BROWSER_PATH`：指定自定义 Chrome / Edge / Chromium 可执行文件路径
- `WATCH_VIDEO_FFMPEG_PATH` / `WATCH_VIDEO_FFPROBE_PATH`：指定自定义 FFmpeg / FFprobe 路径
- `WATCH_VIDEO_OUTPUT_DIR`：指定录制产物的默认输出目录

## 运行测试与本地开发

```bash
npm test
```

端到端自动化测试会通过真实 MCP Stdio 协议驱动内置靶场 `test/fixtures/animation-bug-lab.html`，完整验证 14 个工具、Web 页面内录音与削波检测、6&times; 慢动作 + 4&times;4 关键帧拼图 + `0.5&times;` 音频切片、`draft` 档位定时录制以及 Windows WASAPI Loopback 原生系统录音。

---

## 开源协议

MIT &copy; 2026 [mohanhanmo-hamu](https://github.com/mohanhanmo-hamu) — 详见 [LICENSE](./LICENSE) 与 [CHANGELOG.md](./CHANGELOG.md)。
