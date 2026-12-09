import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { buildTelemetryInitScript } from '../overlay/telemetry-script.mjs';
import { buildAudioCaptureInitScript } from '../overlay/audio-capture-script.mjs';
import { ensureDir } from '../utils/paths.mjs';
import { resolveQualityPreset } from '../utils/presets.mjs';
import { runFfmpeg } from '../media/video-processor.mjs';
import { requireFfmpeg } from '../media/ffmpeg-resolver.mjs';

export function resolveBrowserExecutable(explicitPath = null) {
  const candidates = [];

  if (explicitPath) {
    candidates.push({ path: explicitPath, source: 'explicit' });
  }
  if (process.env.WATCH_VIDEO_BROWSER_PATH) {
    candidates.push({ path: process.env.WATCH_VIDEO_BROWSER_PATH, source: 'env' });
  }

  try {
    const pwPath = chromium.executablePath();
    if (pwPath) {
      candidates.push({ path: pwPath, source: 'playwright-chromium' });
    }
  } catch {
    // ignore if playwright browser not downloaded
  }

  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || '';
    candidates.push(
      { path: path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), source: 'system-chrome' },
      { path: path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), source: 'system-chrome' },
      { path: path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'), source: 'user-chrome' },
      { path: path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), source: 'system-edge' },
      { path: path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), source: 'system-edge' },
      { path: path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), source: 'system-brave' },
      { path: path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), source: 'user-brave' }
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      { path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', source: 'system-chrome' },
      { path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', source: 'system-edge' },
      { path: '/Applications/Chromium.app/Contents/MacOS/Chromium', source: 'system-chromium' },
      { path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', source: 'system-brave' }
    );
  } else {
    candidates.push(
      { path: '/usr/bin/google-chrome', source: 'system-chrome' },
      { path: '/usr/bin/google-chrome-stable', source: 'system-chrome' },
      { path: '/usr/bin/chromium', source: 'system-chromium' },
      { path: '/usr/bin/chromium-browser', source: 'system-chromium' },
      { path: '/usr/bin/microsoft-edge', source: 'system-edge' }
    );
  }

  for (const c of candidates) {
    if (c.path && fs.existsSync(c.path)) {
      return c;
    }
  }
  return { path: null, source: 'missing' };
}

function relSec(startMs) {
  return Number((Math.max(0, Date.now() - startMs) / 1000).toFixed(3));
}

async function safeSetBanner(page, text) {
  try {
    await page.evaluate((msg) => {
      window.__watchVideoTelemetry?.setBanner?.(msg);
    }, text);
  } catch {
    // Page might be mid-navigation or blank
  }
}

async function flushCurrentAudioSegment(session) {
  if (!session.recordAudio) return;
  try {
    const res = await session.page.evaluate(async () => {
      if (!window.__watchVideoAudio?.flushAndExport) return null;
      return await window.__watchVideoAudio.flushAndExport();
    });
    if (res?.warnings?.length) {
      session.audioWarnings.push(...res.warnings);
    }
    if (res?.base64) {
      const idx = session.audioSegments.length + 1;
      const ext = String(res.mimeType || '').includes('ogg') ? 'ogg' : 'webm';
      const segPath = path.join(session.rawDir, `web-audio-seg-${idx}.${ext}`);
      fs.writeFileSync(segPath, Buffer.from(res.base64, 'base64'));
      session.audioSegments.push({
        filePath: segPath,
        mimeType: res.mimeType,
        startedEpochMs: res.startedEpochMs || session.recordingStartMs,
        stoppedEpochMs: res.stoppedEpochMs || Date.now(),
        tapCount: res.tapCount || 0,
      });
    }
  } catch (err) {
    session.audioWarnings.push(`Audio flush skipped: ${String(err?.message || err)}`);
  }
}

async function resolvePoint(page, action) {
  if (typeof action.x === 'number' && typeof action.y === 'number') {
    return { x: action.x, y: action.y };
  }
  if (!action.selector) {
    throw new Error(`Action "${action.type}" requires either "selector" or numeric "x" and "y".`);
  }
  const loc = page.locator(action.selector).first();
  await loc.waitFor({ state: 'visible', timeout: action.timeoutMs || 10000 });
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  if (!box) {
    throw new Error(`Could not compute bounding box for selector: ${action.selector}`);
  }
  return {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  };
}

async function glidePointer(session, toX, toY, steps = 10) {
  const { page } = session;
  await page.mouse.move(toX, toY, { steps: Math.max(1, steps) });
  session.lastPointer = { x: toX, y: toY };
}

export async function startWebSession({
  sessionId,
  sessionDir,
  url = null,
  waitUntil = 'load',
  qualityPreset = 'balanced',
  width = null,
  height = null,
  targetFps = null,
  jpegQuality = null,
  crf = null,
  headless = true,
  deviceScaleFactor = 1,
  executablePath = null,
  showCursor = true,
  showClicks = true,
  showHud = true,
  hudPosition = 'top-right',
  recordAudio = false,
  maxDurationSec = 180,
  maxFrames = 6000,
  extraArgs = [],
}) {
  const resolved = resolveBrowserExecutable(executablePath);
  if (!resolved.path) {
    throw new Error(
      'No Chromium-based browser found. Install Google Chrome/Edge, set WATCH_VIDEO_BROWSER_PATH, or run `npx playwright install chromium`.'
    );
  }
  requireFfmpeg();

  const quality = resolveQualityPreset(qualityPreset, {
    width: width ?? undefined,
    height: height ?? undefined,
    maxWidth: width ?? undefined,
    fps: targetFps ?? undefined,
    jpegQuality: jpegQuality ?? undefined,
    crf: crf ?? undefined,
  });

  const rawDir = ensureDir(path.join(sessionDir, 'raw'));
  const framesDir = ensureDir(path.join(rawDir, 'frames'));

  const launchArgs = [
    '--disable-blink-features=AutomationControlled',
    '--no-first-run',
    '--no-default-browser-check',
    ...(recordAudio ? ['--autoplay-policy=no-user-gesture-required'] : []),
    ...extraArgs,
  ];

  const browser = await chromium.launch({
    executablePath: resolved.path,
    headless,
    args: launchArgs,
  });

  const sessionStartEpochMs = Date.now();
  const context = await browser.newContext({
    viewport: { width: quality.width, height: quality.height },
    deviceScaleFactor,
  });

  if (showCursor || showClicks || showHud) {
    const script = buildTelemetryInitScript({
      showCursor,
      showClicks,
      showHud,
      hudPosition,
      sessionStartEpochMs,
    });
    await context.addInitScript(script);
  }

  if (recordAudio) {
    await context.addInitScript(buildAudioCaptureInitScript());
  }

  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);

  const recordingStartMs = Date.now();
  const frames = [];
  let frameSeq = 0;
  let screencastActive = true;
  let firstFrameEpochMs = null;

  cdp.on('Page.screencastFrame', (event) => {
    cdp
      .send('Page.screencastFrameAck', { sessionId: event.sessionId })
      .catch(() => {});

    if (!screencastActive || frameSeq >= maxFrames) return;

    const nowMs = Date.now();
    const frameEpochMs =
      typeof event.metadata?.timestamp === 'number' && event.metadata.timestamp > 1_000_000_000
        ? Math.round(event.metadata.timestamp * 1000)
        : nowMs;

    if (firstFrameEpochMs === null) {
      firstFrameEpochMs = frameEpochMs;
    }

    frameSeq += 1;
    const filename = `f_${String(frameSeq).padStart(6, '0')}.jpg`;
    const filePath = path.join(framesDir, filename);

    try {
      fs.writeFileSync(filePath, Buffer.from(event.data, 'base64'));
      frames.push({
        index: frameSeq,
        filename,
        filePath,
        epochMs: frameEpochMs,
      });
    } catch {
      // Ignore write error if stopping
    }
  });

  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: Math.max(50, Math.min(100, Number(quality.jpegQuality || 90))),
    maxWidth: quality.width,
    maxHeight: quality.height,
    everyNthFrame: 1,
  });

  const consoleLogs = [];
  const pageErrors = [];
  const networkErrors = [];
  const timeline = [];
  const markers = [];

  page.on('console', (msg) => {
    const type = msg.type();
    if (consoleLogs.length < 300) {
      consoleLogs.push({
        tSec: relSec(recordingStartMs),
        epochMs: Date.now(),
        type,
        text: msg.text().slice(0, 500),
      });
    }
  });

  page.on('pageerror', (err) => {
    if (pageErrors.length < 100) {
      pageErrors.push({
        tSec: relSec(recordingStartMs),
        epochMs: Date.now(),
        message: String(err?.message || err).slice(0, 500),
      });
    }
  });

  page.on('requestfailed', (req) => {
    if (networkErrors.length < 100) {
      networkErrors.push({
        tSec: relSec(recordingStartMs),
        epochMs: Date.now(),
        url: req.url().slice(0, 300),
        method: req.method(),
        reason: req.failure()?.errorText || 'requestfailed',
      });
    }
  });

  page.on('response', (res) => {
    if (res.status() >= 400 && networkErrors.length < 100) {
      networkErrors.push({
        tSec: relSec(recordingStartMs),
        epochMs: Date.now(),
        url: res.url().slice(0, 300),
        status: res.status(),
        reason: `HTTP ${res.status()}`,
      });
    }
  });

  // Safety guard timer to prevent forgotten browsers from accumulating frames forever
  const safeMaxMs = Math.max(5000, Math.min(600000, Number(maxDurationSec || 180) * 1000));
  const maxTimer = setTimeout(() => {
    screencastActive = false;
  }, safeMaxMs);
  maxTimer.unref?.();

  const session = {
    id: sessionId,
    engine: 'web',
    status: 'recording',
    sessionDir,
    rawDir,
    framesDir,
    browser,
    context,
    page,
    cdp,
    frames,
    quality,
    recordAudio: Boolean(recordAudio),
    audioSegments: [],
    audioWarnings: [],
    stopScreencastFlag: () => {
      clearTimeout(maxTimer);
      screencastActive = false;
    },
    getFirstFrameEpochMs: () => firstFrameEpochMs,
    browserInfo: resolved,
    viewport: {
      width: quality.width,
      height: quality.height,
      deviceScaleFactor,
      headless,
    },
    telemetry: { showCursor, showClicks, showHud, hudPosition },
    recordingStartMs,
    lastPointer: { x: Math.round(quality.width / 2), y: Math.round(quality.height / 2) },
    timeline,
    markers,
    consoleLogs,
    pageErrors,
    networkErrors,
  };

  if (url) {
    const startEpochMs = Date.now();
    const tStartSec = relSec(recordingStartMs);
    await page.goto(url, { waitUntil, timeout: 30000 });
    await safeSetBanner(page, `GOTO ${url}`);
    await page.waitForTimeout(300);
    const endEpochMs = Date.now();
    timeline.push({
      step: timeline.length + 1,
      type: 'goto',
      detail: url,
      tStartSec,
      tEndSec: relSec(recordingStartMs),
      startEpochMs,
      endEpochMs,
      ok: true,
    });
  }

  return session;
}

export async function runWebActions(session, actions = []) {
  const { page, recordingStartMs, timeline, markers } = session;
  const results = [];

  for (const action of actions) {
    const stepNo = timeline.length + 1;
    const startEpochMs = Date.now();
    const tStartSec = relSec(recordingStartMs);
    const summaryLabel =
      action.label ||
      `${action.type}${action.selector ? ` ${action.selector}` : action.url ? ` ${action.url}` : ''}`;

    await safeSetBanner(page, `#${stepNo} ${summaryLabel}`);

    try {
      switch (action.type) {
        case 'goto': {
          // Preserve any recorded audio from the previous page before navigating away
          if (session.recordAudio && page.url() && page.url() !== 'about:blank') {
            await flushCurrentAudioSegment(session);
          }
          await page.goto(action.url, {
            waitUntil: action.waitUntil || 'load',
            timeout: action.timeoutMs || 30000,
          });
          await safeSetBanner(page, `#${stepNo} ${summaryLabel}`);
          break;
        }

        case 'click': {
          const pt = await resolvePoint(page, action);
          await glidePointer(session, pt.x, pt.y, action.glideSteps || 10);
          await page.mouse.click(pt.x, pt.y, {
            button: action.button || 'left',
            clickCount: action.clickCount || 1,
            delay: action.holdMs || 40,
          });
          if (action.pauseAfterMs) {
            await page.waitForTimeout(action.pauseAfterMs);
          }
          break;
        }

        case 'hover': {
          const pt = await resolvePoint(page, action);
          await glidePointer(session, pt.x, pt.y, action.glideSteps || 12);
          if (action.pauseAfterMs) {
            await page.waitForTimeout(action.pauseAfterMs);
          }
          break;
        }

        case 'type': {
          if (action.selector) {
            const pt = await resolvePoint(page, action);
            await glidePointer(session, pt.x, pt.y, 8);
            await page.mouse.click(pt.x, pt.y);
            if (action.clear) {
              await page.locator(action.selector).first().fill('');
            }
          }
          await page.keyboard.type(String(action.text ?? ''), {
            delay: action.delayMs ?? 35,
          });
          break;
        }

        case 'press': {
          if (action.selector) {
            await page.locator(action.selector).first().focus();
          }
          await page.keyboard.press(action.key);
          break;
        }

        case 'scroll': {
          const dx = Number(action.deltaX || 0);
          const dy = Number(action.deltaY || 0);
          const steps = Math.max(1, Number(action.steps || 10));
          const stepDelay = Number(action.stepDelayMs ?? 30);
          for (let i = 0; i < steps; i++) {
            await page.mouse.wheel(dx / steps, dy / steps);
            if (stepDelay > 0) await page.waitForTimeout(stepDelay);
          }
          break;
        }

        case 'drag': {
          const from = await resolvePoint(page, {
            type: 'drag',
            selector: action.fromSelector,
            x: action.fromX,
            y: action.fromY,
          });
          const to = await resolvePoint(page, {
            type: 'drag',
            selector: action.toSelector,
            x: action.toX,
            y: action.toY,
          });
          await glidePointer(session, from.x, from.y, 8);
          await page.mouse.down();
          await glidePointer(session, to.x, to.y, action.steps || 18);
          await page.mouse.up();
          break;
        }

        case 'wait': {
          await page.waitForTimeout(Math.max(0, Number(action.ms || 500)));
          break;
        }

        case 'wait_for_selector': {
          await page.locator(action.selector).first().waitFor({
            state: action.state || 'visible',
            timeout: action.timeoutMs || 10000,
          });
          break;
        }

        case 'evaluate': {
          await page.evaluate((code) => {
            const fn = new Function(code);
            return fn();
          }, action.script);
          break;
        }

        case 'marker': {
          const label = String(action.label || `marker-${markers.length + 1}`);
          await safeSetBanner(page, `★ MARKER: ${label}`);
          markers.push({ label, tSec: tStartSec, epochMs: startEpochMs });
          if (action.holdMs) {
            await page.waitForTimeout(action.holdMs);
          }
          break;
        }

        case 'set_viewport': {
          await page.setViewportSize({
            width: Number(action.width),
            height: Number(action.height),
          });
          break;
        }

        default:
          throw new Error(`Unsupported web action type: ${action.type}`);
      }

      const endEpochMs = Date.now();
      const entry = {
        step: stepNo,
        type: action.type,
        detail: summaryLabel,
        tStartSec,
        tEndSec: relSec(recordingStartMs),
        startEpochMs,
        endEpochMs,
        ok: true,
      };
      timeline.push(entry);
      results.push(entry);
    } catch (err) {
      const endEpochMs = Date.now();
      const entry = {
        step: stepNo,
        type: action.type,
        detail: summaryLabel,
        tStartSec,
        tEndSec: relSec(recordingStartMs),
        startEpochMs,
        endEpochMs,
        ok: false,
        error: String(err?.message || err),
      };
      timeline.push(entry);
      results.push(entry);
      if (action.stopOnError !== false) {
        break;
      }
    }
  }

  return {
    executed: results,
    currentUrl: page.url(),
    pageTitle: await page.title().catch(() => ''),
    recentErrors: {
      pageErrors: session.pageErrors.slice(-10),
      consoleErrors: session.consoleLogs.filter((c) => c.type === 'error').slice(-10),
      networkErrors: session.networkErrors.slice(-10),
    },
  };
}

function normalizeEpochTimeline(items, anchorMs) {
  return items.map((item) => {
    const out = { ...item };
    if (typeof item.startEpochMs === 'number') {
      out.tStartSec = Number((Math.max(0, item.startEpochMs - anchorMs) / 1000).toFixed(3));
      delete out.startEpochMs;
    }
    if (typeof item.endEpochMs === 'number') {
      out.tEndSec = Number((Math.max(0, item.endEpochMs - anchorMs) / 1000).toFixed(3));
      delete out.endEpochMs;
    }
    if (typeof item.epochMs === 'number') {
      out.tSec = Number((Math.max(0, item.epochMs - anchorMs) / 1000).toFixed(3));
      delete out.epochMs;
    }
    return out;
  });
}

async function mixAudioSegments(segments, anchorMs, outputWavPath) {
  if (!segments || segments.length === 0) return null;

  const args = ['-y', '-hide_banner'];
  const filterParts = [];
  const labels = [];

  segments.forEach((seg, idx) => {
    args.push('-i', seg.filePath);
    const offsetSec = (seg.startedEpochMs - anchorMs) / 1000;
    const chain = [];
    if (offsetSec > 0.015) {
      const delayMs = Math.round(offsetSec * 1000);
      chain.push(`adelay=${delayMs}|${delayMs}`);
    } else if (offsetSec < -0.015) {
      chain.push(`atrim=start=${Math.abs(offsetSec).toFixed(3)}`, 'asetpts=PTS-STARTPTS');
    }
    chain.push('aresample=48000', 'aformat=channel_layouts=stereo');
    const lbl = `[a${idx}]`;
    filterParts.push(`[${idx}:a]${chain.join(',')}${lbl}`);
    labels.push(lbl);
  });

  if (labels.length === 1) {
    args.push('-filter_complex', filterParts[0], '-map', labels[0]);
  } else {
    filterParts.push(`${labels.join('')}amix=inputs=${labels.length}:duration=longest:normalize=0[amixed]`);
    args.push('-filter_complex', filterParts.join(';'), '-map', '[amixed]');
  }

  args.push('-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', outputWavPath);
  await runFfmpeg(args);
  return fs.existsSync(outputWavPath) ? outputWavPath : null;
}

export async function stopWebSession(session) {
  const { page, context, browser, cdp, frames, framesDir, rawDir, recordingStartMs } = session;
  let stopEpochMs = Date.now();

  try {
    await page.waitForTimeout(220).catch(() => {});
    stopEpochMs = Date.now();
    if (session.recordAudio) {
      await flushCurrentAudioSegment(session);
    }
    session.stopScreencastFlag();
    await cdp.send('Page.stopScreencast').catch(() => {});

    if (frames.length === 0) {
      const fallbackFile = path.join(framesDir, 'f_000001.jpg');
      await page.screenshot({ path: fallbackFile, type: 'jpeg', quality: 90 }).catch(() => {});
      if (fs.existsSync(fallbackFile)) {
        frames.push({
          index: 1,
          filename: 'f_000001.jpg',
          filePath: fallbackFile,
          epochMs: recordingStartMs,
        });
      }
    }
  } finally {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  session.status = 'stopped';

  if (frames.length === 0) {
    throw new Error('Web recording captured zero frames.');
  }

  frames.sort((a, b) => a.epochMs - b.epochMs || a.index - b.index);
  const anchorMs = frames[0].epochMs;

  const lines = [];
  for (let i = 0; i < frames.length; i++) {
    const cur = frames[i];
    const nextMs =
      i + 1 < frames.length ? frames[i + 1].epochMs : Math.max(cur.epochMs + 80, stopEpochMs);
    const durSec = Math.max(0.016, Math.min(10, (nextMs - cur.epochMs) / 1000));
    lines.push(`file '${cur.filename}'`);
    lines.push(`duration ${durSec.toFixed(4)}`);
  }
  lines.push(`file '${frames[frames.length - 1].filename}'`);

  const manifestPath = path.join(framesDir, 'frames.txt');
  fs.writeFileSync(manifestPath, `${lines.join('\n')}\n`, 'utf8');

  const rawVideoPath = path.join(rawDir, 'web-raw.mkv');
  const caps = requireFfmpeg();
  const assembleFps = Math.max(10, Math.min(60, Number(session.quality?.fps || 30)));
  await runFfmpeg([
    '-y',
    '-hide_banner',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    manifestPath,
    '-vf',
    'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    '-fps_mode',
    'cfr',
    '-r',
    String(assembleFps),
    '-c:v',
    caps.hasLibx264 ? 'libx264' : 'mpeg4',
    '-preset',
    'ultrafast',
    '-crf',
    '16',
    '-pix_fmt',
    'yuv420p',
    rawVideoPath,
  ]);

  fs.rmSync(framesDir, { recursive: true, force: true });

  let rawAudioPath = null;
  if (session.recordAudio && session.audioSegments.length > 0) {
    const mixedWavPath = path.join(rawDir, 'web-audio-mixed.wav');
    try {
      rawAudioPath = await mixAudioSegments(session.audioSegments, anchorMs, mixedWavPath);
    } catch (err) {
      session.audioWarnings.push(`Audio mix failed: ${String(err?.message || err)}`);
    }
  }

  const durationApproxSec = Number((Math.max(0, stopEpochMs - anchorMs) / 1000).toFixed(3));

  return {
    rawVideoPath,
    rawAudioPath,
    audioOffsetSec: 0,
    audioCaptureSummary: session.recordAudio
      ? {
          enabled: true,
          segmentsCaptured: session.audioSegments.length,
          totalTaps: session.audioSegments.reduce((sum, s) => sum + (s.tapCount || 0), 0),
          warnings: session.audioWarnings,
        }
      : { enabled: false },
    capturedFrameCount: frames.length,
    assembleFps,
    durationApproxSec,
    timeline: normalizeEpochTimeline(session.timeline, anchorMs),
    markers: normalizeEpochTimeline(session.markers, anchorMs),
    consoleLogs: normalizeEpochTimeline(session.consoleLogs, anchorMs),
    pageErrors: normalizeEpochTimeline(session.pageErrors, anchorMs),
    networkErrors: normalizeEpochTimeline(session.networkErrors, anchorMs),
  };
}
