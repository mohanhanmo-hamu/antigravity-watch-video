import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let cachedInfo = null;

function findOnPath(binName) {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, [binName], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    });
    const first = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s && fs.existsSync(s));
    return first || null;
  } catch {
    return null;
  }
}

function resolveFfmpegPath() {
  if (process.env.WATCH_VIDEO_FFMPEG_PATH && fs.existsSync(process.env.WATCH_VIDEO_FFMPEG_PATH)) {
    return { path: process.env.WATCH_VIDEO_FFMPEG_PATH, source: 'env' };
  }
  const onPath = findOnPath('ffmpeg');
  if (onPath) {
    return { path: onPath, source: 'system-path' };
  }
  try {
    const staticPath = require('ffmpeg-static');
    if (staticPath && fs.existsSync(staticPath)) {
      return { path: staticPath, source: 'ffmpeg-static' };
    }
  } catch {
    // fall through
  }
  return { path: null, source: 'missing' };
}

function resolveFfprobePath() {
  if (process.env.WATCH_VIDEO_FFPROBE_PATH && fs.existsSync(process.env.WATCH_VIDEO_FFPROBE_PATH)) {
    return { path: process.env.WATCH_VIDEO_FFPROBE_PATH, source: 'env' };
  }
  const onPath = findOnPath('ffprobe');
  if (onPath) {
    return { path: onPath, source: 'system-path' };
  }
  try {
    const mod = require('ffprobe-static');
    const staticPath = typeof mod === 'string' ? mod : mod?.path;
    if (staticPath && fs.existsSync(staticPath)) {
      return { path: staticPath, source: 'ffprobe-static' };
    }
  } catch {
    // fall through
  }
  return { path: null, source: 'missing' };
}

function findDefaultFont() {
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Windows\\Fonts\\consola.ttf',
          'C:\\Windows\\Fonts\\lucon.ttf',
          'C:\\Windows\\Fonts\\segoeui.ttf',
          'C:\\Windows\\Fonts\\arial.ttf',
        ]
      : process.platform === 'darwin'
        ? [
            '/System/Library/Fonts/Menlo.ttc',
            '/System/Library/Fonts/Supplemental/Courier New.ttf',
            '/System/Library/Fonts/Helvetica.ttc',
          ]
        : [
            '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
            '/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf',
            '/usr/share/fonts/truetype/freefont/FreeMono.ttf',
          ];

  for (const fontPath of candidates) {
    if (fs.existsSync(fontPath)) {
      return fontPath;
    }
  }
  return null;
}

function runQuick(bin, args) {
  try {
    return execFileSync(bin, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 8000,
    });
  } catch (err) {
    return String(err?.stdout || '') + String(err?.stderr || '');
  }
}

export function getFfmpegCapabilities(forceRefresh = false) {
  if (cachedInfo && !forceRefresh) {
    return cachedInfo;
  }

  const ffmpeg = resolveFfmpegPath();
  const ffprobe = resolveFfprobePath();
  const defaultFontFile = findDefaultFont();

  let version = null;
  let hasDrawtext = false;
  let hasLibx264 = false;
  let devices = { gdigrab: false, dshow: false, avfoundation: false, x11grab: false };

  if (ffmpeg.path) {
    const verOut = runQuick(ffmpeg.path, ['-version']);
    version = verOut.split(/\r?\n/)[0]?.trim() || 'unknown';

    const filtersOut = runQuick(ffmpeg.path, ['-hide_banner', '-filters']);
    hasDrawtext = /\bdrawtext\b/.test(filtersOut);

    const encodersOut = runQuick(ffmpeg.path, ['-hide_banner', '-encoders']);
    hasLibx264 = /\blibx264\b/.test(encodersOut);

    const devicesOut = runQuick(ffmpeg.path, ['-hide_banner', '-devices']);
    devices = {
      gdigrab: /\bgdigrab\b/.test(devicesOut),
      dshow: /\bdshow\b/.test(devicesOut),
      avfoundation: /\bavfoundation\b/.test(devicesOut),
      x11grab: /\bx11grab\b/.test(devicesOut),
    };
  }

  cachedInfo = {
    ffmpegPath: ffmpeg.path,
    ffmpegSource: ffmpeg.source,
    ffprobePath: ffprobe.path,
    ffprobeSource: ffprobe.source,
    version,
    hasDrawtext,
    hasLibx264,
    devices,
    defaultFontFile,
  };
  return cachedInfo;
}

export function requireFfmpeg() {
  const info = getFfmpegCapabilities();
  if (!info.ffmpegPath) {
    throw new Error(
      'FFmpeg binary not found. Run `npm install` inside the watch_video plugin directory or install FFmpeg on PATH.'
    );
  }
  return info;
}
