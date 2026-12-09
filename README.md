# Watch Video QA (`watch-video`)

> Dual-engine video recording & slow-motion visual QA plugin for **Google Antigravity / Gemini**.  
> 让 Gemini 不再局限于低频静态截图，而是原生“看视频”+“慢动作逐帧复核”，精准捕捉动画闪烁、卡顿掉帧、布局抖动、层叠穿透与音画/过渡异常。

## 为什么做这个插件？

1. **静态/低频截图看不见瞬态动画 Bug**：很多 100ms–500ms 的闪屏、元素跳变、缓动异常、掉帧卡顿，在交互结束后的稳态截图中完全正常。
2. **原生看视频存在 ~1 FPS 采样盲区**：哪怕把测试过程录成原速 MP4 直接喂给模型，140ms 的异常依然可能落在两帧采样之间被完全跳过。
3. **双引擎 + 慢动作切片 + 关键帧拼图**：
   - **Web 引擎（Playwright + CDP `Page.startScreencast`）**：后台无头运行、不抢焦点、零遮挡、无需单独下载 Playwright FFmpeg；内置无侵入 Shadow DOM 视觉探针（虚拟光标、点击波纹、实时 rAF 毫秒计时器与 FPS 仪表、当前步骤横幅），同步采集 Console / PageError / Network 错误时间线。
   - **Desktop 引擎（FFmpeg `gdigrab` / `avfoundation` / `x11grab`）**：支持全屏、自定义区域与 DPI 感知窗口边界录制（Windows 默认使用 `window_bounds` 区域截取，彻底避开 Electron / Chrome / DirectX 窗口在 GDI 模式下的黑屏问题），可录制原生桌面 App、游戏、模拟器或 Antigravity 内置浏览器面板。
   - **慢动作精查 (`inspect_clip`)**：对任意 `[startSec, endSec]` 区间执行 **4×–20× 时间拉伸慢放**（先烧录原片真实毫秒时间戳再拉慢）并输出 **N×M 关键帧网格拼图（Contact Sheet PNG）**，用纯本地 FFmpeg 彻底打破 1 FPS 视觉采样盲区。

## 目录结构

```text
watch_video/
├── plugin.json                     # Antigravity 插件清单
├── mcp_config.json                 # 本地 Stdio MCP Server 配置
├── package.json                    # Node ESM 依赖（含 ffmpeg-static / ffprobe-static）
├── assets/logo.svg                 # 插件图标
├── rules/AGENTS.md                 # 动画/视觉流畅度验收自动路由规则
├── skills/watch-video/SKILL.md     # Gemini 视觉 QA 两阶段审查 SOP
├── src/
│   ├── mcp-server.mjs              # 11 个 MCP 工具入口
│   ├── session-manager.mjs         # 会话状态管理与退出优雅清理
│   ├── engines/
│   │   ├── web-engine.mjs          # Playwright + CDP 逐帧录制与交互执行器
│   │   └── desktop-engine.mjs      # 跨平台 FFmpeg 桌面/窗口录制与窗口枚举
│   ├── media/
│   │   ├── ffmpeg-resolver.mjs     # 自动解析系统或内置 ffmpeg-static / ffprobe-static
│   │   └── video-processor.mjs     # MP4 转码、时间戳烧录、慢动作切片、Contact Sheet 生成
│   ├── overlay/
│   │   └── telemetry-script.mjs    # 页面内虚拟光标、点击涟漪、毫秒/FPS HUD 注入脚本
│   └── utils/paths.mjs             # 录制输出路径与会话目录工具
├── scripts/
│   └── install-global.ps1          # 一键挂载到 ~/.gemini/config/plugins/watch-video
└── test/
    ├── fixtures/animation-bug-lab.html  # 内置 3 类瞬态动画 Bug 的测试靶场
    └── smoke-test.mjs              # 端到端 MCP 协议自动化测试
```

## 快速安装与启用

### 1. 安装依赖

```powershell
cd watch_video
npm install
```

> 零额外二进制配置：插件自动复用本机 Chrome / Edge / Playwright Chromium，并自带 `ffmpeg-static` 与 `ffprobe-static`。如需指定自定义浏览器或 FFmpeg，可配置环境变量 `WATCH_VIDEO_BROWSER_PATH`、`WATCH_VIDEO_FFMPEG_PATH`、`WATCH_VIDEO_OUTPUT_DIR`。

### 2. 在 Antigravity 中加载插件

任选一种方式：

- **方式 A（推荐，全局生效）**：运行脚本以目录联接（Junction）方式挂载到 `~/.gemini/config/plugins/watch-video`（源码修改实时生效）：
  ```powershell
  .\scripts\install-global.ps1
  ```
- **方式 B（仅当前工作区生效）**：在工作区 `.agents/plugins.json` 中注册父目录，或将本目录放进 `.agents/plugins/watch-video/`。

加载后无需重启，下一轮对话即可在 Antigravity 中自动发现 `watch-video` 插件、Skill 和 MCP 工具。

## MCP 工具清单（11 个）

| 工具名 | 引擎/用途 | 核心能力 |
| :--- | :--- | :--- |
| `check_environment` | 诊断 | 检查浏览器路径、FFmpeg/FFprobe 能力、设备支持与活跃会话 |
| `list_windows` | Desktop | 枚举可见桌面窗口及其 DPI 物理像素坐标 |
| `start_web_recording` | Web | 启动 Playwright + CDP 逐帧录制会话，注入光标/点击波纹/FPS HUD |
| `run_web_actions` | Web | 批量执行 `goto`/`click`/`hover`/`type`/`press`/`scroll`/`drag`/`wait`/`evaluate`/`marker` 并返回精确视频时间轴 |
| `start_desktop_recording` | Desktop | 启动 FFmpeg 屏幕/窗口/区域录制（`auto` / `screen` / `region` / `window_bounds` / `window_gdi`） |
| `add_marker` | 通用 | 在录制过程中打命名时间书签 |
| `stop_recording` | 通用 | 优雅封装 H.264 MP4（支持 `slowFactor`、`burnTimestamp`、`trimStatic`、`maxWidth`）并写入 `session-report.json` |
| `inspect_clip` | 核心分析 | 截取 `[startSec, endSec]` 生成 **慢动作 MP4（带原片真实时间戳）+ N×M 关键帧 Contact Sheet PNG**，支持区域 `crop` 放大 |
| `probe_video` | 分析 | 使用 FFprobe 查看分辨率、帧率、时长、体积并给出慢动作倍数建议 |
| `list_sessions` | 管理 | 查看正在录制与近期完成的会话及视频路径 |
| `cleanup_recordings` | 管理 | 清理历史录制文件夹，保留最近 N 次记录 |

## 运行端到端测试

```powershell
npm test
```

测试脚本会通过真实 MCP Stdio 协议启动 `src/mcp-server.mjs`，打开内置动画靶场 `test/fixtures/animation-bug-lab.html`，自动执行交互录屏、导出全流程 MP4、围绕弹窗动画生成 6× 慢动作切片与 4×4 关键帧网格拼图，并验证 Desktop 引擎与视频元数据探测。

> **关于 Windows 终端沙箱说明**：在受限沙箱终端（如 Antigravity 的 `run_command` 沙箱）中运行 `npm test` 时，Windows 会以 `ERROR_ACCESS_DENIED (error 5)` 禁止终端子进程访问宿主机桌面句柄，测试会自动跳过桌面实时抓取并提示说明；当插件通过 Antigravity `mcp_config.json` 在正常交互桌面下启动时，`list_windows` 和 `start_desktop_recording` 可完整抓取桌面与窗口画面。

## 版本管理规范

本项目遵循 [Semantic Versioning (SemVer)](https://semver.org/)，变更记录维护在 [CHANGELOG.md](./CHANGELOG.md)。
