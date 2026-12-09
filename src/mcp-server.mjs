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

const sessions = new SessionManager();

const server = new McpServer({
  name: 'watch-video',
  version: '0.2.0',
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

const qualityPresetEnum = z
  .enum(['draft', 'balanced', 'high', 'ultra'])
  .optional()
  .describe(
    'Quality preset: draft (480p/15fps/crf28, lowest tokens), balanced (720p/30fps/crf23, default), high (900p/30fps/crf19), ultra (1080p/60fps/crf16).'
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

async function finalizeAndExportSession(session, opts = {}) {
  const stopData =
    session.engine === 'web'
      ? await stopWebSession(session)
      : await stopDesktopSession(session);

  if (!stopData.rawVideoPath || !fs.existsSync(stopData.rawVideoPath)) {
    throw new Error('Recording stopped but no raw video file was produced.');
  }

  const presetBase = resolveQualityPreset(opts.qualityPreset || session.quality?.preset || 'balanced', {
    maxWidth: opts.maxWidth ?? session.quality?.maxWidth,
    fps: opts.targetFps ?? session.quality?.fps,
    crf: opts.crf ?? session.quality?.crf,
  });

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
      ? 'Call read_file on videoPath to natively watch AND listen to the full test, and inspect waveformPath for exact audio timing/clipping/dropouts. Then use inspect_clip for slow-motion video + contact sheet + audio clip checks.'
      : 'Call read_file on videoPath to watch the full test natively. Then call inspect_clip on key animation/marker time ranges (slowFactor 5-8x + contact sheet) to catch sub-second glitches missed by 1 FPS sampling.',
  };
}

// 1. check_environment
server.tool(
  'check_environment',
  'Inspect available recording backends (Web Chromium/Chrome/Edge, Desktop FFmpeg/FFprobe, audio loopback/input capabilities, quality presets) and active sessions.',
  {},
  async () => {
    try {
      const ffmpeg = getFfmpegCapabilities(true);
      const browser = resolveBrowserExecutable();
      const audio = await listAudioDevices();
      return okJson({
        version: '0.2.0',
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

// 3. list_audio_devices
server.tool(
  'list_audio_devices',
  'List available system loopback and microphone/input audio capture devices for Desktop audio recording.',
  {},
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
server.tool(
  'start_web_recording',
  'Start a Playwright + CDP Web recording session with selectable qualityPreset (draft/balanced/high/ultra), custom resolution/fps, visual telemetry overlay, and optional in-page audio capture (recordAudio=true captures Web Audio & <audio>/<video> even headlessly).',
  {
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

// 6. start_desktop_recording
server.tool(
  'start_desktop_recording',
  'Start an FFmpeg desktop, window, or region screen recording session with selectable qualityPreset, fps, maxDurationSec, and optional audio capture (audioMode="system" uses Windows WASAPI Loopback to record speaker output without Stereo Mix!).',
  {
    label: z.string().optional().describe('Short label used in the recording session folder name.'),
    qualityPreset: qualityPresetEnum,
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
    fps: z.number().int().min(5).max(60).optional().describe('Capture framerate override (5-60fps).'),
    audioMode: z
      .enum(['none', 'system', 'mic', 'dshow'])
      .optional()
      .default('none')
      .describe('Audio capture mode: none (video only), system (Windows WASAPI Loopback / Linux pulse monitor), mic (default input), or dshow (specific audioDevice).'),
    audioDevice: z
      .string()
      .optional()
      .describe('Optional audio device name/index from list_audio_devices (for dshow/mic/avfoundation/pulse).'),
    drawMouse: z.boolean().optional().default(true).describe('Include OS mouse pointer in the capture.'),
    focusWindow: z
      .boolean()
      .optional()
      .default(false)
      .describe('On Windows, bring matched window to foreground before starting window_bounds capture.'),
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
  async (params) => {
    try {
      const { sessionId, sessionDir } = createSessionPaths('desktop', params.label, params.outputDir);
      const session = await startDesktopSession({
        sessionId,
        sessionDir,
        qualityPreset: params.qualityPreset || 'balanced',
        captureMode: params.captureMode,
        windowTitle: params.windowTitle,
        region: params.region,
        fps: params.fps,
        audioMode: params.audioMode,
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
          'Perform your desktop/UI test actions (optionally call add_marker at key transitions), then call stop_recording to finalize the MP4 and inspect it via read_file.',
      });
    } catch (err) {
      return errJson(err);
    }
  }
);

// 7. record_timed (one-shot timed recording for either Web or Desktop)
server.tool(
  'record_timed',
  'One-shot timed recording for either Web or Desktop engine: choose exact durationSec, qualityPreset, and audio settings, optionally run web actions, automatically stop & export MP4 (plus audio analysis & waveform if audio enabled), and return videoPath in a single call.',
  {
    engine: z.enum(['web', 'desktop']).describe('Recording engine to use.'),
    durationSec: z.number().min(0.5).max(120).describe('How long to record in seconds (for web, extra observation hold after optional actions).'),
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
    captureMode: z.enum(['auto', 'screen', 'region', 'window_bounds', 'window_gdi']).optional().default('auto'),
    windowTitle: z.string().optional().describe('[Desktop] Window title substring.'),
    region: z
      .object({
        x: z.number().int().min(0),
        y: z.number().int().min(0),
        width: z.number().int().min(32),
        height: z.number().int().min(32),
      })
      .optional(),
    audioMode: z.enum(['none', 'system', 'mic', 'dshow']).optional().default('none').describe('[Desktop] Audio capture mode.'),
    audioDevice: z.string().optional(),
    focusWindow: z.boolean().optional().default(false),
    // Export options
    burnTimestamp: z.boolean().optional().default(false),
    exportAudioMp3: z.boolean().optional().default(false),
    outputDir: z.string().optional(),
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
          windowTitle: params.windowTitle,
          region: params.region,
          fps: params.targetFps,
          audioMode: params.audioMode,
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
server.tool(
  'add_marker',
  'Record a named timestamp bookmark during an active Web or Desktop recording so you can jump straight to that time range with inspect_clip afterward.',
  {
    sessionId: z.string().optional().describe('Active session ID (optional if only one session is active).'),
    label: z.string().min(1).describe('Short descriptive bookmark label (e.g., "modal-open", "chime-trigger").'),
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

// 9. stop_recording
server.tool(
  'stop_recording',
  'Stop an active Web or Desktop recording, transcode it into a clean H.264 MP4 (muxing audio if recorded), optionally analyze audio loudness/silences/waveform PNG, save session-report.json, and return paths ready for read_file.',
  {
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

// 10. inspect_clip
server.tool(
  'inspect_clip',
  'Extract a slow-motion MP4 clip (time-stretched 4x-20x with original real-world timestamps burned in), an optional NxM frame contact-sheet PNG, and (when source has audio) an isolated clip MP3 + clip waveform PNG for [startSec, endSec].',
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
server.tool(
  'analyze_audio',
  'Run FFmpeg audio diagnostics (mean/max dB loudness, clipping detection, silence & active-sound millisecond intervals, waveform PNG, and optional MP3 export) on any video/audio file or completed sessionId.',
  {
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
server.tool(
  'probe_video',
  'Inspect metadata (duration, resolution, FPS, video/audio codecs, sample rate, channels, file size) of any media file and get Gemini sampling guidance.',
  {
    videoPathOrSessionId: z.string().describe('Absolute path to a video/audio file or completed sessionId.'),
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
server.tool(
  'list_sessions',
  'List currently active recording sessions and recent completed sessions with their exported video/audio paths.',
  {},
  async () => {
    try {
      return okJson(sessions.listAll());
    } catch (err) {
      return errJson(err);
    }
  }
);

// 14. cleanup_recordings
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
