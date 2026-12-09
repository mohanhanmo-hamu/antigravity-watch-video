import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { requireFfmpeg } from '../media/ffmpeg-resolver.mjs';

function toEncodedPowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/**
 * Zero-focus, occlusion-proof Windows background window capture via
 * PrintWindow(hWnd, hdc, PW_RENDERFULLCONTENT = 0x2).
 *
 * Streams raw BGRA frames continuously over stdout directly into FFmpeg stdin,
 * capturing GPU-accelerated Electron / Chromium / Antigravity / DirectX windows
 * even when completely covered by other windows (never steals focus).
 * Only constraint: target HWND must not be minimized to the taskbar.
 */
const WIN32_BG_CAPTURE_CSHARP = `
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class WvBgWindowCapture {
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr hdc);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr hdc);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr hObject);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFO pbmi, uint iUsage, out IntPtr ppvBits, IntPtr hSection, uint dwOffset);
    [DllImport("gdi32.dll")] private static extern bool BitBlt(IntPtr hdcDest, int nXDest, int nYDest, int nWidth, int nHeight, IntPtr hdcSrc, int nXSrc, int nYSrc, uint dwRop);

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct BITMAPINFOHEADER {
        public uint biSize;
        public int biWidth;
        public int biHeight;
        public ushort biPlanes;
        public ushort biBitCount;
        public uint biCompression;
        public uint biSizeImage;
        public int biXPelsPerMeter;
        public int biYPelsPerMeter;
        public uint biClrUsed;
        public uint biClrImportant;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BITMAPINFO {
        public BITMAPINFOHEADER bmiHeader;
        public uint bmiColors;
    }

    private const uint PW_RENDERFULLCONTENT = 0x00000002;
    private const uint SRCCOPY = 0x00CC0020;

    public static void CaptureLoop(long hwndLong, int fps, int maxDurationSec, string stopFlagPath, int cropX, int cropY, int cropW, int cropH) {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}

        IntPtr hWnd = new IntPtr(hwndLong);
        if (!IsWindow(hWnd)) {
            throw new Exception("Target HWND " + hwndLong + " is not a valid window.");
        }
        if (IsIconic(hWnd)) {
            throw new Exception("Target HWND " + hwndLong + " is minimized. Windows pauses DWM rendering for minimized windows; unminimize it (it can remain behind other windows) or pass focusWindow=true.");
        }

        RECT wr;
        if (!GetWindowRect(hWnd, out wr)) {
            throw new Exception("GetWindowRect failed for HWND " + hwndLong);
        }
        int winW = Math.Max(2, wr.Right - wr.Left);
        int winH = Math.Max(2, wr.Bottom - wr.Top);

        int srcX = Math.Max(0, cropX);
        int srcY = Math.Max(0, cropY);
        int outW = cropW > 0 ? Math.Min(cropW, Math.Max(2, winW - srcX)) : winW;
        int outH = cropH > 0 ? Math.Min(cropH, Math.Max(2, winH - srcY)) : winH;
        outW = Math.Max(2, outW & ~1);
        outH = Math.Max(2, outH & ~1);

        IntPtr screenDC = GetDC(IntPtr.Zero);
        IntPtr fullDC = CreateCompatibleDC(screenDC);
        IntPtr outDC = CreateCompatibleDC(screenDC);

        BITMAPINFO fullBmi = new BITMAPINFO();
        fullBmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
        fullBmi.bmiHeader.biWidth = winW;
        fullBmi.bmiHeader.biHeight = -winH; // top-down BGRA
        fullBmi.bmiHeader.biPlanes = 1;
        fullBmi.bmiHeader.biBitCount = 32;
        fullBmi.bmiHeader.biCompression = 0;

        IntPtr fullBits;
        IntPtr fullBmp = CreateDIBSection(screenDC, ref fullBmi, 0, out fullBits, IntPtr.Zero, 0);
        IntPtr oldFull = SelectObject(fullDC, fullBmp);

        BITMAPINFO outBmi = new BITMAPINFO();
        outBmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
        outBmi.bmiHeader.biWidth = outW;
        outBmi.bmiHeader.biHeight = -outH; // top-down BGRA
        outBmi.bmiHeader.biPlanes = 1;
        outBmi.bmiHeader.biBitCount = 32;
        outBmi.bmiHeader.biCompression = 0;

        IntPtr outBits;
        IntPtr outBmp = CreateDIBSection(screenDC, ref outBmi, 0, out outBits, IntPtr.Zero, 0);
        IntPtr oldOut = SelectObject(outDC, outBmp);

        int frameBytes = outW * outH * 4;
        byte[] frameBuf = new byte[frameBytes];
        bool needsCrop = (srcX != 0 || srcY != 0 || outW != winW || outH != winH);

        // Verify first frame captures cleanly before reporting READY
        bool ok = PrintWindow(hWnd, fullDC, PW_RENDERFULLCONTENT);
        if (!ok) {
            PrintWindow(hWnd, fullDC, 0);
        }

        long startEpochMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        Console.Error.WriteLine("READY " + startEpochMs + " " + outW + " " + outH);
        Console.Error.Flush();

        try {
            Stream stdout = Console.OpenStandardOutput();
            double frameIntervalMs = 1000.0 / Math.Max(1, fps);
            var sw = Stopwatch.StartNew();
            long frameIndex = 0;

            while (sw.Elapsed.TotalSeconds < maxDurationSec) {
                if (File.Exists(stopFlagPath)) break;
                if (!IsWindow(hWnd)) break;

                if (!IsIconic(hWnd)) {
                    if (!PrintWindow(hWnd, fullDC, PW_RENDERFULLCONTENT)) {
                        PrintWindow(hWnd, fullDC, 0);
                    }
                    if (needsCrop) {
                        BitBlt(outDC, 0, 0, outW, outH, fullDC, srcX, srcY, SRCCOPY);
                        Marshal.Copy(outBits, frameBuf, 0, frameBytes);
                    } else {
                        Marshal.Copy(fullBits, frameBuf, 0, frameBytes);
                    }
                }

                try {
                    stdout.Write(frameBuf, 0, frameBytes);
                } catch {
                    break;
                }

                frameIndex++;
                double nextTargetMs = frameIndex * frameIntervalMs;
                int sleepMs = (int)(nextTargetMs - sw.Elapsed.TotalMilliseconds);
                if (sleepMs > 1) {
                    Thread.Sleep(sleepMs);
                }
            }
            stdout.Flush();
        } finally {
            SelectObject(fullDC, oldFull);
            SelectObject(outDC, oldOut);
            DeleteObject(fullBmp);
            DeleteObject(outBmp);
            DeleteDC(fullDC);
            DeleteDC(outDC);
            ReleaseDC(IntPtr.Zero, screenDC);
        }
    }
}
`;

export async function startWindowsBackgroundWindowCapture({
  hwnd,
  outputMkvPath,
  fps = 24,
  maxDurationSec = 120,
  cropRect = null,
}) {
  if (process.platform !== 'win32') {
    throw new Error('window_background PrintWindow capture is currently supported on Windows.');
  }

  const caps = requireFfmpeg();
  const safeFps = Math.max(5, Math.min(60, Number(fps || 24)));
  const safeMaxDur = Math.max(2, Math.min(600, Number(maxDurationSec || 120)));
  const stopFlagPath = `${outputMkvPath}.bgstop`;
  if (fs.existsSync(stopFlagPath)) {
    fs.rmSync(stopFlagPath, { force: true });
  }

  const cx = Math.max(0, Math.round(cropRect?.x || 0));
  const cy = Math.max(0, Math.round(cropRect?.y || 0));
  const cw = Math.max(0, Math.round(cropRect?.width || 0));
  const ch = Math.max(0, Math.round(cropRect?.height || 0));

  const psFilePath = `${outputMkvPath}.bg.ps1`;
  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
${WIN32_BG_CAPTURE_CSHARP}
"@
[WvBgWindowCapture]::CaptureLoop(${Number(hwnd)}L, ${safeFps}, ${safeMaxDur}, '${stopFlagPath.replace(/'/g, "''")}', ${cx}, ${cy}, ${cw}, ${ch})
`;
  fs.writeFileSync(psFilePath, `\uFEFF${psScript}`, 'utf8');

  const captureChild = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psFilePath],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );

  const stderrChunks = [];
  const readyInfo = await new Promise((resolve, reject) => {
    let settled = false;
    let errBuf = '';

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(
          new Error(
            `Background window capture timed out waiting for first frame. stderr: ${errBuf.slice(-700)}`
          )
        );
      }
    }, 10000);

    captureChild.stderr.on('data', (buf) => {
      const txt = buf.toString('utf8');
      errBuf += txt;
      stderrChunks.push(txt);
      if (stderrChunks.length > 30) stderrChunks.shift();

      const m = errBuf.match(/READY\s+(\d+)\s+(\d+)\s+(\d+)/);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({
          startedEpochMs: Number(m[1]),
          width: Number(m[2]),
          height: Number(m[3]),
        });
      }
    });

    captureChild.once('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(
          new Error(
            `Background window capture exited before ready (code ${code}): ${errBuf.slice(-900)}`
          )
        );
      }
    });
  });

  const ffArgs = [
    '-y',
    '-hide_banner',
    '-f',
    'rawvideo',
    '-pixel_format',
    'bgra',
    '-video_size',
    `${readyInfo.width}x${readyInfo.height}`,
    '-framerate',
    String(safeFps),
    '-i',
    'pipe:0',
    '-t',
    String(safeMaxDur),
    '-c:v',
    caps.hasLibx264 ? 'libx264' : 'mpeg4',
    '-preset',
    'ultrafast',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    outputMkvPath,
  ];

  const ffmpegChild = spawn(caps.ffmpegPath, ffArgs, {
    stdio: ['pipe', 'ignore', 'pipe'],
    windowsHide: true,
  });

  const ffStderr = [];
  ffmpegChild.stderr.on('data', (buf) => {
    ffStderr.push(buf.toString('utf8'));
    if (ffStderr.length > 30) ffStderr.shift();
  });

  // Pipe raw BGRA frames straight into FFmpeg stdin
  captureChild.stdout.pipe(ffmpegChild.stdin);
  ffmpegChild.stdin.on('error', () => {
    // Ignore EPIPE on shutdown
  });

  return {
    captureChild,
    ffmpegChild,
    stopFlagPath,
    startedEpochMs: readyInfo.startedEpochMs,
    width: readyInfo.width,
    height: readyInfo.height,
    fps: safeFps,
    getStderrTail: () => `${stderrChunks.join('').slice(-300)}\n${ffStderr.join('').slice(-400)}`,
    stop: async () => {
      try {
        fs.writeFileSync(stopFlagPath, 'stop', 'utf8');
      } catch {}

      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (!done) {
            done = true;
            resolve();
          }
        };

        const waitBoth = () => {
          if (
            (captureChild.exitCode !== null || captureChild.killed) &&
            (ffmpegChild.exitCode !== null || ffmpegChild.killed)
          ) {
            finish();
          }
        };

        captureChild.once('exit', () => {
          try {
            ffmpegChild.stdin.end();
          } catch {}
          waitBoth();
        });
        ffmpegChild.once('exit', waitBoth);
        waitBoth();

        setTimeout(() => {
          if (captureChild.exitCode === null) {
            try {
              captureChild.kill('SIGKILL');
            } catch {}
          }
          try {
            ffmpegChild.stdin.end();
          } catch {}
        }, 3500);

        setTimeout(() => {
          if (ffmpegChild.exitCode === null) {
            try {
              ffmpegChild.kill('SIGKILL');
            } catch {}
          }
          finish();
        }, 6500);
      });

      fs.rmSync(stopFlagPath, { force: true });
      fs.rmSync(psFilePath, { force: true });
      return outputMkvPath;
    },
  };
}
