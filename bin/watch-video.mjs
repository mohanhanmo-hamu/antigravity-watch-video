#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkgPath = path.resolve(__dirname, '..', 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

const args = process.argv.slice(2);

if (args.includes('-v') || args.includes('--version')) {
  process.stdout.write(`${pkg.version}\n`);
  process.exit(0);
}

if (args.includes('-h') || args.includes('--help')) {
  process.stdout.write(
    [
      `${pkg.name} v${pkg.version}`,
      '',
      'Dual-engine video & audio QA MCP server (Playwright CDP Web + Zero-Focus Desktop).',
      'Runs as a stdio Model Context Protocol (MCP) server by default.',
      '',
      'Usage:',
      '  npx -y antigravity-watch-video          Start MCP server over stdio',
      '  npx -y antigravity-watch-video -v       Print version',
      '  npx -y antigravity-watch-video -h       Show help',
      '',
      'Environment variables:',
      '  WATCH_VIDEO_OUTPUT_DIR    Override default recording output directory',
      '  WATCH_VIDEO_BROWSER_PATH  Custom Chromium/Chrome/Edge executable path',
      '  WATCH_VIDEO_FFMPEG_PATH   Custom FFmpeg binary path',
      '  WATCH_VIDEO_FFPROBE_PATH  Custom FFprobe binary path',
      '',
      `Docs: ${pkg.homepage}`,
      '',
    ].join('\n')
  );
  process.exit(0);
}

await import('../src/mcp-server.mjs');
