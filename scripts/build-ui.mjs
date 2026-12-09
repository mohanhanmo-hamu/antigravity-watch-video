import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const ENTRY = path.join(ROOT, 'ui', 'src', 'player.js');
const OUT_HTML = path.join(ROOT, 'ui', 'dist', 'player.html');

async function build() {
  const bundled = await esbuild.build({
    entryPoints: [ENTRY],
    bundle: true,
    write: false,
    format: 'iife',
    target: ['es2022'],
    minify: true,
  });

  const jsCode = bundled.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Watch Video QA Player</title>
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: var(--color-background-primary, #0f172a);
      color: var(--color-text-primary, #f8fafc);
      font-family: var(--font-sans, system-ui, -apple-system, Segoe UI, sans-serif);
      font-size: 13px;
    }
    .shell {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 12px;
      min-height: 100%;
    }
    .topbar {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .brand {
      font-weight: 700;
      font-size: 14px;
      letter-spacing: -0.01em;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #f43f5e;
      display: inline-block;
    }
    select, button {
      font-family: inherit;
      font-size: 12px;
      color: var(--color-text-primary, #f8fafc);
      background: var(--color-background-secondary, #1e293b);
      border: 1px solid var(--color-border-primary, rgba(148, 163, 184, 0.35));
      border-radius: 7px;
      padding: 5px 10px;
      cursor: pointer;
    }
    select { flex: 1; min-width: 180px; }
    button:hover {
      border-color: var(--color-ring-info, #38bdf8);
    }
    button.primary {
      background: #0ea5e9;
      border-color: #38bdf8;
      color: #020617;
      font-weight: 600;
    }
    button.active {
      background: rgba(56, 189, 248, 0.22);
      border-color: #38bdf8;
    }
    .opt-in-gate {
      display: none;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      text-align: center;
      gap: 10px;
      padding: 28px 18px;
      border-radius: 12px;
      border: 1px dashed var(--color-border-primary, rgba(148, 163, 184, 0.4));
      background: var(--color-background-secondary, rgba(30, 41, 59, 0.55));
    }
    .workspace {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .pills {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    .pill {
      padding: 4px 9px;
      border-radius: 999px;
      font-size: 11px;
    }
    .stage {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      background: #020617;
      border-radius: 10px;
      padding: 8px;
      border: 1px solid var(--color-border-primary, rgba(148, 163, 184, 0.25));
    }
    video {
      width: 100%;
      max-height: 440px;
      border-radius: 6px;
      background: #000;
    }
    .stage img {
      width: 100%;
      max-height: 460px;
      object-fit: contain;
      border-radius: 6px;
      cursor: crosshair;
    }
    .controls {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
    }
    .btn-group {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }
    .time-readout {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      color: #38bdf8;
      padding: 3px 8px;
      border-radius: 6px;
      background: rgba(15, 23, 42, 0.85);
    }
    .wave-wrap {
      display: none;
      width: 100%;
    }
    .wave-label {
      font-size: 11px;
      color: var(--color-text-secondary, #94a3b8);
      margin-bottom: 4px;
    }
    .wave-wrap img {
      width: 100%;
      height: 64px;
      object-fit: fill;
      border-radius: 6px;
      border: 1px solid var(--color-border-primary, rgba(148, 163, 184, 0.28));
      cursor: pointer;
    }
    .markers {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }
    .marker-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      padding: 4px 8px;
    }
    .marker-chip.audio {
      border-color: rgba(56, 189, 248, 0.5);
    }
    .marker-chip .time {
      font-family: ui-monospace, Consolas, monospace;
      color: var(--color-text-secondary, #94a3b8);
    }
    .audio-summary {
      width: 100%;
      font-size: 12px;
      padding: 6px 10px;
      border-radius: 7px;
      background: rgba(56, 189, 248, 0.12);
      border: 1px solid rgba(56, 189, 248, 0.35);
    }
    .audio-summary.warn {
      background: rgba(244, 63, 94, 0.16);
      border-color: rgba(244, 63, 94, 0.55);
      color: #fda4af;
      font-weight: 600;
    }
    .status {
      font-size: 11px;
      color: var(--color-text-secondary, #94a3b8);
    }
    .status.error {
      color: #fb7185;
    }
    .muted {
      font-size: 11px;
      color: var(--color-text-secondary, #94a3b8);
    }
  </style>
</head>
<body>
  <div class="shell">
    <div class="topbar">
      <span class="brand"><span class="dot"></span> Watch Video QA Player</span>
      <select id="session-select" aria-label="Recording Session"></select>
      <button id="btn-refresh" title="Refresh recordings">↻ Refresh</button>
    </div>

    <div id="opt-in-gate" class="opt-in-gate">
      <div><strong>Playback preview is OFF by default</strong></div>
      <div class="muted">Click below to stream the selected recording into this side pane (zero data is decoded until you opt in).</div>
      <button id="btn-enable-preview" class="primary">▶ Load Video Preview</button>
    </div>

    <div id="player-workspace" class="workspace">
      <div id="asset-pills" class="pills"></div>

      <div id="video-stage" class="stage">
        <video id="video-el" controls playsinline></video>
        <div class="controls">
          <div class="btn-group">
            <button id="btn-play">⏯ Play/Pause</button>
            <button id="btn-prev-frame">⏮ -1f</button>
            <button id="btn-next-frame">+1f ⏭</button>
            <span id="time-readout" class="time-readout">00:00.000 / 00:00.000</span>
          </div>
          <div class="btn-group">
            <button data-speed="0.1">0.1×</button>
            <button data-speed="0.25">0.25×</button>
            <button data-speed="0.5">0.5×</button>
            <button data-speed="1" class="active">1×</button>
            <button data-speed="2">2×</button>
            <button id="btn-ask-gemini" class="primary" style="display:none;">Ask Gemini @ t</button>
          </div>
        </div>
        <div id="waveform-strip-wrap" class="wave-wrap">
          <div class="wave-label">Audio Waveform — click anywhere to seek video</div>
          <img id="waveform-strip" alt="Audio Waveform" />
        </div>
      </div>

      <div id="image-stage" class="stage" style="display:none;">
        <img id="image-el" alt="QA Artifact Preview" />
        <div id="image-caption" class="muted"></div>
      </div>

      <div id="markers-list" class="markers"></div>
    </div>

    <div id="status-bar" class="status">Ready.</div>
  </div>
  <script>${jsCode}</script>
</body>
</html>`;

  fs.mkdirSync(path.dirname(OUT_HTML), { recursive: true });
  fs.writeFileSync(OUT_HTML, html, 'utf8');
  console.log(`Built single-file MCP App UI: ${OUT_HTML} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
