import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { SessionManager } from './session-manager.mjs';
import { getFfmpegCapabilities } from './media/ffmpeg-resolver.mjs';
import { exportRecording, inspectClip, probeVideo } from './media/video-processor.mjs';
import {
  resolveBrowserExecutable,
  runWebActions,
  startWebSession,
  stopWebSession,
} from './engines/web-engine.mjs';
import {
  addDesktopMarker,
  listDesktopWindows,
  startDesktopSession,
  stopDesktopSession,
} from './engines/desktop-engine.mjs';
import {
  createSessionPaths,
  getDefaultRecordingsRoot,
  PLUGIN_ROOT,
} from './utils/paths.mjs';

const sessions = new SessionManager();

const server = new McpServer({
  name: 'watch-video',
  version: '0.1.0',
});

function okJson(data) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errJson(err) {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(
          {
            error: String(err?.message || err),
          },
          null,
          2
        ),
      },
    ],
  };
}

// 1. check_environment
server.tool(
  'check_environment',
  'Inspect available recording backends: Chromium/Chrome/Edge browser executable for the Web engine, FFmpeg/FFprobe binaries and capture devices for the Desktop engine, and active sessions.',
  {},
  async () => {
    try {
      const ffmpeg = getFfmpegCapabilities(true);
      const browser = resolveBrowserExecutable();
      return okJson({
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        pluginRoot: PLUGIN_ROOT,
        defaultRecordingsRoot: getDefaultRecordingsRoot(),
        webEngine: {
          ready: Boolean(browser.path),
          browserPath: browser.path,
          browserSource: browser.source,
        },
        desktopEngine: {
          ready: Boolean(
            ffmpeg.ffmpegPath &&
              ((process.platform === 'win32' && ffmpeg.devices.gdigrab) ||
                (process.platform === 'darwin' && ffmpeg.devices.avfoundation) ||
                (process.platform === 'linux' && ffmpeg.devices.x11grab))
          ),
          ffmpegPath: ffmpeg.ffmpegPath,
          ffmpegSource: ffmpeg.ffmpegSource,
          ffprobePath: ffmpeg.ffprobePath,
          ffprobeSource: ffmpeg.ffprobeSource,
          ffmpegVersion: ffmpeg.version,
          hasLibx264: ffmpeg.hasLibx264,
          hasDrawtext: ffmpeg.hasDrawtext,
          defaultFontFile: ffmpeg.defaultFontFile,
          devices: ffmpeg.devices,
        },
        sessions: sessions.listAll(),
      });
    } catch (err) {
      return errJson(err);
    }
  }
);

// 2. list_windows
server.tool(
  'list_windows',
  'Enumerate visible desktop windows with DPI-accurate physical bounding rectangles so you can target an exact app window (Electron, Antigravity, IDE, game, simulator) for desktop recording.',
  {
    filter: z
      .string()
      .optional()
      .describe('Optional case-insensitive substring filter matching window title or process name.'),
  },
  async ({ filter }) => {
    try {
      const windows = await listDesktopWindows(filter || '');
      return okJson({
        platform: process.platform,
        count: windows.length,
        windows,
      });
    } catch (err) {
      return errJson(err);
    }
  }
);

// 3. start_web_recording
server.tool(
  'start_web_recording',
  'Start a Playwright Web recording session with optional visual telemetry overlay (virtual cursor, click ripple rings, live rAF FPS & millisecond timer, step banner) and console/error capture.',
  {
    url: z.string().optional().describe('Optional URL (http/https/file) to navigate to immediately.'),
    label: z.string().optional().describe('Short label used in the recording session folder name.'),
    width: z.number().int().min(320).max(3840).optional().default(1280).describe('Viewport width in CSS pixels.'),
    height: z.number().int().min(240).max(2160).optional().default(720).describe('Viewport height in CSS pixels.'),
    headless: z.boolean().optional().default(true).describe('Run browser headless (true) or visible window (false).'),
    waitUntil: z
      .enum(['load', 'domcontentloaded', 'networkidle', 'commit'])
      .optional()
      .default('load'),
    showCursor: z.boolean().optional().default(true).describe('Render visible virtual mouse cursor in the recording.'),
    showClicks: z.boolean().optional().default(true).describe('Render expanding ripple rings on clicks.'),
    showHud: z.boolean().optional().default(true).describe('Render compact ms clock, frame counter, live FPS, and step banner.'),
    hudPosition: z
      .enum(['top-right', 'top-left', 'bottom-right', 'bottom-left'])
      .optional()
      .default('top-right'),
    executablePath: z.string().optional().describe('Optional explicit Chromium/Chrome/Edge executable path.'),
    outputDir: z.string().optional().describe('Optional base directory where the session folder will be created.'),
  },
  async (params) => {
    try {
      const { sessionId, sessionDir } = createSessionPaths('web', params.label, params.outputDir);
      const session = await startWebSession({
        sessionId,
        sessionDir,
        url: params.url,
        waitUntil: params.waitUntil,
        width: params.width,
        height: params.height,
        headless: params.headless,
        showCursor: params.showCursor,
        showClicks: params.showClicks,
        showHud: params.showHud,
        hudPosition: params.hudPosition,
        executablePath: params.executablePath,
      });
      sessions.addActive(session);

      return okJson({
        sessionId: session.id,
        engine: 'web',
        sessionDir: session.sessionDir,
        browser: session.browserInfo,
        viewport: session.viewport,
        telemetry: session.telemetry,
        currentUrl: session.page.url(),
        timeline: session.timeline,
        nextStep:
          'Call run_web_actions to interact with the page and place markers, then stop_recording to export MP4 and inspect with read_file.',
      });
    } catch (err) {
      return errJson(err);
    }
  }
);

const webActionSchema = z.object({
  type: z.enum([
    'goto',
    'click',
    'hover',
    'type',
    'press',
    'scroll',
    'drag',
    'wait',
    'wait_for_selector',
    'evaluate',
    'marker',
    'set_viewport',
  ]),
  label: z.string().optional().describe('Human-readable label shown on HUD and timeline.'),
  url: z.string().optional(),
  waitUntil: z.enum(['load', 'domcontentloaded', 'networkidle', 'commit']).optional(),
  selector: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  button: z.enum(['left', 'right', 'middle']).optional(),
  clickCount: z.number().int().min(1).max(3).optional(),
  holdMs: z.number().int().min(0).max(5000).optional(),
  glideSteps: z.number().int().min(1).max(60).optional(),
  pauseAfterMs: z.number().int().min(0).max(30000).optional(),
  text: z.string().optional(),
  delayMs: z.number().int().min(0).max(500).optional(),
  clear: z.boolean().optional(),
  key: z.string().optional(),
  deltaX: z.number().optional(),
  deltaY: z.number().optional(),
  steps: z.number().int().min(1).max(100).optional(),
  stepDelayMs: z.number().int().min(0).max(500).optional(),
  fromSelector: z.string().optional(),
  fromX: z.number().optional(),
  fromY: z.number().optional(),
  toSelector: z.string().optional(),
  toX: z.number().optional(),
  toY: z.number().optional(),
  ms: z.number().int().min(0).max(60000).optional(),
  state: z.enum(['attached', 'detached', 'visible', 'hidden']).optional(),
  timeoutMs: z.number().int().min(100).max(60000).optional(),
  script: z.string().optional(),
  width: z.number().int().min(320).max(3840).optional(),
  height: z.number().int().min(240).max(2160).optional(),
  stopOnError: z.boolean().optional(),
});

// 4. run_web_actions
server.tool(
  'run_web_actions',
  'Execute a batched sequence of user interactions inside an active Web recording session (smooth cursor glides, clicks, hovers, scrolls, drags, waits, markers) and return exact video timestamps for each step.',
  {
    sessionId: z.string().optional().describe('Active Web session ID (optional if only one session is active).'),
    actions: z.array(webActionSchema).min(1).describe('Ordered list of actions to run.'),
  },
  async ({ sessionId, actions }) => {
    try {
      const session = sessions.getActive(sessionId);
      if (session.engine !== 'web') {
        throw new Error(`Session "${session.id}" is a desktop session, not a web session.`);
      }
      const res = await runWebActions(session, actions);
      return okJson({
        sessionId: session.id,
        ...res,
      });
    } catch (err) {
      return errJson(err);
    }
  }
);

// 5. start_desktop_recording
server.tool(
  'start_desktop_recording',
  'Start an FFmpeg desktop, window, or region screen recording session (supports Windows gdigrab, macOS avfoundation, Linux x11grab). Use window_bounds mode (default when windowTitle is given) to reliably capture GPU-accelerated Electron/Browser/Game windows without black frames.',
  {
    label: z.string().optional().describe('Short label used in the recording session folder name.'),
    captureMode: z
      .enum(['auto', 'screen', 'region', 'window_bounds', 'window_gdi'])
      .optional()
      .default('auto')
      .describe('auto selects region if region provided, window_bounds if windowTitle provided, otherwise full screen.'),
    windowTitle: z
      .string()
      .optional()
      .describe('Case-insensitive substring matching a visible window title or process name (call list_windows first).'),
    region: z
      .object({
        x: z.number().int().min(0),
        y: z.number().int().min(0),
        width: z.number().int().min(32),
        height: z.number().int().min(32),
      })
      .optional()
      .describe('Explicit physical pixel rectangle to record.'),
    fps: z.number().int().min(5).max(60).optional().default(30).describe('Capture framerate (default 30fps).'),
    drawMouse: z.boolean().optional().default(true).describe('Include OS mouse pointer in the capture.'),
    focusWindow: z
      .boolean()
      .optional()
      .default(false)
      .describe('On Windows, bring matched window to foreground before starting window_bounds capture.'),
    maxDurationSec: z
      .number()
      .int()
      .min(3)
      .max(600)
      .optional()
      .default(120)
      .describe('Safety cap on recording length in seconds.'),
    displayIndex: z.number().int().min(0).optional().default(0).describe('macOS avfoundation screen index.'),
    outputDir: z.string().optional().describe('Optional base directory where the session folder will be created.'),
  },
  async (params) => {
    try {
      const { sessionId, sessionDir } = createSessionPaths('desktop', params.label, params.outputDir);
      const session = await startDesktopSession({
        sessionId,
        sessionDir,
        captureMode: params.captureMode,
        windowTitle: params.windowTitle,
        region: params.region,
        fps: params.fps,
        drawMouse: params.drawMouse,
        focusWindow: params.focusWindow,
        maxDurationSec: params.maxDurationSec,
        displayIndex: params.displayIndex,
      });
      sessions.addActive(session);

      return okJson({
        sessionId: session.id,
        engine: 'desktop',
        sessionDir: session.sessionDir,
        captureInfo: session.captureInfo,
        nextStep:
          'Perform your desktop/UI test actions (optionally call add_marker at key transitions), then call stop_recording to finalize the MP4 and inspect it via read_file.',
      });
    } catch (err) {
      return errJson(err);
    }
  }
);

// 6. add_marker
server.tool(
  'add_marker',
  'Record a named timestamp bookmark during an active Web or Desktop recording so you can jump straight to that time range with inspect_clip afterward.',
  {
    sessionId: z.string().optional().describe('Active session ID (optional if only one session is active).'),
    label: z.string().min(1).describe('Short descriptive bookmark label (e.g., "modal-open", "scroll-transition").'),
  },
  async ({ sessionId, label }) => {
    try {
      const session = sessions.getActive(sessionId);
      if (session.engine === 'web') {
        const res = await runWebActions(session, [{ type: 'marker', label }]);
        return okJson({ sessionId: session.id, engine: 'web', marker: session.markers.at(-1), executed: res.executed });
      }
      const marker = addDesktopMarker(session, label);
      return okJson({ sessionId: session.id, engine: 'desktop', marker });
    } catch (err) {
      return errJson(err);
    }
  }
);

// 7. stop_recording
server.tool(
  'stop_recording',
  'Stop an active Web or Desktop recording, transcode it into a clean H.264 MP4 optimized for Gemini native video reading (read_file), save session-report.json, and return the final videoPath and timeline.',
  {
    sessionId: z.string().optional().describe('Active session ID (optional if only one session is active).'),
    maxWidth: z.number().int().min(320).max(2560).optional().default(1280).describe('Max output width in pixels.'),
    crf: z.number().int().min(14).max(35).optional().default(23).describe('H.264 quality factor (lower = sharper, larger).'),
    slowFactor: z
      .number()
      .min(1)
      .max(10)
      .optional()
      .default(1)
      .describe('Optional playback slow-down multiplier applied directly to the exported overview MP4 (1 = real-time).'),
    burnTimestamp: z
      .boolean()
      .optional()
      .default(false)
      .describe('Burn FFmpeg real-time timestamp and frame number into bottom-left corner (useful for desktop recordings or when Web HUD is off).'),
    trimStatic: z
      .boolean()
      .optional()
      .default(false)
      .describe('Drop prolonged static idle frames to compress long waits.'),
    includeAudio: z.boolean().optional().default(false).describe('Preserve audio track if present (stripped by default to save tokens).'),
  },
  async (params) => {
    try {
      const session = sessions.getActive(params.sessionId);
      const stopData =
        session.engine === 'web'
          ? await stopWebSession(session)
          : await stopDesktopSession(session);

      if (!stopData.rawVideoPath || !fs.existsSync(stopData.rawVideoPath)) {
        throw new Error('Recording stopped but no raw video file was produced.');
      }

      const finalVideoPath = path.join(session.sessionDir, 'recording.mp4');
      const exported = await exportRecording({
        inputPath: stopData.rawVideoPath,
        outputPath: finalVideoPath,
        maxWidth: params.maxWidth,
        crf: params.crf,
        slowFactor: params.slowFactor,
        burnTimestamp: params.burnTimestamp,
        trimStatic: params.trimStatic,
        includeAudio: params.includeAudio,
      });

      const report = {
        sessionId: session.id,
        engine: session.engine,
        sessionDir: session.sessionDir,
        videoPath: exported.outputPath,
        rawVideoPath: stopData.rawVideoPath,
        capturedFrameCount: stopData.capturedFrameCount ?? null,
        metadata: exported.metadata,
        slowFactor: exported.slowFactor,
        burnTimestampApplied: exported.burnTimestampApplied,
        trimStaticApplied: exported.trimStaticApplied,
        timeline: stopData.timeline || [],
        markers: stopData.markers || [],
        errorSummary:
          session.engine === 'web'
            ? {
                pageErrorCount: stopData.pageErrors.length,
                consoleErrorCount: stopData.consoleLogs.filter((c) => c.type === 'error').length,
                networkErrorCount: stopData.networkErrors.length,
                pageErrors: stopData.pageErrors,
                consoleErrors: stopData.consoleLogs.filter((c) => c.type === 'error'),
                networkErrors: stopData.networkErrors,
              }
            : null,
        captureInfo: stopData.captureInfo || session.viewport || null,
        completedAt: new Date().toISOString(),
      };

      const reportPath = path.join(session.sessionDir, 'session-report.json');
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
      sessions.markCompleted(session.id, report);

      return okJson({
        ...report,
        reportPath,
        nextStep:
          'Call read_file on videoPath to watch the full test natively. Then call inspect_clip on key animation/marker time ranges (slowFactor 5-8x + contact sheet) to catch sub-second glitches missed by 1 FPS sampling.',
      });
    } catch (err) {
      return errJson(err);
    }
  }
);

// 8. inspect_clip
server.tool(
  'inspect_clip',
  'Extract a slow-motion MP4 clip (time-stretched 4x-10x with real-world timestamps burned in) and an optional NxM frame contact-sheet PNG from any recording to defeat Gemini 1 FPS video sampling blindspots on fast animations, flickers, and micro-interactions.',
  {
    videoPathOrSessionId: z
      .string()
      .describe('Absolute path to an existing video file OR a completed sessionId returned by stop_recording.'),
    startSec: z.number().min(0).describe('Start timestamp in seconds (real video time).'),
    endSec: z.number().min(0.1).optional().describe('End timestamp in seconds (defaults to startSec + 3s, clamped to duration).'),
    slowFactor: z
      .number()
      .min(1)
      .max(20)
      .optional()
      .default(5)
      .describe('Slow-motion stretch factor (e.g. 5 = 5x slower, giving ~5 real FPS visibility under 1 FPS video sampling).'),
    maxWidth: z.number().int().min(320).max(2560).optional().default(1280),
    crop: z
      .object({
        x: z.number().int().min(0),
        y: z.number().int().min(0),
        width: z.number().int().min(32),
        height: z.number().int().min(32),
      })
      .optional()
      .describe('Optional pixel crop rectangle to zoom into a specific UI component.'),
    burnTimestamp: z.boolean().optional().default(true).describe('Burn original real-world timestamp and frame index into frames.'),
    includeContactSheet: z
      .boolean()
      .optional()
      .default(true)
      .describe('Also render a grid PNG (contact sheet) of evenly spaced timestamped frames across [startSec, endSec].'),
    gridCols: z.number().int().min(2).max(8).optional().default(4),
    gridRows: z.number().int().min(1).max(8).optional().default(4),
    label: z.string().optional().default('clip').describe('Short filename label for the generated clip.'),
  },
  async (params) => {
    try {
      const resolvedVideo = sessions.findVideoPath(params.videoPathOrSessionId);
      const outputDir = path.join(path.dirname(resolvedVideo), 'clips');
      const result = await inspectClip({
        inputPath: resolvedVideo,
        outputDir,
        startSec: params.startSec,
        endSec: params.endSec,
        slowFactor: params.slowFactor,
        maxWidth: params.maxWidth,
        crop: params.crop,
        burnTimestamp: params.burnTimestamp,
        includeContactSheet: params.includeContactSheet,
        gridCols: params.gridCols,
        gridRows: params.gridRows,
        label: params.label,
      });

      return okJson({
        ...result,
        nextStep:
          'Call read_file on slowmoVideoPath (for continuous motion & easing inspection) and contactSheetPath (for single-frame flicker/alignment inspection).',
      });
    } catch (err) {
      return errJson(err);
    }
  }
);

// 9. probe_video
server.tool(
  'probe_video',
  'Inspect metadata (duration, resolution, FPS, codec, file size, audio presence) of any video file and get Gemini sampling guidance.',
  {
    videoPathOrSessionId: z.string().describe('Absolute path to a video file or completed sessionId.'),
  },
  async ({ videoPathOrSessionId }) => {
    try {
      const resolved = sessions.findVideoPath(videoPathOrSessionId);
      const meta = await probeVideo(resolved);
      return okJson(meta);
    } catch (err) {
      return errJson(err);
    }
  }
);

// 10. list_sessions
server.tool(
  'list_sessions',
  'List currently active recording sessions and recent completed sessions with their exported video paths.',
  {},
  async () => {
    try {
      return okJson(sessions.listAll());
    } catch (err) {
      return errJson(err);
    }
  }
);

// 11. cleanup_recordings
server.tool(
  'cleanup_recordings',
  'Remove older recording directories while keeping the latest N sessions (never deletes active sessions).',
  {
    keepLatest: z.number().int().min(0).max(500).optional().default(10),
    outputDir: z.string().optional().describe('Optional custom recordings root directory.'),
  },
  async ({ keepLatest, outputDir }) => {
    try {
      const res = sessions.cleanupOldRecordings({ keepLatest, outputDir });
      return okJson(res);
    } catch (err) {
      return errJson(err);
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`[watch-video] Fatal MCP server error: ${err?.stack || err}\n`);
  process.exit(1);
});
