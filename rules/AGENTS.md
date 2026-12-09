# Watch Video QA Routing Rule

When the user asks to test, inspect, debug, or verify **UI animations, transitions, motion smoothness, Canvas/WebGL rendering, video playback, scroll choreography, hover/drag micro-interactions, or visual regressions across time**:

1. Activate and follow the `watch-video` skill instead of relying solely on low-frequency static screenshots.
2. For web/localhost/HTML pages, prefer the `watch-video` MCP Web Engine (`start_web_recording` -> `run_web_actions` -> `stop_recording`).
3. For native desktop apps, Electron windows, games, or recording an existing visible window (including Antigravity's built-in browser pane), use the `watch-video` MCP Desktop Engine (`list_windows` -> `start_desktop_recording` -> `stop_recording`).
4. Always watch exported `.mp4` recordings natively using `read_file`, and use `inspect_clip` (slow-motion video + contact sheet) on every key animation interval to catch sub-second glitches that 1 FPS sampling can miss.
