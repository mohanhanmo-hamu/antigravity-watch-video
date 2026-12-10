#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { SessionManager } from './session-manager.mjs';
import { getFfmpegCapabilities } from './media/ffmpeg-resolver.mjs';
import {
  analyzeAudio,
  exportRecording,
  inspectClip,
  probeVideo,
} from './media/video-processor.mjs';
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
import { listAudioDevices } from './engines/wasapi-loopback.mjs';
import {
  createSessionPaths,
  getDefaultRecordingsRoot,
  PLUGIN_ROOT,
} from './utils/paths.mjs';
import { QUALITY_PRESETS, resolveQualityPreset } from './utils/presets.mjs';

const PLAYER_RESOURCE_URI = 'ui://watch-video/player.html';
const DEFAULT_PLAYER_HTML_PATH = path.join(PLUGIN_ROOT, 'ui', 'dist', 'player.html');
const PACKAGE_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'package.json'), 'utf8'));
    return pkg.version || '0.3.1';
  } catch {
    return '0.3.1';
  }
})();

const sessions = new SessionManager();

const server = new McpServer({
  name: 'watch-video',
  version: PACKAGE_VERSION,
});

function okJson(data, structuredContent = undefined) {
  const res = {
    content: [
      {
        type: 'text',
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
  if (structuredContent !== undefined) {
    res.structuredContent = structuredContent;
  }
  return res;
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

function mimeTypeForExt(filePath) {
  switch (path.extname(String(filePath || '')).toLowerCase()) {
    case '.mp4':
      return 'video/mp4';
    case '.webm':
      return 'video/webm';
    case '.mp3':
      return 'audio/mpeg';
    case '.wav':
      return 'audio/wav';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    default:
      return 'application/octet-stream';
  }
}

const qualityPresetEnum = z
  .enum(['draft', 'balanced', 'high', 'ultra'])
  .optional()
  .describe(
    'Quality preset: draft (480p/15fps/crf28, lowest tokens), balanced (720p/30fps/crf23, default), high (900p/30fps/crf19), ultra (1080p/60fps/crf16).'
  );

const rectSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  width: z.number().int().min(32),
  height: z.number().int().min(32),
});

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

async function finalizeAndExportSession(session, opts = {}) {
  const stopData =
    session.engine === 'web'
      ? await stopWebSession(session)
      : await stopDesktopSession(session);

  if (!stopData.rawVideoPath || !fs.existsSync(stopData.rawVideoPath)) {
    throw new Error('Recording stopped but no raw video file was produced.');
  }

  const presetBase = resolveQualityPreset(
    opts.qualityPreset || session.quality?.preset || 'balanced',
    {
      maxWidth: opts.maxWidth ?? session.quality?.maxWidth,
      fps: opts.targetFps ?? session.quality?.fps,
      crf: opts.crf ?? session.quality?.crf,
    }
  );

  const wantAudio =
    opts.includeAudio !== undefined ? Boolean(opts.includeAudio) : Boolean(session.recordAudio);

  const finalVideoPath = path.join(session.sessionDir, 'recording.mp4');
  const exported = await exportRecording({
    inputPath: stopData.rawVideoPath,
    outputPath: finalVideoPath,
    audioInputPath: stopData.rawAudioPath || null,
    audioOffsetSec: stopData.audioOffsetSec || 0,
    maxWidth: presetBase.maxWidth,
    crf: presetBase.crf,
    targetFps: presetBase.fps,
    slowFactor: opts.slowFactor ?? 1,
    burnTimestamp: opts.burnTimestamp ?? false,
    trimStatic: opts.trimStatic ?? false,
    includeAudio: wantAudio,
  });

  let audioAnalysis = null;
  const shouldAnalyzeAudio =
    exported.audioMuxed && (opts.analyzeAudio !== undefined ? opts.analyzeAudio : true);
  if (shouldAnalyzeAudio) {
    audioAnalysis = await analyzeAudio({
      inputPath: exported.outputPath,
      outputDir: session.sessionDir,
      renderWaveform: true,
      extractMp3: Boolean(opts.exportAudioMp3),
      label: 'recording_audio',
    }).catch((err) => ({
      hasAudio: true,
      error: String(err?.message || err),
    }));
  }

  const report = {
    sessionId: session.id,
    engine: session.engine,
    sessionDir: session.sessionDir,
    videoPath: exported.outputPath,
    rawVideoPath: stopData.rawVideoPath,
    capturedFrameCount: stopData.capturedFrameCount ?? null,
    qualityApplied: {
      preset: presetBase.preset,
      maxWidth: presetBase.maxWidth,
      targetFps: exported.targetFps,
      crf: presetBase.crf,
    },
    metadata: exported.metadata,
    slowFactor: exported.slowFactor,
    burnTimestampApplied: exported.burnTimestampApplied,
    trimStaticApplied: exported.trimStaticApplied,
    audioMuxed: exported.audioMuxed,
    audioCaptureSummary: stopData.audioCaptureSummary || { enabled: false },
    audioAnalysis,
    waveformPath: audioAnalysis?.waveformPath || null,
    audioMp3Path: audioAnalysis?.audioMp3Path || null,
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

  return {
    ...report,
    reportPath,
    nextStep: exported.audioMuxed
      ? 'Call read_file on videoPath to natively watch AND listen to the full test, and inspect waveformPath for exact audio timing/clipping/dropouts. Then use inspect_clip for slow-motion video + contact sheet + audio clip checks. (Interactive playback UI is OFF by default — only call open_video_player if the user explicitly asks to preview in the side pane.)'
      : 'Call read_file on videoPath to watch the full test natively. Then call inspect_clip on key animation/marker time ranges (slowFactor 5-8x + contact sheet) to catch sub-second glitches missed by 1 FPS sampling.',
  };
}

// --- MCP APP UI RESOURCE (Opt-In Playback Panel, OFF by default) ---
server.registerResource(
  'watch-video-player-ui',
  PLAYER_RESOURCE_URI,
  {
    title: 'Watch Video QA Player UI',
    description:
      'Self-contained interactive video, slow-motion frame scrubber, contact sheet, and audio waveform QA inspector (opt-in only; OFF by default).',
    mimeType: 'text/html;profile=mcp-app',
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => {
    const htmlPath = process.env.WATCH_VIDEO_PLAYER_HTML
      ? path.resolve(process.env.WATCH_VIDEO_PLAYER_HTML)
      : DEFAULT_PLAYER_HTML_PATH;
    if (!fs.existsSync(htmlPath)) {
      throw new Error(`Player UI bundle not found at ${htmlPath}. Run \`npm run build:ui\`.`);
    }
    const html = fs.readFileSync(htmlPath, 'utf8');
    return {
      contents: [
        {
          uri: PLAYER_RESOURCE_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: html,
        },
      ],
    };
  }
);

// 1. check_environment
server.registerTool(
  'check_environment',
  {
    description:
      'Inspect available recording backends (Web Chromium/Chrome/Edge, Desktop FFmpeg/FFprobe, zero-focus Windows PrintWindow background capture, per-PID WASAPI Process Loopback audio, quality presets, opt-in UI player status) and active sessions.',
    inputSchema: {},
  },
  async () => {
    try {
      const ffmpeg = getFfmpegCapabilities(true);
      const browser = resolveBrowserExecutable();
      const audio = await listAudioDevices();
      return okJson({
        version: PACKAGE_VERSION,
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        pluginRoot: PLUGIN_ROOT,
        defaultRecordingsRoot: getDefaultRecordingsRoot(),
        qualityPresets: QUALITY_PRESETS,
        webEngine: {
          ready: Boolean(browser.path),
          browserPath: browser.path,
          browserSource: browser.source,
          inPageAudioCaptureSupported: true,
        },
        desktopEngine: {
          ready: Boolean(
            ffmpeg.ffmpegPath &&
              ((process.platform === 'win32' && ffmpeg.devices.gdigrab) ||
                (process.platform === 'darwin' && ffmpeg.devices.avfoundation) ||
                (process.platform === 'linux' && ffmpeg.devices.x11grab))
          ),
          zeroFocusWindowBackgroundSupported: process.platform === 'win32',
          perProcessAudioIsolationSupported: process.platform === 'win32',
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
        audioCapabilities: audio,
        playerUi: {
          available: fs.existsSync(DEFAULT_PLAYER_HTML_PATH),
          defaultBehavior: 'OFF by default (never auto-opens on stop_recording; explicit opt-in via open_video_player or side-pane "+" menu)',
        },
        sessions: sessions.listAll(),
      });
    } catch (err) {
      return errJson(err);
    }
  }
);

// 2. list_windows
server.registerTool(
  'list_windows',
  {
    description:
      'Enumerate visible desktop windows with HWND, PID, process name, and DPI-accurate physical bounding rectangles so you can target an exact app window (Electron, Antigravity, IDE, game, simulator) for zero-focus background recording.',
    inputSchema: {
      filter: z
        .string()
        .optional()
        .describe('Optional case-insensitive substring filter matching window title or process name.'),
    },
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

// 3. list_audio_devices
server.registerTool(
  'list_audio_devices',
  {
    description:
      'List available system loopback, per-process WASAPI loopback, and microphone/input audio capture devices for Desktop audio recording.',
    inputSchema: {},
  },
  async () => {
    try {
      const audio = await listAudioDevices();
      return okJson(audio);
    } catch (err) {
      return errJson(err);
    }
  }
);

// 4. start_web_recording
server.registerTool(
  'start_web_recording',
  {
    description:
      'Start a Playwright + CDP Web recording session with selectable qualityPreset (draft/balanced/high/ultra), custom resolution/fps, visual telemetry overlay, and optional in-page audio capture (recordAudio=true captures Web Audio & <audio>/<video> even headlessly without stealing focus).',
    inputSchema: {
      url: z.string().optional().describe('Optional URL (http/https/file) to navigate to immediately.'),
      label: z.string().optional().describe('Short label used in the recording session folder name.'),
      qualityPreset: qualityPresetEnum,
      width: z.number().int().min(320).max(3840).optional().describe('Viewport width override in CSS pixels.'),
      height: z.number().int().min(240).max(2160).optional().describe('Viewport height override in CSS pixels.'),
      targetFps: z.number().int().min(10).max(60).optional().describe('Target video framerate (10-60fps, default from preset).'),
      jpegQuality: z.number().int().min(50).max(100).optional().describe('CDP frame JPEG quality (50-100, default from preset).'),
      crf: z.number().int().min(14).max(35).optional().describe('Default H.264 export quality CRF (14-35, lower = sharper).'),
      recordAudio: z
        .boolean()
        .optional()
        .default(false)
        .describe('Capture in-page Web Audio (AudioContext) and <audio>/<video> sound tracks into the exported MP4.'),
      maxDurationSec: z.number().int().min(5).max(600).optional().default(180).describe('Safety cap on capture duration in seconds.'),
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
  },
  async (params) => {
    try {
      const { sessionId, sessionDir } = createSessionPaths('web', params.label, params.outputDir);
      const session = await startWebSession({
        sessionId,
        sessionDir,
        url: params.url,
        waitUntil: params.waitUntil,
        qualityPreset: params.qualityPreset || 'balanced',
        width: params.width,
        height: params.height,
        targetFps: params.targetFps,
        jpegQuality: params.jpegQuality,
        crf: params.crf,
        recordAudio: params.recordAudio,
        maxDurationSec: params.maxDurationSec,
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
        quality: session.quality,
        viewport: session.viewport,
        recordAudio: session.recordAudio,
        telemetry: session.telemetry,
        currentUrl: session.page.url(),
        timeline: session.timeline,
        nextStep:
          'Call run_web_actions to interact with the page and place markers, then stop_recording to export MP4 (with audio & waveform if recordAudio=true) and inspect with read_file.',
      });
    } catch (err) {
      return errJson(err);
    }
  }
);

// 5. run_web_actions
server.registerTool(
  'run_web_actions',
  {
    description:
      'Execute a batched sequence of user interactions inside an active Web recording session (smooth cursor glides, clicks, hovers, scrolls, drags, waits, markers) and return exact video timestamps for each step.',
    inputSchema: {
      sessionId: z.string().optional().describe('Active Web session ID (optional if only one session is active).'),
      actions: z.array(webActionSchema).min(1).describe('Ordered list of actions to run.'),
    },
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

// 6. start_desktop_recording
server.registerTool(
  'start_desktop_recording',
  {
    description:
      'Start a Desktop / Window / Region recording session. On Windows, targeting a window via hwnd (e.g. cua-driver window_id) or windowTitle defaults to captureMode="window_background" (PrintWindow PW_RENDERFULLCONTENT) — 100% zero focus steal and occlusion-proof even behind other windows! Supports cropRect (window-relative crop, e.g. Antigravity built-in browser pane) and audioMode="process" (per-PID WASAPI audio isolation) or "system".',
    inputSchema: {
      label: z.string().optional().describe('Short label used in the recording session folder name.'),
      qualityPreset: qualityPresetEnum,
      captureMode: z
        .enum(['auto', 'window_background', 'window_bounds', 'window_gdi', 'region', 'screen'])
        .optional()
        .default('auto')
        .describe(
          'auto picks window_background on Windows when hwnd or windowTitle is supplied (zero focus steal, occlusion-proof!), region when region is given, else full screen.'
        ),
      hwnd: z
        .number()
        .int()
        .optional()
        .describe('Direct native window handle (HWND / cua-driver window_id). Ideal for zero-focus collaboration with cua-driver.'),
      windowTitle: z
        .string()
        .optional()
        .describe('Case-insensitive substring matching a visible window title or process name (call list_windows first).'),
      cropRect: rectSchema
        .optional()
        .describe('Window-relative pixel crop rectangle for window_background (e.g., record only Antigravity side-pane browser).'),
      region: rectSchema
        .optional()
        .describe('Explicit screen-absolute physical pixel rectangle for captureMode="region".'),
      fps: z.number().int().min(5).max(60).optional().describe('Capture framerate override (5-60fps).'),
      audioMode: z
        .enum(['none', 'system', 'process', 'mic', 'dshow'])
        .optional()
        .default('none')
        .describe(
          'Audio capture: none (video only), process (Windows per-PID WASAPI isolated process tree audio!), system (default speaker loopback), mic, or dshow.'
        ),
      audioPid: z
        .number()
        .int()
        .optional()
        .describe('Target PID for audioMode="process" (defaults automatically to the matched window PID when available).'),
      audioDevice: z
        .string()
        .optional()
        .describe('Optional audio device name/index from list_audio_devices (for dshow/mic/avfoundation/pulse).'),
      drawMouse: z.boolean().optional().default(true).describe('Include OS mouse pointer in gdigrab/screen capture modes.'),
      focusWindow: z
        .boolean()
        .optional()
        .default(false)
        .describe('On Windows, bring matched window to foreground before starting (leave false for zero-focus background recording).'),
      maxDurationSec: z
        .number()
        .int()
        .min(2)
        .max(600)
        .optional()
        .default(120)
        .describe('Safety cap on recording length in seconds.'),
      displayIndex: z.number().int().min(0).optional().default(0).describe('macOS avfoundation screen index.'),
      outputDir: z.string().optional().describe('Optional base directory where the session folder will be created.'),
    },
  },
  async (params) => {
    try {
      const { sessionId, sessionDir } = createSessionPaths('desktop', params.label, params.outputDir);
      const session = await startDesktopSession({
        sessionId,
        sessionDir,
        qualityPreset: params.qualityPreset || 'balanced',
        captureMode: params.captureMode,
        hwnd: params.hwnd,
        windowTitle: params.windowTitle,
        cropRect: params.cropRect,
        region: params.region,
        fps: params.fps,
        audioMode: params.audioMode,
        audioPid: params.audioPid,
        audioDevice: params.audioDevice,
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
          'Perform your desktop/UI test actions (e.g. background cua-driver steps or Antigravity built-in browser actions, optionally call add_marker), then call stop_recording to finalize the MP4 and inspect via read_file.',
      });
    } catch (err) {
      return errJson(err);
    }
  }
);

// 7. record_timed
server.registerTool(
  'record_timed',
  {
    description:
      'One-shot timed recording for either Web or Desktop engine: choose exact durationSec, qualityPreset, zero-focus window_background/hwnd, and audio settings (including per-PID audioMode="process"), automatically stop & export MP4 + audio diagnostics in one call.',
    inputSchema: {
      engine: z.enum(['web', 'desktop']).describe('Recording engine to use.'),
      durationSec: z.number().min(0.5).max(120).describe('How long to record in seconds.'),
      label: z.string().optional().describe('Short label for the session folder.'),
      qualityPreset: qualityPresetEnum,
      // Web options
      url: z.string().optional().describe('[Web] Target URL to open and record.'),
      actions: z.array(webActionSchema).optional().describe('[Web] Optional actions to execute before holding for durationSec.'),
      width: z.number().int().min(320).max(3840).optional(),
      height: z.number().int().min(240).max(2160).optional(),
      targetFps: z.number().int().min(10).max(60).optional(),
      crf: z.number().int().min(14).max(35).optional(),
      headless: z.boolean().optional().default(true),
      showCursor: z.boolean().optional().default(true),
      showClicks: z.boolean().optional().default(true),
      showHud: z.boolean().optional().default(true),
      recordAudio: z.boolean().optional().default(false).describe('[Web] Capture in-page audio.'),
      // Desktop options
      captureMode: z
        .enum(['auto', 'window_background', 'window_bounds', 'window_gdi', 'region', 'screen'])
        .optional()
        .default('auto'),
      hwnd: z.number().int().optional().describe('[Desktop] Direct HWND / cua-driver window_id.'),
      windowTitle: z.string().optional().describe('[Desktop] Window title substring.'),
      cropRect: rectSchema.optional().describe('[Desktop] Window-relative crop rect for window_background.'),
      region: rectSchema.optional(),
      audioMode: z
        .enum(['none', 'system', 'process', 'mic', 'dshow'])
        .optional()
        .default('none')
        .describe('[Desktop] Audio capture mode.'),
      audioPid: z.number().int().optional().describe('[Desktop] Target PID for audioMode="process".'),
      audioDevice: z.string().optional(),
      focusWindow: z.boolean().optional().default(false),
      // Export options
      burnTimestamp: z.boolean().optional().default(false),
      exportAudioMp3: z.boolean().optional().default(false),
      outputDir: z.string().optional(),
    },
  },
  async (params) => {
    let session = null;
    try {
      const { sessionId, sessionDir } = createSessionPaths(params.engine, params.label, params.outputDir);
      if (params.engine === 'web') {
        session = await startWebSession({
          sessionId,
          sessionDir,
          url: params.url,
          qualityPreset: params.qualityPreset || 'balanced',
          width: params.width,
          height: params.height,
          targetFps: params.targetFps,
          crf: params.crf,
          headless: params.headless,
          showCursor: params.showCursor,
          showClicks: params.showClicks,
          showHud: params.showHud,
          recordAudio: params.recordAudio,
          maxDurationSec: Math.ceil(params.durationSec + 60),
        });
        sessions.addActive(session);

        if (params.actions?.length) {
          await runWebActions(session, params.actions);
        }
        await runWebActions(session, [
          {
            type: 'wait',
            ms: Math.round(params.durationSec * 1000),
            label: `timed-capture-${params.durationSec}s`,
          },
        ]);
      } else {
        session = await startDesktopSession({
          sessionId,
          sessionDir,
          qualityPreset: params.qualityPreset || 'balanced',
          captureMode: params.captureMode,
          hwnd: params.hwnd,
          windowTitle: params.windowTitle,
          cropRect: params.cropRect,
          region: params.region,
          fps: params.targetFps,
          audioMode: params.audioMode,
          audioPid: params.audioPid,
          audioDevice: params.audioDevice,
          focusWindow: params.focusWindow,
          maxDurationSec: Math.ceil(params.durationSec + 10),
        });
        sessions.addActive(session);
        await new Promise((r) => setTimeout(r, Math.round(params.durationSec * 1000)));
      }

      const exported = await finalizeAndExportSession(session, {
        qualityPreset: params.qualityPreset,
        maxWidth: params.width,
        targetFps: params.targetFps,
        crf: params.crf,
        burnTimestamp: params.burnTimestamp,
        exportAudioMp3: params.exportAudioMp3,
      });
      return okJson(exported);
    } catch (err) {
      if (session && sessions.active.has(session.id)) {
        sessions.active.delete(session.id);
        await (session.engine === 'web'
          ? stopWebSession(session)
          : stopDesktopSession(session)
        ).catch(() => {});
      }
      return errJson(err);
    }
  }
);

// 8. add_marker
server.registerTool(
  'add_marker',
  {
    description:
      'Record a named timestamp bookmark during an active Web or Desktop recording so you can jump straight to that time range with inspect_clip afterward.',
    inputSchema: {
      sessionId: z.string().optional().describe('Active session ID (optional if only one session is active).'),
      label: z.string().min(1).describe('Short descriptive bookmark label (e.g., "modal-open", "chime-trigger").'),
    },
  },
  async ({ sessionId, label }) => {
    try {
      const session = sessions.getActive(sessionId);
      if (session.engine === 'web') {
        const res = await runWebActions(session, [{ type: 'marker', label }]);
        return okJson({
          sessionId: session.id,
          engine: 'web',
          marker: session.markers.at(-1),
          executed: res.executed,
        });
      }
      const marker = addDesktopMarker(session, label);
      return okJson({ sessionId: session.id, engine: 'desktop', marker });
    } catch (err) {
      return errJson(err);
    }
  }
);

// 9. stop_recording (NO _meta.ui -> playback stays strictly OFF by default!)
server.registerTool(
  'stop_recording',
  {
    description:
      'Stop an active Web or Desktop recording, transcode it into a clean H.264 MP4 (muxing audio if recorded), optionally analyze audio loudness/silences/waveform PNG, save session-report.json, and return paths ready for read_file. Does NOT auto-open any playback UI.',
    inputSchema: {
      sessionId: z.string().optional().describe('Active session ID (optional if only one session is active).'),
      qualityPreset: qualityPresetEnum,
      maxWidth: z.number().int().min(320).max(2560).optional().describe('Max output width override in pixels.'),
      targetFps: z.number().int().min(10).max(60).optional().describe('Export framerate override (10-60fps).'),
      crf: z.number().int().min(14).max(35).optional().describe('H.264 quality factor override (14-35, lower = sharper).'),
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
        .describe('Burn FFmpeg real-time timestamp and frame number into bottom-left corner.'),
      trimStatic: z
        .boolean()
        .optional()
        .default(false)
        .describe('Drop prolonged static idle frames to compress long waits (disables audio muxing).'),
      includeAudio: z
        .boolean()
        .optional()
        .describe('Preserve/mux audio track (defaults to true when session captured audio, false otherwise).'),
      exportAudioMp3: z
        .boolean()
        .optional()
        .default(false)
        .describe('Also export a standalone MP3 audio file alongside recording.mp4 for direct audio inspection.'),
      analyzeAudio: z
        .boolean()
        .optional()
        .describe('Run loudness/clipping/silence analysis and render waveform.png when audio is present (default true).'),
    },
  },
  async (params) => {
    try {
      const session = sessions.getActive(params.sessionId);
      const res = await finalizeAndExportSession(session, params);
      return okJson(res);
    } catch (err) {
      return errJson(err);
    }
  }
);

// 10. inspect_clip (NO _meta.ui -> playback stays strictly OFF by default!)
server.registerTool(
  'inspect_clip',
  {
    description:
      'Extract a slow-motion MP4 clip (time-stretched 4x-20x with original real-world timestamps burned in), an optional NxM frame contact-sheet PNG, and (when source has audio) an isolated clip MP3 + clip waveform PNG for [startSec, endSec].',
    inputSchema: {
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
      crop: rectSchema.optional().describe('Optional pixel crop rectangle to zoom into a specific UI component.'),
      burnTimestamp: z.boolean().optional().default(true).describe('Burn original real-world timestamp and frame index into frames.'),
      includeContactSheet: z
        .boolean()
        .optional()
        .default(true)
        .describe('Also render a grid PNG (contact sheet) of evenly spaced timestamped frames across [startSec, endSec].'),
      gridCols: z.number().int().min(2).max(8).optional().default(4),
      gridRows: z.number().int().min(1).max(8).optional().default(4),
      extractAudio: z
        .boolean()
        .optional()
        .default(true)
        .describe('When the source video contains audio, also extract clip_audio.mp3 + clip_waveform.png for this interval.'),
      audioTempo: z
        .number()
        .min(0.5)
        .max(2.0)
        .optional()
        .default(1)
        .describe('Pitch-preserved audio tempo for extracted clip MP3 (1 = normal speed, 0.5 = half-speed slow listening).'),
      label: z.string().optional().default('clip').describe('Short filename label for the generated clip.'),
    },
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
        extractAudio: params.extractAudio,
        audioTempo: params.audioTempo,
        label: params.label,
      });

      return okJson({
        ...result,
        nextStep: result.clipAudioPath
          ? 'Call read_file on slowmoVideoPath, contactSheetPath, clipAudioPath, and clipWaveformPath to inspect both visual motion and sound behavior.'
          : 'Call read_file on slowmoVideoPath (for continuous motion & easing inspection) and contactSheetPath (for single-frame flicker/alignment inspection).',
      });
    } catch (err) {
      return errJson(err);
    }
  }
);

// 11. analyze_audio
server.registerTool(
  'analyze_audio',
  {
    description:
      'Run FFmpeg audio diagnostics (mean/max dB loudness, clipping detection, silence & active-sound millisecond intervals, waveform PNG, and optional MP3 export) on any video/audio file or completed sessionId.',
    inputSchema: {
      mediaPathOrSessionId: z.string().describe('Absolute path to a video/audio file OR a completed sessionId.'),
      startSec: z.number().min(0).optional().describe('Optional start timestamp in seconds.'),
      endSec: z.number().min(0.05).optional().describe('Optional end timestamp in seconds.'),
      silenceNoiseDb: z.number().min(-90).max(-5).optional().default(-45).describe('Silence detection threshold in dB.'),
      silenceMinDurationSec: z.number().min(0.05).max(10).optional().default(0.35),
      renderWaveform: z.boolean().optional().default(true),
      extractMp3: z.boolean().optional().default(true),
      audioTempo: z.number().min(0.5).max(2.0).optional().default(1),
      label: z.string().optional().default('audio_check'),
    },
  },
  async (params) => {
    try {
      const resolved = sessions.findVideoPath(params.mediaPathOrSessionId);
      const res = await analyzeAudio({
        inputPath: resolved,
        outputDir: path.join(path.dirname(resolved), 'audio'),
        startSec: params.startSec,
        endSec: params.endSec,
        silenceNoiseDb: params.silenceNoiseDb,
        silenceMinDurationSec: params.silenceMinDurationSec,
        renderWaveform: params.renderWaveform,
        extractMp3: params.extractMp3,
        audioTempo: params.audioTempo,
        label: params.label,
      });
      return okJson(res);
    } catch (err) {
      return errJson(err);
    }
  }
);

// 12. probe_video
server.registerTool(
  'probe_video',
  {
    description:
      'Inspect metadata (duration, resolution, FPS, video/audio codecs, sample rate, channels, file size) of any media file and get Gemini sampling guidance.',
    inputSchema: {
      videoPathOrSessionId: z.string().describe('Absolute path to a video/audio file or completed sessionId.'),
    },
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

// 13. list_sessions
server.registerTool(
  'list_sessions',
  {
    description:
      'List currently active recording sessions and recent completed sessions with their exported video/audio paths.',
    inputSchema: {},
  },
  async () => {
    try {
      return okJson(sessions.listAll());
    } catch (err) {
      return errJson(err);
    }
  }
);

// 14. cleanup_recordings
server.registerTool(
  'cleanup_recordings',
  {
    description:
      'Remove older recording directories while keeping the latest N sessions (never deletes active sessions).',
    inputSchema: {
      keepLatest: z.number().int().min(0).max(500).optional().default(10),
      outputDir: z.string().optional().describe('Optional custom recordings root directory.'),
    },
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

// 15. open_video_player (OPT-IN MCP App Player — strictly OFF by default!)
server.registerTool(
  'open_video_player',
  {
    title: 'Watch Video Player',
    description:
      'OPT-IN interactive side-pane video, frame-by-frame scrubber, contact-sheet, and waveform QA player. Playback UI is OFF by default — NEVER call this tool automatically after recording; ONLY call when the user explicitly asks to preview or replay a recording inside Antigravity.',
    inputSchema: {
      videoPathOrSessionId: z
        .string()
        .optional()
        .describe('Optional sessionId or video path to pre-select (defaults to most recent completed session).'),
      autoLoad: z
        .boolean()
        .optional()
        .default(false)
        .describe('Default false (shows opt-in gate so zero video bytes decode automatically). Pass true ONLY when the user explicitly asked to play now.'),
    },
    _meta: {
      ui: {
        resourceUri: PLAYER_RESOURCE_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          {
            type: 'aux_pane',
            title: 'Watch Video Player',
          },
        ],
      },
    },
  },
  async ({ videoPathOrSessionId, autoLoad }) => {
    try {
      const recentSessions = sessions.listCompletedWithDisk(20);
      const selected = videoPathOrSessionId
        ? sessions.findSessionReport(videoPathOrSessionId)
        : recentSessions[0] || null;

      // Return compact metadata only (well under 1 MiB trajectory cap); actual video/images stream via app-only chunks!
      const compactSession = selected
        ? {
            sessionId: selected.sessionId,
            engine: selected.engine,
            videoPath: selected.videoPath,
            waveformPath: selected.waveformPath || null,
            audioMuxed: Boolean(selected.audioMuxed),
            metadata: selected.metadata || null,
            audioAnalysis: selected.audioAnalysis || null,
            markers: selected.markers || [],
            clips: selected.clips || [],
          }
        : null;

      const compactRecent = recentSessions.map((s) => ({
        sessionId: s.sessionId,
        engine: s.engine,
        videoPath: s.videoPath,
        waveformPath: s.waveformPath || null,
        audioMuxed: Boolean(s.audioMuxed),
        metadata: s.metadata || null,
        audioAnalysis: s.audioAnalysis || null,
        markers: s.markers || [],
        clips: s.clips || [],
      }));

      const payload = {
        autoLoad: Boolean(autoLoad),
        sessionId: compactSession?.sessionId || null,
        session: compactSession,
        recentSessions: compactRecent,
      };

      return okJson(
        {
          playerOpened: true,
          autoLoad: payload.autoLoad,
          selectedSessionId: payload.sessionId,
          availableSessionsCount: compactRecent.length,
        },
        payload
      );
    } catch (err) {
      return errJson(err);
    }
  }
);

// --- APP-ONLY TOOLS (hidden from the model, callable ONLY by the MCP App UI) ---
server.registerTool(
  'app_list_sessions',
  {
    description: 'App-only tool: return recent completed sessions for the Watch Video QA Player.',
    inputSchema: {},
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async () => {
    try {
      const list = sessions.listCompletedWithDisk(25).map((s) => ({
        sessionId: s.sessionId,
        engine: s.engine,
        videoPath: s.videoPath,
        waveformPath: s.waveformPath || null,
        audioMuxed: Boolean(s.audioMuxed),
        metadata: s.metadata || null,
        audioAnalysis: s.audioAnalysis || null,
        markers: s.markers || [],
        clips: s.clips || [],
      }));
      return okJson({ sessions: list }, { sessions: list });
    } catch (err) {
      return errJson(err);
    }
  }
);

server.registerTool(
  'app_read_media_chunk',
  {
    description: 'App-only tool: stream bounded base64 chunks of an allowlisted recorded media file into the MCP App player.',
    inputSchema: {
      filePath: z.string().min(1),
      offset: z.number().int().min(0).optional().default(0),
      chunkBytes: z.number().int().min(4096).max(524288).optional().default(420000),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ filePath, offset, chunkBytes }) => {
    try {
      if (!sessions.isAllowedMediaPath(filePath)) {
        throw new Error(`Access denied or media file not found in allowed recording directories: ${filePath}`);
      }
      const abs = path.resolve(filePath);
      const stat = fs.statSync(abs);
      const totalBytes = stat.size;
      const start = Math.min(totalBytes, Math.max(0, offset || 0));
      const toRead = Math.max(0, Math.min(chunkBytes || 420000, totalBytes - start));
      let base64 = '';
      if (toRead > 0) {
        const fd = fs.openSync(abs, 'r');
        try {
          const buf = Buffer.allocUnsafe(toRead);
          const actual = fs.readSync(fd, buf, 0, toRead, start);
          base64 = buf.subarray(0, actual).toString('base64');
        } finally {
          fs.closeSync(fd);
        }
      }
      const payload = {
        filePath: abs,
        mimeType: mimeTypeForExt(abs),
        offset: start,
        bytesRead: toRead,
        totalBytes,
        eof: start + toRead >= totalBytes,
        base64,
      };
      return okJson(payload, payload);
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
