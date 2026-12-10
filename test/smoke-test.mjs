import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startWindowsWasapiLoopback } from '../src/engines/wasapi-loopback.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'package.json'), 'utf8'));
const TEST_OUTPUT_DIR = path.join(PLUGIN_ROOT, 'test', 'output');

function parseToolJson(result) {
  assert.ok(!result.isError, `Tool returned error: ${JSON.stringify(result)}`);
  const text = result.content?.[0]?.text;
  assert.ok(text, 'Expected JSON text content from MCP tool');
  return JSON.parse(text);
}

/**
 * Spawns a lightweight animated WinForms window inside the current session so we can
 * run a REAL live end-to-end test of PrintWindow(PW_RENDERFULLCONTENT) window_background
 * capture even inside a UI-isolated terminal sandbox!
 */
async function spawnTestWinFormsWindow() {
  const stopFile = path.join(TEST_OUTPUT_DIR, 'winforms-stop.flag');
  fs.rmSync(stopFile, { force: true });
  const psScript = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = 'WatchVideoBgTestWindow'
$form.Size = New-Object System.Drawing.Size(480, 300)
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point(80, 80)
$form.BackColor = [System.Drawing.Color]::FromArgb(15, 23, 42)
$form.ShowInTaskbar = $false
$tick = 0
$form.Add_Paint({
  param($s, $e)
  $g = $e.Graphics
  $b = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(56, 189, 248))
  $x = 20 + (($script:tick * 12) % 360)
  $g.FillEllipse($b, $x, 110, 56, 56)
  $b.Dispose()
})
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 50
$timer.Add_Tick({
  if (Test-Path '${stopFile.replace(/'/g, "''")}') { $form.Close(); return }
  $script:tick++
  $form.Invalidate()
})
$form.Add_Shown({
  [Console]::WriteLine("HWND " + $form.Handle.ToInt64() + " " + $PID)
  [Console]::Out.Flush()
  $timer.Start()
})
[System.Windows.Forms.Application]::Run($form)
`;
  const psPath = path.join(TEST_OUTPUT_DIR, 'winforms-demo.ps1');
  fs.writeFileSync(psPath, `\uFEFF${psScript}`, 'utf8');
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psPath],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false }
  );

  const info = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('WinForms test window did not start in 6s')), 6000);
    child.stdout.on('data', (b) => {
      out += b.toString('utf8');
      const m = out.match(/HWND\s+(\d+)\s+(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ hwnd: Number(m[1]), pid: Number(m[2]) });
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`WinForms exited early with code ${code}`));
    });
  });

  return {
    ...info,
    close: async () => {
      try {
        fs.writeFileSync(stopFile, '1', 'utf8');
      } catch {}
      await new Promise((r) => {
        const t = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {}
          r();
        }, 2500);
        child.once('exit', () => {
          clearTimeout(t);
          r();
        });
      });
      fs.rmSync(stopFile, { force: true });
      fs.rmSync(psPath, { force: true });
    },
  };
}

async function run() {
  fs.rmSync(TEST_OUTPUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(TEST_OUTPUT_DIR, { recursive: true });

  // Verify CLI bin entry (--version / --help) before launching stdio MCP server
  const binPath = path.join(PLUGIN_ROOT, 'bin', 'watch-video.mjs');
  const cliVersion = execFileSync(process.execPath, [binPath, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(cliVersion, PKG.version, 'CLI --version should match package.json version');
  const cliHelp = execFileSync(process.execPath, [binPath, '--help'], { encoding: 'utf8' });
  assert.ok(cliHelp.includes('npx -y antigravity-watch-video'), 'CLI --help should document npx usage');

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [binPath],
    cwd: PLUGIN_ROOT,
  });

  const client = new Client(
    { name: 'watch-video-smoke-test', version: PKG.version },
    { capabilities: {} }
  );

  await client.connect(transport);
  console.log(`1. Connected to watch-video v${PKG.version} MCP server via bin/watch-video.mjs over stdio.`);

  try {
    const toolsList = await client.listTools();
    const byName = new Map(toolsList.tools.map((t) => [t.name, t]));
    console.log(`2. Discovered ${toolsList.tools.length} MCP tools.`);
    assert.equal(toolsList.tools.length, 17, 'Expected 15 model tools + 2 app-only tools = 17');

    // Verify playback UI is strictly OFF by default on stop_recording / inspect_clip
    assert.equal(byName.get('stop_recording')?._meta?.ui, undefined, 'stop_recording must NOT attach UI');
    assert.equal(byName.get('inspect_clip')?._meta?.ui, undefined, 'inspect_clip must NOT attach UI');
    assert.equal(
      byName.get('open_video_player')?._meta?.ui?.resourceUri,
      'ui://watch-video/player.html',
      'open_video_player must point to ui://watch-video/player.html'
    );
    assert.deepEqual(
      byName.get('app_read_media_chunk')?._meta?.ui?.visibility,
      ['app'],
      'app_read_media_chunk must be app-only'
    );

    // Verify MCP App HTML resource
    const resRead = await client.readResource({ uri: 'ui://watch-video/player.html' });
    const htmlItem = resRead.contents?.[0];
    assert.equal(htmlItem?.mimeType, 'text/html;profile=mcp-app');
    assert.ok(htmlItem?.text?.includes('Watch Video QA Player'));
    console.log(
      `3. Verified MCP App resource ui://watch-video/player.html (${(Buffer.byteLength(htmlItem.text) / 1024).toFixed(1)} KB, opt-in only).`
    );

    // Environment & audio devices
    const envRes = parseToolJson(await client.callTool({ name: 'check_environment', arguments: {} }));
    assert.equal(envRes.version, PKG.version);
    assert.equal(envRes.webEngine.ready, true);
    assert.equal(envRes.desktopEngine.ready, true);
    console.log(`4. Environment check v${PKG.version} OK:`, {
      zeroFocusBgSupported: envRes.desktopEngine.zeroFocusWindowBackgroundSupported,
      perPidAudioSupported: envRes.desktopEngine.perProcessAudioIsolationSupported,
      playerDefault: envRes.playerUi.defaultBehavior,
    });

    // --- TEST A: WEB ENGINE VIDEO + AUDIO ---
    const fixtureUrl = pathToFileURL(
      path.join(PLUGIN_ROOT, 'test', 'fixtures', 'animation-bug-lab.html')
    ).href;

    const webStart = parseToolJson(
      await client.callTool({
        name: 'start_web_recording',
        arguments: {
          url: fixtureUrl,
          label: 'v03-web-av',
          qualityPreset: 'balanced',
          recordAudio: true,
          headless: true,
          outputDir: TEST_OUTPUT_DIR,
        },
      })
    );
    await client.callTool({
      name: 'run_web_actions',
      arguments: {
        sessionId: webStart.sessionId,
        actions: [
          { type: 'wait', ms: 350, label: 'initial' },
          { type: 'marker', label: 'open-modal-chime' },
          { type: 'click', selector: '#btn-open-modal', pauseAfterMs: 1000 },
          { type: 'click', selector: '#btn-close-modal', pauseAfterMs: 350 },
          { type: 'marker', label: 'tab-jank-buzz' },
          { type: 'click', selector: '#btn-tab-jank', pauseAfterMs: 850 },
        ],
      },
    });
    const webStop = parseToolJson(
      await client.callTool({
        name: 'stop_recording',
        arguments: { sessionId: webStart.sessionId, exportAudioMp3: true, analyzeAudio: true },
      })
    );
    assert.equal(webStop.audioMuxed, true);
    assert.equal(webStop.audioAnalysis?.effectivelySilent, false);
    assert.equal(webStop.audioAnalysis?.possibleClipping, true);
    console.log('5. Web video+audio recording & clipping detection OK:', {
      durationSec: webStop.metadata.durationSec,
      maxVolumeDb: webStop.audioAnalysis.maxVolumeDb,
      activeSoundBursts: webStop.audioAnalysis.activeAudioIntervals.length,
    });

    // --- TEST B: OPT-IN MCP APP PLAYER + APP-ONLY CHUNK STREAMING + SECURITY CHECK ---
    const playerRes = await client.callTool({
      name: 'open_video_player',
      arguments: { videoPathOrSessionId: webStart.sessionId },
    });
    assert.ok(!playerRes.isError);
    assert.equal(
      playerRes.structuredContent?.autoLoad,
      false,
      'open_video_player must default autoLoad=false (opt-in gate)'
    );
    assert.equal(playerRes.structuredContent?.sessionId, webStart.sessionId);

    // Verify chunked media streaming reassembles the exact MP4 byte-for-byte
    let offset = 0;
    const chunks = [];
    while (true) {
      const chunkRes = await client.callTool({
        name: 'app_read_media_chunk',
        arguments: { filePath: webStop.videoPath, offset, chunkBytes: 120000 },
      });
      const c = chunkRes.structuredContent;
      assert.ok(c && c.mimeType === 'video/mp4');
      if (c.base64) chunks.push(Buffer.from(c.base64, 'base64'));
      if (c.eof) break;
      offset += c.bytesRead;
    }
    const streamedSize = Buffer.concat(chunks).length;
    const diskSize = fs.statSync(webStop.videoPath).size;
    assert.equal(streamedSize, diskSize, 'Chunk-streamed MP4 must match disk size exactly');

    // Verify security allowlist rejects arbitrary non-recording files!
    const deniedRes = await client.callTool({
      name: 'app_read_media_chunk',
      arguments: { filePath: path.join(PLUGIN_ROOT, 'package.json'), offset: 0 },
    });
    assert.equal(deniedRes.isError, true, 'app_read_media_chunk must reject non-media/non-recording files');
    console.log(
      `6. Opt-in MCP App player + chunk streaming (${streamedSize} bytes verified) + path security allowlist OK.`
    );

    // --- TEST C: WINDOWS PER-PID WASAPI PROCESS LOOPBACK ---
    if (process.platform === 'win32') {
      const wavPath = path.join(TEST_OUTPUT_DIR, 'wasapi-pid-smoke.wav');
      const wasapi = await startWindowsWasapiLoopback({
        outputWavPath: wavPath,
        maxDurationSec: 5,
        targetPid: process.pid,
      });
      await new Promise((r) => setTimeout(r, 650));
      const stoppedWav = await wasapi.stop();
      assert.ok(stoppedWav && fs.existsSync(stoppedWav));
      assert.equal(wasapi.actualMode, `process:${process.pid}`);
      console.log(
        `7. Windows Per-PID WASAPI Process Loopback verified (${wasapi.actualMode}, ${fs.statSync(stoppedWav).size} bytes).`
      );

      // --- TEST D: LIVE ZERO-FOCUS BACKGROUND WINDOW CAPTURE (window_background + cropRect + process audio!) ---
      const testWin = await spawnTestWinFormsWindow();
      try {
        const bgStart = parseToolJson(
          await client.callTool({
            name: 'start_desktop_recording',
            arguments: {
              label: 'win-bg-zero-focus',
              captureMode: 'window_background',
              hwnd: testWin.hwnd,
              cropRect: { x: 10, y: 30, width: 440, height: 240 },
              fps: 20,
              audioMode: 'process',
              audioPid: testWin.pid,
              maxDurationSec: 10,
              outputDir: TEST_OUTPUT_DIR,
            },
          })
        );
        assert.equal(bgStart.captureInfo.captureMode, 'window_background');
        assert.equal(bgStart.captureInfo.zeroFocusOcclusionProof, true);

        await new Promise((r) => setTimeout(r, 1100));
        const bgStop = parseToolJson(
          await client.callTool({
            name: 'stop_recording',
            arguments: {
              sessionId: bgStart.sessionId,
              burnTimestamp: true,
            },
          })
        );
        assert.ok(fs.existsSync(bgStop.videoPath));
        assert.equal(bgStop.metadata.width, 440, 'cropRect width should be 440px');
        assert.equal(bgStop.metadata.height, 240, 'cropRect height should be 240px');
        assert.equal(bgStop.audioMuxed, true, 'Per-PID process audio should be muxed cleanly');
        console.log('8. LIVE Zero-Focus Background HWND Capture + cropRect + Per-PID Audio verified:', {
          videoPath: bgStop.videoPath,
          resolution: `${bgStop.metadata.width}x${bgStop.metadata.height}`,
          durationSec: bgStop.metadata.durationSec,
          audioSource: bgStop.captureInfo.audioSource,
        });
      } finally {
        await testWin.close();
      }
    }

    console.log(`\nALL v${PKG.version} SMOKE TESTS PASSED!`);
  } finally {
    await client.close();
  }
}

run().catch((err) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
