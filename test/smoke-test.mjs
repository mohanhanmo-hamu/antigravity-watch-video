import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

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
    { name: 'watch-video-smoke-test', version: '0.1.0' },
    { capabilities: {} }
  );

  await client.connect(transport);
  console.log('1. Connected to watch-video MCP server over stdio.');

  try {
    const toolsList = await client.listTools();
    const toolNames = toolsList.tools.map((t) => t.name);
    console.log(`2. Discovered ${toolNames.length} MCP tools:`, toolNames.join(', '));
    assert.ok(toolNames.includes('start_web_recording'));
    assert.ok(toolNames.includes('start_desktop_recording'));
    assert.ok(toolNames.includes('inspect_clip'));

    // Check environment
    const envRes = parseToolJson(await client.callTool({ name: 'check_environment', arguments: {} }));
    console.log('3. Environment check:', {
      webReady: envRes.webEngine.ready,
      browserSource: envRes.webEngine.browserSource,
      desktopReady: envRes.desktopEngine.ready,
      ffmpegSource: envRes.desktopEngine.ffmpegSource,
      hasDrawtext: envRes.desktopEngine.hasDrawtext,
    });
    assert.equal(envRes.webEngine.ready, true, 'Web engine must be ready');
    assert.equal(envRes.desktopEngine.ready, true, 'Desktop engine must be ready');

    // List windows (note: inside a UI-isolated terminal sandbox, Windows hides sibling HWNDs -> count may be 0)
    const winRes = parseToolJson(await client.callTool({ name: 'list_windows', arguments: {} }));
    console.log(
      `4. Desktop windows enumerated: ${winRes.count}` +
        (winRes.count === 0 ? ' (UI-isolated terminal sandbox; real MCP host sees interactive windows)' : '')
    );
    assert.ok(Array.isArray(winRes.windows), 'list_windows must return an array');

    // --- TEST A: WEB ENGINE ---
    const fixtureUrl = pathToFileURL(
      path.join(PLUGIN_ROOT, 'test', 'fixtures', 'animation-bug-lab.html')
    ).href;

    const webStart = parseToolJson(
      await client.callTool({
        name: 'start_web_recording',
        arguments: {
          url: fixtureUrl,
          label: 'bug-lab',
          width: 1280,
          height: 720,
          headless: true,
          outputDir: TEST_OUTPUT_DIR,
        },
      })
    );
    console.log('5. Started Web recording:', webStart.sessionId);

    const actionsRes = parseToolJson(
      await client.callTool({
        name: 'run_web_actions',
        arguments: {
          sessionId: webStart.sessionId,
          actions: [
            { type: 'wait', ms: 500, label: 'observe-smooth-orb' },
            { type: 'marker', label: 'open-modal-bug' },
            { type: 'click', selector: '#btn-open-modal', pauseAfterMs: 1100, label: 'click-open-modal' },
            { type: 'click', selector: '#btn-close-modal', pauseAfterMs: 500, label: 'click-close-modal' },
            { type: 'marker', label: 'tab-jank-bug' },
            { type: 'click', selector: '#btn-tab-jank', pauseAfterMs: 1000, label: 'click-tab-jank' },
            { type: 'marker', label: 'layout-shift-bug' },
            { type: 'click', selector: '#btn-trigger-shift', pauseAfterMs: 700, label: 'click-layout-shift' },
          ],
        },
      })
    );
    console.log(`6. Ran ${actionsRes.executed.length} web actions.`);
    assert.ok(actionsRes.executed.every((e) => e.ok), 'All web actions should succeed');

    const webStop = parseToolJson(
      await client.callTool({
        name: 'stop_recording',
        arguments: {
          sessionId: webStart.sessionId,
          maxWidth: 1280,
          burnTimestamp: false,
        },
      })
    );
    console.log('7. Exported Web MP4:', webStop.videoPath, `(${webStop.metadata.durationSec}s, ${webStop.metadata.fileSizeMB}MB)`);
    assert.ok(fs.existsSync(webStop.videoPath), 'Exported Web MP4 must exist');
    assert.ok(webStop.metadata.durationSec > 2, 'Web video duration should exceed 2s');

    // Extract slow-motion clip + 4x4 contact sheet around the modal-open bug!
    const modalMarker = webStop.markers.find((m) => m.label === 'open-modal-bug');
    assert.ok(modalMarker, 'Expected open-modal-bug marker');
    const clipStart = Math.max(0, Number((modalMarker.tSec).toFixed(2)));
    const clipEnd = Number((modalMarker.tSec + 1.35).toFixed(2));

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
          gridCols: 4,
          gridRows: 4,
          label: 'modal-bug',
        },
      })
    );
    console.log('8. Generated slow-mo clip & contact sheet:', {
      slowmoVideoPath: clipRes.slowmoVideoPath,
      slowmoDurationSec: clipRes.slowmoMetadata.durationSec,
      contactSheetPath: clipRes.contactSheetPath,
      burnTimestampApplied: clipRes.burnTimestampApplied,
    });
    assert.ok(fs.existsSync(clipRes.slowmoVideoPath), 'Slow-mo MP4 must exist');
    assert.ok(fs.existsSync(clipRes.contactSheetPath), 'Contact sheet PNG must exist');
    assert.ok(clipRes.slowmoMetadata.durationSec > 5, '6x slow-mo of ~1.35s should exceed 5s');

    // --- TEST B: DESKTOP ENGINE ---
    const deskStartRaw = await client.callTool({
      name: 'start_desktop_recording',
      arguments: {
        label: 'desktop-region',
        captureMode: 'region',
        region: { x: 0, y: 0, width: 640, height: 360 },
        fps: 20,
        maxDurationSec: 15,
        outputDir: TEST_OUTPUT_DIR,
      },
    });

    let deskVideoPath = null;
    if (deskStartRaw.isError && /ERROR_ACCESS_DENIED|error 5/i.test(deskStartRaw.content?.[0]?.text || '')) {
      console.log(
        '9. Desktop live gdigrab skipped in UI-isolated terminal sandbox (Windows error 5 / ERROR_ACCESS_DENIED).'
      );
      console.log(
        '   Note: Desktop capture runs normally when launched via Antigravity plugin mcp_config.json on an unlocked desktop.'
      );
    } else {
      const deskStart = parseToolJson(deskStartRaw);
      console.log('9. Started Desktop region recording:', deskStart.sessionId);

      await new Promise((r) => setTimeout(r, 900));
      await client.callTool({
        name: 'add_marker',
        arguments: { sessionId: deskStart.sessionId, label: 'midpoint-check' },
      });
      await new Promise((r) => setTimeout(r, 900));

      const deskStop = parseToolJson(
        await client.callTool({
          name: 'stop_recording',
          arguments: {
            sessionId: deskStart.sessionId,
            burnTimestamp: true,
          },
        })
      );
      deskVideoPath = deskStop.videoPath;
      console.log(
        '10. Exported Desktop MP4:',
        deskStop.videoPath,
        `(${deskStop.metadata.durationSec}s, ${deskStop.metadata.fileSizeMB}MB)`
      );
      assert.ok(fs.existsSync(deskStop.videoPath), 'Exported Desktop MP4 must exist');
      assert.ok(deskStop.metadata.durationSec >= 1.0, 'Desktop video duration should be >= 1s');
      assert.equal(deskStop.burnTimestampApplied, true, 'Timestamp burn should succeed on Windows');
    }

    // Probe video & list_sessions tests
    const probeRes = parseToolJson(
      await client.callTool({
        name: 'probe_video',
        arguments: { videoPathOrSessionId: webStart.sessionId },
      })
    );
    assert.equal(probeRes.codec, 'h264');
    console.log('11. probe_video verified H.264 stream:', {
      durationSec: probeRes.durationSec,
      resolution: `${probeRes.width}x${probeRes.height}`,
      fps: probeRes.fps,
    });

    const listRes = parseToolJson(await client.callTool({ name: 'list_sessions', arguments: {} }));
    assert.equal(listRes.active.length, 0);
    assert.ok(listRes.recentCompleted.length >= 1);
    console.log('12. list_sessions verified clean session teardown.');

    console.log('\n=== SUMMARY ARTIFACTS ===');
    console.log(
      JSON.stringify(
        {
          webOverviewVideo: webStop.videoPath,
          webSlowmoClip: clipRes.slowmoVideoPath,
          webContactSheet: clipRes.contactSheetPath,
          desktopVideo: deskVideoPath,
          webCapturedFrames: webStop.capturedFrameCount,
          webMarkers: webStop.markers,
        },
        null,
        2
      )
    );
    console.log('\nALL SMOKE TESTS PASSED!');
  } finally {
    await client.close();
  }
}

run().catch((err) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
