import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');

function isInstalledInNodeModules(dirPath) {
  const segments = path.resolve(dirPath).split(path.sep);
  return segments.includes('node_modules');
}

export function getDefaultRecordingsRoot() {
  if (process.env.WATCH_VIDEO_OUTPUT_DIR) {
    return path.resolve(process.env.WATCH_VIDEO_OUTPUT_DIR);
  }
  if (process.env.PLUGIN_DATA) {
    return path.join(path.resolve(process.env.PLUGIN_DATA), 'recordings');
  }
  if (isInstalledInNodeModules(PLUGIN_ROOT)) {
    return path.join(os.homedir(), '.watch-video', 'recordings');
  }
  return path.join(PLUGIN_ROOT, 'recordings');
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

export function sanitizeSlug(input, fallback = 'session') {
  const cleaned = String(input || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return cleaned || fallback;
}

export function createSessionPaths(kind, label = '', customOutputDir = null) {
  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    '-',
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('');
  const rand = crypto.randomBytes(3).toString('hex');
  const slug = label ? `${sanitizeSlug(label)}-` : '';
  const sessionId = `${kind}-${stamp}-${slug}${rand}`;
  const baseRoot = customOutputDir
    ? path.resolve(customOutputDir)
    : getDefaultRecordingsRoot();
  const sessionDir = ensureDir(path.join(baseRoot, sessionId));
  return { sessionId, sessionDir, baseRoot };
}

export function formatSec(sec) {
  const clamped = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(clamped / 60);
  const rem = clamped - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(3).padStart(6, '0')}`;
}

export function toPosixPath(p) {
  return String(p || '').replace(/\\/g, '/');
}

/**
 * Escapes a filesystem path for FFmpeg filter arguments (such as drawtext fontfile=).
 */
export function escapeFfmpegFilterPath(p) {
  return toPosixPath(p)
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\\\'");
}
