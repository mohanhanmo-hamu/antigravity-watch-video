import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { requireFfmpeg } from '../media/ffmpeg-resolver.mjs';
import { ensureDir } from '../utils/paths.mjs';
import { resolveQualityPreset } from '../utils/presets.mjs';
import { listAudioDevices, startWindowsWasapiLoopback } from './wasapi-loopback.mjs';
import { startWindowsBackgroundWindowCapture } from './window-bg-capture.mjs';

const execFileAsync = promisify(execFile);

const WIN32_ENUM_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public class WvWinInfo {
    public long hwnd;
    public int pid;
    public string process;
    public string title;
    public bool minimized;
    public int x;
    public int y;
    public int width;
    public int height;
}

public class WvWinEnum {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

    [DllImport("user32.dll")]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    public static List<WvWinInfo> ListAll() {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}
        var results = new List<WvWinInfo>();
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
            if (!IsWindowVisible(hWnd)) return true;
            int len = GetWindowTextLength(hWnd);
            if (len <= 0) return true;
            var sb = new StringBuilder(len + 1);
            GetWindowText(hWnd, sb, sb.Capacity);
            string title = sb.ToString().Trim();
            if (string.IsNullOrEmpty(title)) return true;

            RECT r;
            int hr = DwmGetWindowAttribute(hWnd, 9, out r, Marshal.SizeOf(typeof(RECT)));
            if (hr != 0 || (r.Right - r.Left) <= 0 || (r.Bottom - r.Top) <= 0) {
                GetWindowRect(hWnd, out r);
            }
            int w = r.Right - r.Left;
            int h = r.Bottom - r.Top;
            if (w < 40 || h < 40) return true;

            uint procId = 0;
            GetWindowThreadProcessId(hWnd, out procId);
            string procName = "";
            try { procName = Process.GetProcessById((int)procId).ProcessName; } catch {}

            results.Add(new WvWinInfo {
                hwnd = hWnd.ToInt64(),
                pid = (int)procId,
                process = procName,
                title = title,
                minimized = IsIconic(hWnd),
                x = r.Left,
                y = r.Top,
                width = w,
                height = h
            });
            return true;
        }, IntPtr.Zero);
        return results;
    }
}
"@
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$items = [WvWinEnum]::ListAll() | ForEach-Object {
    [PSCustomObject]@{
        hwnd = $_.hwnd
        pid = $_.pid
        process = $_.process
        title = $_.title
        minimized = $_.minimized
        bounds = [PSCustomObject]@{
            x = $_.x
            y = $_.y
            width = $_.width
            height = $_.height
        }
    }
}
if ($null -eq $items) { '[]' } else { ConvertTo-Json -InputObject @($items) -Depth 4 -Compress }
`;

function toEncodedPowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export async function listDesktopWindows(filterText = '') {
  const filter = String(filterText || '').trim().toLowerCase();

  if (process.platform === 'win32') {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', toEncodedPowerShell(WIN32_ENUM_SCRIPT)],
      { timeout: 12000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
    );
    const trimmed = String(stdout || '').trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    if (!filter) return arr;
    return arr.filter(
      (w) =>
        String(w.title || '').toLowerCase().includes(filter) ||
        String(w.process || '').toLowerCase().includes(filter)
    );
  }

  if (process.platform === 'darwin') {
    const script = `
      const app = Application.currentApplication();
      app.includeStandardAdditions = true;
      const se = Application('System Events');
      const procs = se.applicationProcesses.whose({ backgroundOnly: false })();
      const out = [];
      for (const p of procs) {
        try {
          const pname = p.name();
          const pid = p.unixId();
          for (const w of p.windows()) {
            const pos = w.position();
            const sz = w.size();
            out.push({
              pid,
              process: pname,
              title: w.name() || pname,
              minimized: false,
              bounds: { x: pos[0], y: pos[1], width: sz[0], height: sz[1] }
            });
          }
        } catch (e) {}
      }
      JSON.stringify(out);
    `;
    const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', script], {
      timeout: 8000,
    });
    const arr = JSON.parse(stdout || '[]');
    if (!filter) return arr;
    return arr.filter(
      (w) =>
        String(w.title || '').toLowerCase().includes(filter) ||
        String(w.process || '').toLowerCase().includes(filter)
    );
  }

  try {
    const { stdout } = await execFileAsync('wmctrl', ['-lGp'], { timeout: 6000 });
    const rows = stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const parts = line.trim().split(/\s+/);
        return {
          hwnd: parts[0],
          pid: Number(parts[2] || 0),
          process: '',
          title: parts.slice(8).join(' '),
          minimized: false,
          bounds: {
            x: Number(parts[3] || 0),
            y: Number(parts[4] || 0),
            width: Number(parts[5] || 0),
            height: Number(parts[6] || 0),
          },
        };
      });
    if (!filter) return rows;
    return rows.filter((w) => String(w.title || '').toLowerCase().includes(filter));
  } catch {
    return [];
  }
}

async function focusWin32Window(hwnd) {
  if (process.platform !== 'win32' || !hwnd) return;
  const cmd = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WvFocus {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@
[void][WvFocus]::ShowWindow([IntPtr]${Number(hwnd)}, 9)
[void][WvFocus]::SetForegroundWindow([IntPtr]${Number(hwnd)})
`;
  await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', toEncodedPowerShell(cmd)],
    {
      timeout: 5000,
      windowsHide: true,
    }
  ).catch(() => {});
}

function makeEven(n) {
  return Math.max(2, Math.floor(Number(n) / 2) * 2);
}

export async function startDesktopSession({
  sessionId,
  sessionDir,
  qualityPreset = 'balanced',
  captureMode = 'auto',
  hwnd = null,
  windowTitle = null,
  region = null,
  cropRect = null,
  fps = null,
  drawMouse = true,
  focusWindow = false,
  maxDurationSec = 120,
  displayIndex = 0,
  audioMode = 'none',
  audioPid = null,
  audioDevice = null,
}) {
  const caps = requireFfmpeg();
  const quality = resolveQualityPreset(qualityPreset, {
    fps: fps ?? undefined,
  });

  const rawDir = ensureDir(path.join(sessionDir, 'raw'));
  const rawVideoPath = path.join(rawDir, 'desktop.mkv');

  let effectiveMode = captureMode;
  if (effectiveMode === 'auto') {
    if (hwnd || windowTitle) {
      effectiveMode = process.platform === 'win32' ? 'window_background' : 'window_bounds';
    } else if (region && region.width > 0 && region.height > 0) {
      effectiveMode = 'region';
    } else {
      effectiveMode = 'screen';
    }
  }

  let matchedWindow = null;
  let targetHwnd = hwnd ? Number(hwnd) : null;
  let captureBounds = region ? { ...region } : null;

  if (
    (windowTitle || targetHwnd) &&
    ['window_background', 'window_bounds', 'window_gdi'].includes(effectiveMode)
  ) {
    if (!targetHwnd && windowTitle) {
      const windows = await listDesktopWindows(windowTitle);
      matchedWindow = windows.find((w) => !w.minimized) || windows[0];
      if (!matchedWindow) {
        throw new Error(
          `No visible desktop window matched "${windowTitle}". Call list_windows (or pass hwnd from cua-driver) to inspect available windows.`
        );
      }
      targetHwnd = Number(matchedWindow.hwnd);
    } else if (targetHwnd && process.platform === 'win32') {
      // Best-effort lookup to enrich metadata & PID for process audio isolation
      const allWins = await listDesktopWindows('').catch(() => []);
      matchedWindow = allWins.find((w) => Number(w.hwnd) === targetHwnd) || {
        hwnd: targetHwnd,
        pid: audioPid ? Number(audioPid) : 0,
        title: windowTitle || `HWND ${targetHwnd}`,
      };
    }

    if (focusWindow && process.platform === 'win32' && targetHwnd) {
      await focusWin32Window(targetHwnd);
      await new Promise((r) => setTimeout(r, 250));
      if (matchedWindow?.title) {
        const refreshed = await listDesktopWindows(matchedWindow.title).catch(() => []);
        const exact = refreshed.find((w) => Number(w.hwnd) === targetHwnd);
        if (exact) matchedWindow = exact;
      }
    }

    if (effectiveMode === 'window_bounds' && matchedWindow?.bounds) {
      captureBounds = {
        x: Math.max(0, Math.round(matchedWindow.bounds.x)),
        y: Math.max(0, Math.round(matchedWindow.bounds.y)),
        width: makeEven(matchedWindow.bounds.width),
        height: makeEven(matchedWindow.bounds.height),
      };
    }
  }

  const safeFps = Math.max(5, Math.min(60, Number(quality.fps || 30)));
  const safeMaxDur = Math.max(2, Math.min(600, Number(maxDurationSec || 120)));

  let wasapiHandle = null;
  let bgCaptureHandle = null;
  let child = null;
  let embeddedAudio = false;
  let resolvedAudioSource = null;
  const stderrChunks = [];

  // Start Windows WASAPI audio capture (system-wide OR per-PID isolated process tree!)
  const startWindowsAudioIfNeeded = async () => {
    if (process.platform !== 'win32') return;
    if (audioMode === 'system' || audioMode === 'process') {
      const targetPid =
        audioMode === 'process'
          ? Number(audioPid || matchedWindow?.pid || 0)
          : 0;
      if (audioMode === 'process' && !targetPid) {
        throw new Error(
          'audioMode="process" requires audioPid (or a matched windowTitle/hwnd with a known pid).'
        );
      }
      const wavPath = path.join(rawDir, 'desktop-wasapi.wav');
      wasapiHandle = await startWindowsWasapiLoopback({
        outputWavPath: wavPath,
        maxDurationSec: safeMaxDur + 5,
        targetPid,
      });
      resolvedAudioSource =
        `wasapi:${wasapiHandle.actualMode} (${wasapiHandle.sampleRate}Hz ${wasapiHandle.channels}ch)` +
        (wasapiHandle.fallbackNote ? ` [${wasapiHandle.fallbackNote}]` : '');
    }
  };

  let recordingStartMs = Date.now();

  // --- ROUTE 1: Windows Zero-Focus Occlusion-Proof Background HWND Capture ---
  if (effectiveMode === 'window_background') {
    if (process.platform !== 'win32') {
      throw new Error('window_background mode is currently Windows-only; use window_bounds on macOS/Linux.');
    }
    if (!targetHwnd) {
      throw new Error('window_background mode requires either hwnd or windowTitle.');
    }
    await startWindowsAudioIfNeeded();
    try {
      bgCaptureHandle = await startWindowsBackgroundWindowCapture({
        hwnd: targetHwnd,
        outputMkvPath: rawVideoPath,
        fps: safeFps,
        maxDurationSec: safeMaxDur,
        cropRect,
      });
      recordingStartMs = bgCaptureHandle.startedEpochMs;
    } catch (err) {
      if (wasapiHandle) await wasapiHandle.stop().catch(() => {});
      throw err;
    }
  } else {
    // --- ROUTE 2: Standard FFmpeg Screen / Region / Window Bounds Capture ---
    const args = ['-y', '-hide_banner'];

    if (process.platform === 'win32') {
      if (!caps.devices.gdigrab) {
        throw new Error('FFmpeg build does not support Windows gdigrab input device.');
      }
      args.push('-f', 'gdigrab', '-framerate', String(safeFps), '-draw_mouse', drawMouse ? '1' : '0');

      if (effectiveMode === 'window_gdi' && matchedWindow) {
        args.push('-i', `title=${matchedWindow.title}`);
      } else if ((effectiveMode === 'region' || effectiveMode === 'window_bounds') && captureBounds) {
        args.push(
          '-offset_x',
          String(Math.max(0, Math.round(captureBounds.x || 0))),
          '-offset_y',
          String(Math.max(0, Math.round(captureBounds.y || 0))),
          '-video_size',
          `${makeEven(captureBounds.width)}x${makeEven(captureBounds.height)}`,
          '-i',
          'desktop'
        );
      } else {
        args.push('-i', 'desktop');
      }

      if (audioMode === 'mic' || audioMode === 'dshow') {
        let dshowName = audioDevice;
        if (!dshowName) {
          const listed = await listAudioDevices();
          const firstInput = listed.devices.find((d) => d.backend === 'dshow');
          if (!firstInput) {
            throw new Error('No Windows DirectShow audio input device found. Call list_audio_devices to inspect.');
          }
          dshowName = firstInput.name;
        }
        args.push('-f', 'dshow', '-i', `audio=${dshowName}`);
        embeddedAudio = true;
        resolvedAudioSource = `dshow:${dshowName}`;
      } else {
        await startWindowsAudioIfNeeded();
      }
    } else if (process.platform === 'darwin') {
      if (!caps.devices.avfoundation) {
        throw new Error('FFmpeg build does not support macOS avfoundation input device.');
      }
      const audioIdx = audioMode !== 'none' ? String(audioDevice ?? '0') : 'none';
      args.push(
        '-f',
        'avfoundation',
        '-framerate',
        String(safeFps),
        '-capture_cursor',
        drawMouse ? '1' : '0',
        '-capture_mouse_clicks',
        drawMouse ? '1' : '0',
        '-i',
        `${displayIndex}:${audioIdx}`
      );
      if (audioIdx !== 'none') {
        embeddedAudio = true;
        resolvedAudioSource = `avfoundation:${audioIdx}`;
      }
      if ((effectiveMode === 'region' || effectiveMode === 'window_bounds') && captureBounds) {
        args.push(
          '-vf',
          `crop=${makeEven(captureBounds.width)}:${makeEven(captureBounds.height)}:${Math.max(0, Math.round(captureBounds.x || 0))}:${Math.max(0, Math.round(captureBounds.y || 0))}`
        );
      }
    } else {
      if (!caps.devices.x11grab) {
        throw new Error('FFmpeg build does not support Linux x11grab input device.');
      }
      const display = process.env.DISPLAY || ':0.0';
      args.push('-f', 'x11grab', '-framerate', String(safeFps), '-draw_mouse', drawMouse ? '1' : '0');
      if ((effectiveMode === 'region' || effectiveMode === 'window_bounds') && captureBounds) {
        args.push(
          '-video_size',
          `${makeEven(captureBounds.width)}x${makeEven(captureBounds.height)}`,
          '-i',
          `${display}+${Math.max(0, Math.round(captureBounds.x || 0))},${Math.max(0, Math.round(captureBounds.y || 0))}`
        );
      } else {
        args.push('-i', display);
      }
      if (audioMode !== 'none') {
        const pulseSrc = audioDevice || (audioMode === 'system' || audioMode === 'process' ? 'default.monitor' : 'default');
        args.push('-f', 'pulse', '-i', pulseSrc);
        embeddedAudio = true;
        resolvedAudioSource = `pulse:${pulseSrc}`;
      }
    }

    args.push(
      '-t',
      String(safeMaxDur),
      '-c:v',
      caps.hasLibx264 ? 'libx264' : 'mpeg4',
      '-preset',
      'ultrafast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p'
    );
    if (embeddedAudio) {
      args.push('-c:a', 'pcm_s16le', '-ar', '48000');
    }
    args.push(rawVideoPath);

    child = spawn(caps.ffmpegPath, args, {
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
    });

    child.stderr.on('data', (buf) => {
      stderrChunks.push(buf.toString('utf8'));
      if (stderrChunks.length > 40) stderrChunks.shift();
    });

    recordingStartMs = Date.now();

    try {
      await new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve();
          }
        }, 650);

        child.once('exit', (code) => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            const tail = stderrChunks.join('').slice(-900);
            const hint = /error 5/i.test(tail)
              ? ' [Windows ERROR_ACCESS_DENIED: the current process lacks interactive desktop capture access — e.g. running inside a UI-isolated terminal sandbox, locked screen, or Session 0. When launched via Antigravity plugin mcp_config.json on an unlocked desktop, desktop capture works normally.]'
              : '';
            reject(new Error(`FFmpeg desktop capture exited immediately (code ${code}): ${tail}${hint}`));
          }
        });

        child.once('error', (err) => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
      });
    } catch (err) {
      if (wasapiHandle) await wasapiHandle.stop().catch(() => {});
      throw err;
    }
  }

  const session = {
    id: sessionId,
    engine: 'desktop',
    status: 'recording',
    sessionDir,
    rawDir,
    rawVideoPath,
    child,
    bgCaptureHandle,
    wasapiHandle,
    recordAudio: audioMode !== 'none',
    embeddedAudio,
    quality,
    stderrChunks,
    recordingStartMs,
    captureInfo: {
      captureMode: effectiveMode,
      zeroFocusOcclusionProof: effectiveMode === 'window_background',
      qualityPreset: quality.preset,
      fps: safeFps,
      maxDurationSec: safeMaxDur,
      hwnd: targetHwnd,
      matchedWindow,
      captureBounds: bgCaptureHandle
        ? { width: bgCaptureHandle.width, height: bgCaptureHandle.height, cropRect }
        : captureBounds,
      drawMouse: effectiveMode === 'window_background' ? false : drawMouse,
      audioMode,
      audioSource: resolvedAudioSource,
    },
    markers: [],
    timeline: [
      {
        step: 1,
        type: 'desktop_capture_start',
        detail: matchedWindow
          ? `${effectiveMode}: ${matchedWindow.title} (hwnd=${targetHwnd})`
          : captureBounds
            ? `${effectiveMode}: ${captureBounds.width}x${captureBounds.height}@(${captureBounds.x},${captureBounds.y})`
            : effectiveMode,
        tStartSec: 0,
        tEndSec: 0,
        ok: true,
      },
    ],
  };

  if (child) {
    child.once('exit', () => {
      if (session.status === 'recording') {
        session.status = 'exited_early';
      }
    });
  }

  return session;
}

export function addDesktopMarker(session, label) {
  const tSec = Number(((Date.now() - session.recordingStartMs) / 1000).toFixed(3));
  const entry = { label: String(label || `marker-${session.markers.length + 1}`), tSec };
  session.markers.push(entry);
  return entry;
}

export async function stopDesktopSession(session) {
  const { child, bgCaptureHandle, wasapiHandle, rawVideoPath, recordingStartMs, stderrChunks } =
    session;

  const stopVideo = async () => {
    if (bgCaptureHandle) {
      await bgCaptureHandle.stop();
      return;
    }
    if (child && child.exitCode === null && !child.killed) {
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (!done) {
            done = true;
            resolve();
          }
        };

        child.once('exit', finish);

        try {
          child.stdin.write('q\n');
          child.stdin.end();
        } catch {}

        const softTimer = setTimeout(() => {
          if (!done && child.exitCode === null) {
            try {
              child.kill('SIGINT');
            } catch {}
          }
        }, 3500);

        const hardTimer = setTimeout(() => {
          if (!done && child.exitCode === null) {
            try {
              child.kill('SIGKILL');
            } catch {}
            finish();
          }
        }, 6500);

        child.once('exit', () => {
          clearTimeout(softTimer);
          clearTimeout(hardTimer);
        });
      });
    }
  };

  const [, rawAudioPath] = await Promise.all([
    stopVideo(),
    wasapiHandle ? wasapiHandle.stop().catch(() => null) : Promise.resolve(null),
  ]);

  const durationApproxSec = Number(((Date.now() - recordingStartMs) / 1000).toFixed(3));
  session.status = 'stopped';

  if (!fs.existsSync(rawVideoPath) || fs.statSync(rawVideoPath).size === 0) {
    const tail = bgCaptureHandle
      ? bgCaptureHandle.getStderrTail()
      : stderrChunks.join('').slice(-800);
    throw new Error(`Desktop recording produced no video file at ${rawVideoPath}. Log: ${tail}`);
  }

  const audioOffsetSec =
    wasapiHandle && rawAudioPath
      ? Number(((wasapiHandle.startedEpochMs - recordingStartMs) / 1000).toFixed(3))
      : 0;

  return {
    rawVideoPath,
    rawAudioPath,
    audioOffsetSec,
    audioCaptureSummary: session.recordAudio
      ? {
          enabled: true,
          source: session.captureInfo.audioSource,
          embeddedInRawVideo: session.embeddedAudio,
          separateAudioWav: rawAudioPath,
          audioOffsetSec,
        }
      : { enabled: false },
    durationApproxSec,
    markers: session.markers,
    timeline: session.timeline,
    captureInfo: session.captureInfo,
    ffmpegStderrTail: bgCaptureHandle
      ? bgCaptureHandle.getStderrTail()
      : stderrChunks.join('').slice(-500),
  };
}
