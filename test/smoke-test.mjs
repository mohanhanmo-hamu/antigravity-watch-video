import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startWindowsWasapiLoopback } from '../src/engines/wasapi-loopback.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const TEST_OUTPUT_DIR = path.join(PLUGIN_ROOT, 'test', 'output');

function parseToolJson(result) {
  assert.ok(!result.isError, `Tool returned error: ${JSON.stringify(result)}`);
  const text = result.content?.[0]?.text;
  assert.ok(text, 'Expected JSON text content from MCP tool');
  return JSON.parse(text);
}

async function run() {
  fs.rmSync(TEST_OUTPUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(TEST_OUTPUT_DIR, { recursive: true });

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(PLUGIN_ROOT, 'src', 'mcp-server.mjs')],
    cwd: PLUGIN_ROOT,
  });

  const client = new Client(
    { name: 'watch-video-smoke-test', version: '0.2.0' },
    { capabilities: {} }
  );

  await client.connect(transport);
  console.log('1. Connected to watch-video v0.2.0 MCP server over stdio.');

  try {
    const toolsList = await client.listTools();
    const toolNames = toolsList.tools.map((t) => t.name);
    console.log(`2. Discovered ${toolNames.length} MCP tools:`, toolNames.join(', '));
    assert.equal(toolNames.length, 14, 'Expected 14 MCP tools in v0.2.0');
    assert.ok(toolNames.includes('list_audio_devices'));
    assert.ok(toolNames.includes('record_timed'));
    assert.ok(toolNames.includes('analyze_audio'));

    // Check environment & audio devices
    const envRes = parseToolJson(await client.callTool({ name: 'check_environment', arguments: {} }));
    console.log('3. Environment check:', {
      version: envRes.version,
      webReady: envRes.webEngine.ready,
      desktopReady: envRes.desktopEngine.ready,
      presets: Object.keys(envRes.qualityPresets),
      systemAudioLoopback: envRes.audioCapabilities.systemLoopbackSupported,
    });
    assert.equal(envRes.webEngine.ready, true);
    assert.equal(envRes.desktopEngine.ready, true);

    const audioDevRes = parseToolJson(
      await client.callTool({ name: 'list_audio_devices', arguments: {} })
    );
    console.log(
      `4. Audio devices enumerated: ${audioDevRes.devices.length}`,
      audioDevRes.devices.map((d) => d.id)
    );
    assert.ok(audioDevRes.devices.length >= 1, 'Expected at least 1 audio device');

    // List windows
    const winRes = parseToolJson(await client.callTool({ name: 'list_windows', arguments: {} }));
    console.log(
      `5. Desktop windows enumerated: ${winRes.count}` +
        (winRes.count === 0 ? ' (UI-isolated terminal sandbox; real MCP host sees interactive windows)' : '')
    );
    assert.ok(Array.isArray(winRes.windows));

    // --- TEST A: WEB ENGINE WITH AUDIO + HIGH QUALITY PRESET ---
    const fixtureUrl = pathToFileURL(
      path.join(PLUGIN_ROOT, 'test', 'fixtures', 'animation-bug-lab.html')
    ).href;

    const webStart = parseToolJson(
      await client.callTool({
        name: 'start_web_recording',
        arguments: {
          url: fixtureUrl,
          label: 'av-bug-lab',
          qualityPreset: 'balanced',
          recordAudio: true,
          headless: true,
          outputDir: TEST_OUTPUT_DIR,
        },
      })
    );
    console.log('6. Started Web video+audio recording:', webStart.sessionId);
    assert.equal(webStart.recordAudio, true);

    const actionsRes = parseToolJson(
      await client.callTool({
        name: 'run_web_actions',
        arguments: {
          sessionId: webStart.sessionId,
          actions: [
            { type: 'wait', ms: 400, label: 'initial-calm' },
            { type: 'marker', label: 'open-modal-chime' },
            { type: 'click', selector: '#btn-open-modal', pauseAfterMs: 1100, label: 'click-open-modal' },
            { type: 'click', selector: '#btn-close-modal', pauseAfterMs: 450, label: 'click-close-modal' },
            { type: 'marker', label: 'tab-jank-clipping-buzz' },
            { type: 'click', selector: '#btn-tab-jank', pauseAfterMs: 1000, label: 'click-tab-jank' },
            { type: 'marker', label: 'layout-shift-arpeggio' },
            { type: 'click', selector: '#btn-trigger-shift', pauseAfterMs: 800, label: 'click-layout-shift' },
          ],
        },
      })
    );
    console.log(`7. Ran ${actionsRes.executed.length} web actions.`);
    assert.ok(actionsRes.executed.every((e) => e.ok));

    const webStop = parseToolJson(
      await client.callTool({
        name: 'stop_recording',
        arguments: {
          sessionId: webStart.sessionId,
          exportAudioMp3: true,
          analyzeAudio: true,
        },
      })
    );
    console.log('8. Exported Web video+audio MP4:', {
      videoPath: webStop.videoPath,
      durationSec: webStop.metadata.durationSec,
      hasAudio: webStop.metadata.hasAudio,
      audioMuxed: webStop.audioMuxed,
      meanVolumeDb: webStop.audioAnalysis?.meanVolumeDb,
      maxVolumeDb: webStop.audioAnalysis?.maxVolumeDb,
      possibleClipping: webStop.audioAnalysis?.possibleClipping,
      effectivelySilent: webStop.audioAnalysis?.effectivelySilent,
      activeSoundBursts: webStop.audioAnalysis?.activeAudioIntervals?.length,
      waveformPath: webStop.waveformPath,
      audioMp3Path: webStop.audioMp3Path,
    });
    assert.ok(fs.existsSync(webStop.videoPath));
    assert.equal(webStop.audioMuxed, true, 'Web MP4 must have muxed audio');
    assert.equal(webStop.metadata.hasAudio, true, 'ffprobe must report audio stream');
    assert.equal(webStop.audioAnalysis?.effectivelySilent, false, 'Captured Web Audio must NOT be silent!');
    assert.ok(fs.existsSync(webStop.waveformPath), 'Waveform PNG must exist');
    assert.ok(fs.existsSync(webStop.audioMp3Path), 'Exported MP3 must exist');

    // Extract slow-motion clip + 4x4 contact sheet + half-speed pitch-preserved audio clip + clip waveform!
    const modalMarker = webStop.markers.find((m) => m.label === 'open-modal-chime');
    assert.ok(modalMarker);
    const clipStart = Math.max(0, Number(modalMarker.tSec.toFixed(2)));
    const clipEnd = Number((modalMarker.tSec + 1.4).toFixed(2));

    const clipRes = parseToolJson(
      await client.callTool({
        name: 'inspect_clip',
        arguments: {
          videoPathOrSessionId: webStart.sessionId,
          startSec: clipStart,
          endSec: clipEnd,
          slowFactor: 6,
          burnTimestamp: true,
          includeContactSheet: true,
          extractAudio: true,
          audioTempo: 0.5,
          label: 'modal-chime',
        },
      })
    );
    console.log('9. inspect_clip generated slow-mo + contact sheet + 0.5x audio clip + waveform:', {
      slowmoVideoPath: clipRes.slowmoVideoPath,
      slowmoDurationSec: clipRes.slowmoMetadata.durationSec,
      contactSheetPath: clipRes.contactSheetPath,
      clipAudioPath: clipRes.clipAudioPath,
      clipWaveformPath: clipRes.clipWaveformPath,
    });
    assert.ok(fs.existsSync(clipRes.slowmoVideoPath));
    assert.ok(clipRes.slowmoMetadata.durationSec > 5);
    assert.ok(fs.existsSync(clipRes.contactSheetPath));
    assert.ok(fs.existsSync(clipRes.clipAudioPath));
    assert.ok(fs.existsSync(clipRes.clipWaveformPath));

    // --- TEST B: ONE-SHOT record_timed WITH DRAFT PRESET ---
    const timedRes = parseToolJson(
      await client.callTool({
        name: 'record_timed',
        arguments: {
          engine: 'web',
          url: fixtureUrl,
          durationSec: 1.2,
          qualityPreset: 'draft',
          label: 'draft-timed',
          recordAudio: false,
          outputDir: TEST_OUTPUT_DIR,
        },
      })
    );
    console.log('10. record_timed (draft preset) succeeded:', {
      videoPath: timedRes.videoPath,
      resolution: `${timedRes.metadata.width}x${timedRes.metadata.height}`,
      fps: timedRes.metadata.fps,
      durationSec: timedRes.metadata.durationSec,
      fileSizeMB: timedRes.metadata.fileSizeMB,
    });
    assert.equal(timedRes.metadata.width, 854, 'Draft preset should export 854px width');
    assert.equal(timedRes.metadata.fps, 15, 'Draft preset should export 15fps');

    // --- TEST C: STANDALONE analyze_audio ---
    const audioOnlyRes = parseToolJson(
      await client.callTool({
        name: 'analyze_audio',
        arguments: {
          mediaPathOrSessionId: webStart.sessionId,
          renderWaveform: true,
          extractMp3: false,
          label: 'standalone-check',
        },
      })
    );
    assert.equal(audioOnlyRes.hasAudio, true);
    assert.equal(audioOnlyRes.possibleClipping, true, 'Planted sawtooth clipping buzz should trigger possibleClipping=true');
    console.log('11. analyze_audio caught planted clipping defect:', {
      maxVolumeDb: audioOnlyRes.maxVolumeDb,
      possibleClipping: audioOnlyRes.possibleClipping,
      activeAudioIntervals: audioOnlyRes.activeAudioIntervals,
    });

    // --- TEST D: DESKTOP ENGINE + WINDOWS WASAPI LOOPBACK ---
    if (process.platform === 'win32') {
      const wavPath = path.join(TEST_OUTPUT_DIR, 'wasapi-smoke.wav');
      const wasapi = await startWindowsWasapiLoopback({ outputWavPath: wavPath, maxDurationSec: 5 });
      await new Promise((r) => setTimeout(r, 700));
      const stoppedWav = await wasapi.stop();
      assert.ok(stoppedWav && fs.existsSync(stoppedWav), 'Windows WASAPI Loopback WAV must be created');
      console.log(
        `12. Windows WASAPI Loopback verified directly (${wasapi.sampleRate}Hz ${wasapi.channels}ch, ${fs.statSync(stoppedWav).size} bytes).`
      );
    }

    const deskStartRaw = await client.callTool({
      name: 'start_desktop_recording',
      arguments: {
        label: 'desktop-av',
        captureMode: 'region',
        region: { x: 0, y: 0, width: 640, height: 360 },
        qualityPreset: 'draft',
        audioMode: process.platform === 'win32' ? 'system' : 'none',
        maxDurationSec: 10,
        outputDir: TEST_OUTPUT_DIR,
      },
    });
    if (deskStartRaw.isError && /ERROR_ACCESS_DENIED|error 5/i.test(deskStartRaw.content?.[0]?.text || '')) {
      console.log(
        '13. Desktop live gdigrab skipped in UI-isolated terminal sandbox (Windows error 5 / ERROR_ACCESS_DENIED).'
      );
    } else {
      const deskStart = parseToolJson(deskStartRaw);
      await new Promise((r) => setTimeout(r, 1200));
      const deskStop = parseToolJson(
        await client.callTool({
          name: 'stop_recording',
          arguments: { sessionId: deskStart.sessionId, burnTimestamp: true },
        })
      );
      assert.ok(fs.existsSync(deskStop.videoPath));
      console.log('13. Desktop video+audio recording exported:', deskStop.videoPath);
    }

    console.log('\n=== v0.2.0 SUMMARY ARTIFACTS ===');
    console.log(
      JSON.stringify(
        {
          webAvVideo: webStop.videoPath,
          webAudioMp3: webStop.audioMp3Path,
          webWaveformPng: webStop.waveformPath,
          slowmoVideo: clipRes.slowmoVideoPath,
          contactSheetPng: clipRes.contactSheetPath,
          clipAudioMp3: clipRes.clipAudioPath,
          clipWaveformPng: clipRes.clipWaveformPath,
          audioAnalysis: {
            meanVolumeDb: webStop.audioAnalysis?.meanVolumeDb,
            maxVolumeDb: webStop.audioAnalysis?.maxVolumeDb,
            possibleClipping: webStop.audioAnalysis?.possibleClipping,
            activeAudioIntervals: webStop.audioAnalysis?.activeAudioIntervals,
          },
        },
        null,
        2
      )
    );
    console.log('\nALL v0.2.0 SMOKE TESTS PASSED!');
  } finally {
    await client.close();
  }
}

run().catch((err) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
