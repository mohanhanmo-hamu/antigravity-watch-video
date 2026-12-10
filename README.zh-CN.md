<div align="center">
  <img src="https://raw.githubusercontent.com/mohanhanmo-hamu/antigravity-watch-video/main/assets/logo.svg" width="112" height="112" alt="Watch Video QA Logo" />
  <h1>Watch Video QA (<code>antigravity-watch-video</code>)</h1>
  <p>
    <strong>给 AI 编程 Agent 装上真正的眼睛和耳朵 —— 抓出截图和 1 FPS 录屏根本看不见的 140ms 动画闪屏与音频削波爆音。</strong><br/>
    双引擎“看视频 + 听声音” <strong>MCP Server</strong>（支持 <strong>Antigravity、Claude Code、Cursor、Gemini CLI、Codex 及任意 MCP 客户端</strong>）+ 完整 <strong>Antigravity 原生插件</strong>（含 Skill、路由规则与默认关闭的侧边栏播放器）。
  </p>

  <p>
    <a href="./README.md">English</a> &nbsp;|&nbsp; <strong>简体中文</strong>
  </p>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/Version-0.3.1-indigo.svg" alt="Version 0.3.1" />
    <img src="https://img.shields.io/badge/MCP-Antigravity%20%7C%20Claude%20Code%20%7C%20Cursor%20%7C%20Gemini-purple.svg" alt="MCP Server and Antigravity Plugin" />
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg" alt="Cross Platform" />
  </p>
</div>

---

## 为什么需要 Watch Video QA？

静态/低频截图只能验证**结束后的稳态画面**，根本看不见动画过渡过程中的闪屏、掉帧和布局抖动。哪怕用常规浏览器插件把测试录成视频，由于多模态大模型读原速视频时通常按 **~1 FPS** 抽帧，持续 100ms–500ms 的瞬态动画 Bug 依然会直接落在两帧采样缝隙里被漏掉。

> **通用 MCP + Antigravity 原生增强**：你既可以把它当成标准 **stdio MCP Server** 一键接入 Claude Code、Cursor、Claude Desktop、Gemini CLI 或 Codex；也可以作为完整插件装进 **Antigravity**（附带 Skill、路由规则与按需侧边栏播放器）。在 Antigravity 中它与内置浏览器**互补而不取代**——日常预览照旧使用内置浏览器，排查动画/音效/卡顿时按需调用 Web 无头引擎或 Desktop 后台模式录下原生窗口/内置浏览器预览区。

| 核心能力 | 低频静态截图 | `@playwright/mcp` 录屏 | 常规桌面录屏 MCP | **Watch Video QA (`v0.3.1`)** |
| :--- | :---: | :---: | :---: | :---: |
| **通用 MCP 客户端一键接入（`npx` / stdio）** | — | ✅ | 不一 | ✅（Antigravity、Claude Code、Cursor、Gemini CLI、Codex） |
| **Web 无头后台录屏（不抢焦点、不怕遮挡）** | ❌ | ✅ | ❌ | ✅（CDP `Page.startScreencast`，最高 60fps） |
| **桌面应用“真·后台防遮挡”单窗口录屏** | ❌ | ❌ | 极少 | ✅（Windows `PrintWindow(PW_RENDERFULLCONTENT)` 按 `HWND` 直抓，支持窗口内局部 `cropRect`） |
| **可与 `cua-driver` 零抢焦点协同（装不装都可用）** | ❌ | ❌ | ❌ | ✅（接 `cua-driver` `window_id/pid` 后台操控+后台录屏；未装亦可独立运行） |
| **彻底打破 ~1 FPS 视频采样盲区** | ❌ | ❌ | ❌ | ✅（**4&times;–20&times; 慢动作** + 烧录原片毫秒时间戳 + **N&times;M 关键帧拼图**） |
| **无头网页内录音（`AudioContext` + `<video>/<audio>`）** | ❌ | ❌ | ❌ | ✅（防漂移页面内 Audio Hook，不串本机杂音） |
| **按进程 PID 隔离的系统内录（防串音）** | ❌ | ❌ | ❌ | ✅（Windows 10/11 **WASAPI Process Loopback**，只录被测进程树声音 + 全系统回环） |
| **音频响度、削波爆音检测与波形图** | ❌ | ❌ | ❌ | ✅（`volumedetect` + `silencedetect` + 波形 PNG + `0.5&times;` 保音调慢听） |
| **Antigravity 原生侧边栏交互式回放器（默认关闭）** | ❌ | ❌ | ❌ | ✅（MCP App：逐帧步进、0.1&times;–2&times; 变速、点击波形跳转；**默认关闭，仅按需打开**） |

---

## 实拍效果对比

以下结果均通过 `npm test` 在内置音画缺陷靶场 [`test/fixtures/animation-bug-lab.html`](./test/fixtures/animation-bug-lab.html) 上端到端自动录制生成：

### 1. 抓出 1&times; 原速视频完全漏掉的 140ms 闪红 + 120px 位移 Bug
在 1&times; 原速视频（~1 FPS 采样）下，第 `00:00` 帧还是正常主界面，第 `00:01` 帧弹窗已经稳定居中，**中间 140ms 的弹窗闪红与向左跳变完全隐身**。调用 `inspect_clip(slowFactor: 6, includeContactSheet: true)` 后，每一帧异常都被带上原片毫秒时间戳（`t=0.955s`–`1.305s`）完整定格：

![4x4 关键帧拼图完整抓出 140ms 弹窗闪红与水平跳变](https://raw.githubusercontent.com/mohanhanmo-hamu/antigravity-watch-video/main/assets/docs/contact-sheet-bug-demo.png)

### 2. 抓出无头网页音效中的 0 dB 削波爆音并核对发声时机
开启 `recordAudio: true` 后，无头 Chrome 干净录下了全部 3 段 Web Audio 音效（`0.783s–1.188s` 双音提示、`2.549s–2.873s` 过载锯齿波爆音、`3.674s–4.105s` 三音琶音）。`analyze_audio` 自动报出 `maxVolumeDb: 0 dB / possibleClipping: true`，波形图中间顶满上下轨的削波砖墙块一目了然：

![音频波形图清晰对比正常提示音与中段 0dB 削波爆音](https://raw.githubusercontent.com/mohanhanmo-hamu/antigravity-watch-video/main/assets/docs/waveform-clipping-demo.png)

---

## 快速上手与安装

### 环境要求
- **Node.js &ge; 20**
- 本机已安装任意 Chromium 系浏览器（Chrome、Edge、Brave 或 Playwright Chromium）即可 —— **无需单独下载浏览器或 Playwright FFmpeg**。

### 方式 A：通过 `npx` 一键接入任意 MCP 客户端 *(Claude Code / Cursor / Claude Desktop / Gemini CLI / Codex)*

在你的 MCP 客户端配置中添加（如 Cursor `.cursor/mcp.json`、Claude Desktop `claude_desktop_config.json`、Gemini CLI `settings.json`）：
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

**Claude Code** 一行命令接入：
```bash
claude mcp add watch-video -- npx -y antigravity-watch-video
```

> 通过 `npx` 启动时，录制产物默认写入 `~/.watch-video/recordings`（可通过环境变量 `WATCH_VIDEO_OUTPUT_DIR` 自定义）。若想直接从源码运行，克隆后执行 `npm install`，再将命令指向 `node /绝对路径/antigravity-watch-video/bin/watch-video.mjs`。

### 方式 B：作为完整 Antigravity 原生插件安装 *(MCP + Skill + 路由规则 + 侧边栏播放器)*

#### 1. 直接克隆到 Antigravity 全局插件目录 *(Antigravity 最推荐)*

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

> 安装后无需重启 Antigravity，下一轮对话自动加载。Windows 下请勿把目录联接（Junction/软链接）放进全局插件目录；若在独立源码目录二次开发，改完运行 `.\scripts\install-global.ps1` 同步镜像即可。

#### 2. 使用 Antigravity CLI (`agy`) 安装
```bash
agy plugin install https://github.com/mohanhanmo-hamu/antigravity-watch-video
cd ~/.gemini/config/plugins/watch-video && npm install
```

#### 3. 在 Antigravity 对话框里“一句话代装”
```text
帮我把 https://github.com/mohanhanmo-hamu/antigravity-watch-video 克隆到 ~/.gemini/config/plugins/watch-video 并运行 npm install
```

#### 4. 单项目工作区隔离 / 团队共享
克隆到项目的 `.agents/plugins/watch-video` 并运行 `npm install`，或在 `.agents/plugins.json` 中指向插件父目录：
```json
{ "entries": [{ "path": "path/to/plugins-parent-dir" }] }
```

---

## 核心技术亮点 (`v0.3.1`)

1. **Windows 真·后台防遮挡录屏（`captureMode: "window_background"`）**：按 `hwnd` 或 `windowTitle` 直接抓取 DWM 离屏合成画面，**目标应用被其他窗口完全挡住也能清晰录屏、绝不抢焦点**（只需窗口未最小化）；支持窗口相对坐标 `cropRect`，可精准只录 Antigravity 侧边栏的内置浏览器预览区。
2. **按进程 PID 隔离录音（`audioMode: "process"` + `audioPid`）**：基于 Windows 10/11 原生 `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK`，只录被测应用进程树发出的声音，你在旁边听歌刷视频完全不串音（旧系统自动优雅回退全系统回环）。
3. **与 `cua-driver` 零抢焦点黄金搭档**：装了 `cua-driver` 时，`cua-driver` 后台 UIA 操控目标 App 并把 `window_id`（`hwnd`）和 `pid` 交给 `watch-video` 后台录画+隔离录声；未装 `cua-driver` 时本插件完全独立工作，无任何强依赖。
4. **默认关闭的 Antigravity MCP App 侧边栏回放器（`open_video_player`）**：正常录屏与 `stop_recording` / `inspect_clip` **绝不自动弹窗**；仅当你主动要求预览，或在侧边栏 `+` 菜单手动点击 **Watch Video Player** 时，才以流式分片加载视频、慢动作切片、关键帧拼图和可点击跳转的波形图。

---

## 画质预设与录音模式

| 画质预设 (`qualityPreset`) | 分辨率 | 帧率 | CRF | 适用场景 |
| :--- | :--- | :---: | :---: | :--- |
| `draft` | `854x480` | `15` | `28` | 长流程多步验收（极致省 Token，2 秒仅约 40KB） |
| `balanced` *(默认)* | `1280x720` | `30` | `23` | 日常动画、交互与音画同步 QA |
| `high` | `1600x900` | `30` | `19` | 细腻字体、细边框、玻璃态与色彩过渡检查 |
| `ultra` | `1920x1080` | `60` | `16` | 60fps 微动效、Canvas/WebGL 着色器与高速运动 |

---

## MCP 工具清单（15 个模型工具 + 2 个隐藏 UI 流式工具）

| 工具名 | 引擎 / 职责 | 核心能力 |
| :--- | :--- | :--- |
| `check_environment` | 环境诊断 | 检查浏览器、FFmpeg/FFprobe、后台窗口捕获、按进程录音、画质预设与播放器状态 |
| `list_windows` | Desktop | 枚举可见桌面窗口及其 `hwnd`、`pid` 与 DPI 物理坐标 |
| `list_audio_devices` | 音频 | 枚举系统回环（WASAPI）、按进程隔离回环与麦克风/DirectShow 设备 |
| `start_web_recording` | Web | 启动 Playwright + CDP 无头录屏（支持 `qualityPreset`、`targetFps`、`recordAudio` 与视觉 HUD） |
| `run_web_actions` | Web | 批量执行交互步骤并返回精确视频时间轴 |
| `start_desktop_recording` | Desktop | 启动后台防遮挡窗口录屏（默认 `window_background`，支持 `hwnd`、`cropRect`、`audioMode: "process"\|"system"\|"mic"\|"dshow"`、`audioPid`） |
| `record_timed` | 双引擎通用 | 一键定时录制（指定 `engine`、`durationSec`、`qualityPreset` 与音频开关，单次调用完成录制与导出） |
| `add_marker` | 通用 | 录制过程中插入命名时间书签 |
| `stop_recording` | 通用 | 导出 H.264 MP4（自动混流音轨）、音频诊断报告与波形 PNG（**绝不自动弹播放器**） |
| `inspect_clip` | 深度精查 | 输出 **4&times;–20&times; 慢动作 MP4（带原片时间戳）+ N&times;M 关键帧拼图 + 切片 MP3（支持 `0.5&times;` 保音调）+ 片段波形图** |
| `analyze_audio` | 音频诊断 | 响度/削波/静音与发声区间检测 + 波形 PNG + 可选 MP3 导出 |
| `probe_video` | 媒体诊断 | 查看音视频流元数据与 1 FPS 采样建议 |
| `list_sessions` | 会话管理 | 查看活跃及近期完成的会话与产物路径 |
| `cleanup_recordings` | 磁盘管理 | 清理历史录制目录，保留最近 N 次 |
| `open_video_player` | **按需 UI 回放** | **默认关闭**：仅在用户明确要求预览或从侧边栏 `+` 菜单手动打开时，渲染交互式逐帧/波形检视器 |

---

## 运行测试与二次开发

```bash
npm run build:ui   # 重新打包单文件 MCP App 播放器 (ui/dist/player.html)
npm test           # 运行完整端到端 MCP 测试（含 CLI 入口、Web 音画、MCP App 分片流、按 PID 录音与真实窗口后台录屏）
```

### 可选环境变量
- `WATCH_VIDEO_BROWSER_PATH` / `WATCH_VIDEO_FFMPEG_PATH` / `WATCH_VIDEO_FFPROBE_PATH`
- `WATCH_VIDEO_OUTPUT_DIR`：自定义默认录制目录
- `WATCH_VIDEO_PLAYER_HTML`：开发调试自定义播放器 HTML 路径

---

## 开源协议

MIT &copy; 2026 [mohanhanmo-hamu](https://github.com/mohanhanmo-hamu) — 详见 [LICENSE](./LICENSE) 与 [CHANGELOG.md](./CHANGELOG.md)。
