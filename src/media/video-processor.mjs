import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getFfmpegCapabilities, requireFfmpeg } from './ffmpeg-resolver.mjs';
import { ensureDir, escapeFfmpegFilterPath, sanitizeSlug } from '../utils/paths.mjs';

const execFileAsync = promisify(execFile);

function parseFraction(rateStr) {
  if (!rateStr || rateStr === '0/0') return null;
  const parts = String(rateStr).split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (den > 0 && Number.isFinite(num / den)) {
      return Number((num / den).toFixed(2));
    }
  }
  const val = Number(rateStr);
  return Number.isFinite(val) ? Number(val.toFixed(2)) : null;
}

export async function runFfmpeg(args, timeoutMs = 120000) {
  const { ffmpegPath } = requireFfmpeg();
  try {
    const { stdout, stderr } = await execFileAsync(ffmpegPath, args, {
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    return { stdout, stderr };
  } catch (err) {
    const stderr = String(err?.stderr || err?.message || err);
    throw new Error(`FFmpeg failed: ${stderr.slice(-1200)}`);
  }
}

export async function probeVideo(filePath) {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Video file not found: ${absPath}`);
  }
  const caps = getFfmpegCapabilities();
  const stat = fs.statSync(absPath);

  if (!caps.ffprobePath) {
    return {
      filePath: absPath,
      fileSizeBytes: stat.size,
      fileSizeMB: Number((stat.size / (1024 * 1024)).toFixed(2)),
      warning: 'ffprobe binary not found; stream metadata unavailable.',
    };
  }

  const { stdout } = await execFileAsync(
    caps.ffprobePath,
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', absPath],
    { timeout: 15000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
  );

  const parsed = JSON.parse(stdout || '{}');
  const videoStream = (parsed.streams || []).find((s) => s.codec_type === 'video');
  const audioStream = (parsed.streams || []).find((s) => s.codec_type === 'audio');
  const durationSec = Number(
    Number(parsed.format?.duration || videoStream?.duration || 0).toFixed(3)
  );
  const fps =
    parseFraction(videoStream?.avg_frame_rate) ||
    parseFraction(videoStream?.r_frame_rate) ||
    null;

  return {
    filePath: absPath,
    durationSec,
    width: videoStream?.width || null,
    height: videoStream?.height || null,
    fps,
    codec: videoStream?.codec_name || null,
    hasAudio: Boolean(audioStream),
    fileSizeBytes: stat.size,
    fileSizeMB: Number((stat.size / (1024 * 1024)).toFixed(2)),
    geminiSamplingAdvice: {
      approxFramesAt1Fps: Math.max(1, Math.round(durationSec)),
      recommendedSlowFactorForMicroAnimations: durationSec > 0 && durationSec <= 5 ? 5 : 6,
      note: 'At default ~1 FPS video sampling, sub-second glitches (<500ms) can fall between sampled frames. Use inspect_clip with slowFactor 5-8x + contact sheet for suspect windows.',
    },
  };
}

function buildDrawtextFilter(caps, { startOffsetSec = 0, label = '', fontSize = 18 } = {}) {
  if (!caps.hasDrawtext || !caps.defaultFontFile) {
    return null;
  }
  const fontEsc = escapeFfmpegFilterPath(caps.defaultFontFile);
  const cleanLabel = label
    ? String(label)
        .replace(/[:'\\[\]%;]/g, ' ')
        .trim()
        .slice(0, 32)
    : '';
  const prefix = cleanLabel ? `${cleanLabel}  ` : '';
  const offset = Number(startOffsetSec || 0).toFixed(3);
  const textExpr = `${prefix}t=%{pts\\:flt\\:${offset}}s  #%{n}`;
  return (
    `drawtext=fontfile='${fontEsc}':text='${textExpr}':` +
    `x=10:y=h-th-10:fontsize=${fontSize}:fontcolor=white:` +
    `box=1:boxcolor=black@0.68:boxborderw=5`
  );
}

export async function exportRecording({
  inputPath,
  outputPath,
  maxWidth = 1280,
  crf = 23,
  includeAudio = false,
  slowFactor = 1,
  burnTimestamp = false,
  trimStatic = false,
  targetFps = 30,
  label = '',
}) {
  const caps = requireFfmpeg();
  ensureDir(path.dirname(outputPath));

  const filters = [];

  if (trimStatic) {
    // Drops nearly identical static frames to shrink long idle pauses
    filters.push('mpdecimate=hi=768:lo=320:frac=0.33,setpts=N/FRAME_RATE/TB');
  }

  // Scale down if wider than maxWidth, always guaranteeing even dimensions for yuv420p
  const safeMaxW = Math.max(320, Math.floor(Number(maxWidth || 1280) / 2) * 2);
  filters.push(`scale='min(${safeMaxW},iw)':-2`);
  filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');

  if (burnTimestamp) {
    const dt = buildDrawtextFilter(caps, { startOffsetSec: 0, label, fontSize: 18 });
    if (dt) filters.push(dt);
  }

  const sf = Math.max(1, Number(slowFactor || 1));
  if (sf > 1) {
    filters.push(`setpts=${sf.toFixed(3)}*PTS`);
  }

  const args = ['-y', '-i', path.resolve(inputPath)];

  if (filters.length > 0) {
    args.push('-vf', filters.join(','));
  }

  args.push(
    '-r',
    String(Math.min(60, Math.max(10, Number(targetFps || 30)))),
    '-c:v',
    caps.hasLibx264 ? 'libx264' : 'mpeg4',
    '-preset',
    'fast',
    '-crf',
    String(Math.min(35, Math.max(14, Number(crf || 23)))),
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart'
  );

  if (includeAudio && sf === 1 && !trimStatic) {
    args.push('-c:a', 'aac', '-b:a', '128k');
  } else {
    args.push('-an');
  }

  args.push(path.resolve(outputPath));

  await runFfmpeg(args);
  const meta = await probeVideo(outputPath);
  return {
    outputPath: path.resolve(outputPath),
    slowFactor: sf,
    burnTimestampApplied: Boolean(burnTimestamp && caps.hasDrawtext && caps.defaultFontFile),
    trimStaticApplied: Boolean(trimStatic),
    metadata: meta,
  };
}

export async function inspectClip({
  inputPath,
  outputDir,
  startSec = 0,
  endSec = null,
  slowFactor = 5,
  maxWidth = 1280,
  crop = null,
  burnTimestamp = true,
  includeContactSheet = true,
  gridCols = 4,
  gridRows = 4,
  label = 'clip',
}) {
  const caps = requireFfmpeg();
  const absInput = path.resolve(inputPath);
  const sourceMeta = await probeVideo(absInput);
  const totalDur = sourceMeta.durationSec || 0;

  const start = Math.max(0, Number(startSec || 0));
  const rawEnd = endSec != null ? Number(endSec) : totalDur > 0 ? Math.min(totalDur, start + 3) : start + 3;
  const end = totalDur > 0 ? Math.min(totalDur, Math.max(start + 0.1, rawEnd)) : Math.max(start + 0.1, rawEnd);
  const clipDur = Number(Math.max(0.1, end - start).toFixed(3));
  const sf = Math.max(1, Math.min(20, Number(slowFactor || 5)));

  const clipsDir = ensureDir(path.resolve(outputDir));
  const slug = sanitizeSlug(label, 'clip');
  const tag = `${slug}_${start.toFixed(2)}s-${end.toFixed(2)}s_${sf}x`;
  const slowmoVideoPath = path.join(clipsDir, `${tag}.mp4`);

  const vf = [
    `trim=start=${start.toFixed(3)}:end=${end.toFixed(3)}`,
    'setpts=PTS-STARTPTS',
  ];
  if (crop && crop.width > 0 && crop.height > 0) {
    const cx = Math.max(0, Math.round(crop.x || 0));
    const cy = Math.max(0, Math.round(crop.y || 0));
    const cw = Math.max(16, Math.floor(crop.width / 2) * 2);
    const ch = Math.max(16, Math.floor(crop.height / 2) * 2);
    vf.push(`crop=${cw}:${ch}:${cx}:${cy}`);
  }

  const safeMaxW = Math.max(320, Math.floor(Number(maxWidth || 1280) / 2) * 2);
  vf.push(`scale='min(${safeMaxW},iw)':-2`);
  vf.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');

  // Burn real-world timestamp BEFORE time-stretching so displayed time matches original test time!
  if (burnTimestamp) {
    const dt = buildDrawtextFilter(caps, {
      startOffsetSec: start,
      label: `SLOW ${sf}x`,
      fontSize: 20,
    });
    if (dt) vf.push(dt);
  }

  if (sf > 1) {
    vf.push(`setpts=${sf.toFixed(3)}*PTS`);
  }

  const slowArgs = [
    '-y',
    '-i',
    absInput,
    '-vf',
    vf.join(','),
    '-r',
    '24',
    '-c:v',
    caps.hasLibx264 ? 'libx264' : 'mpeg4',
    '-preset',
    'fast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-an',
    '-movflags',
    '+faststart',
    slowmoVideoPath,
  ];

  await runFfmpeg(slowArgs);
  const slowmoMeta = await probeVideo(slowmoVideoPath);

  let contactSheetPath = null;
  if (includeContactSheet) {
    const cols = Math.max(2, Math.min(8, Math.round(gridCols || 4)));
    const rows = Math.max(1, Math.min(8, Math.round(gridRows || 4)));
    const totalTiles = cols * rows;
    const sampleFps = Math.max(0.2, Number((totalTiles / clipDur).toFixed(4)));
    contactSheetPath = path.join(clipsDir, `${tag}_grid_${cols}x${rows}.png`);

    const sheetVf = [
      `trim=start=${start.toFixed(3)}:end=${end.toFixed(3)}`,
      'setpts=PTS-STARTPTS',
    ];
    if (crop && crop.width > 0 && crop.height > 0) {
      const cx = Math.max(0, Math.round(crop.x || 0));
      const cy = Math.max(0, Math.round(crop.y || 0));
      const cw = Math.max(16, Math.floor(crop.width / 2) * 2);
      const ch = Math.max(16, Math.floor(crop.height / 2) * 2);
      sheetVf.push(`crop=${cw}:${ch}:${cx}:${cy}`);
    }
    sheetVf.push(`fps=${sampleFps}`);
    sheetVf.push('scale=360:-2');
    if (burnTimestamp) {
      const dtTile = buildDrawtextFilter(caps, {
        startOffsetSec: start,
        label: '',
        fontSize: 15,
      });
      if (dtTile) sheetVf.push(dtTile);
    }
    sheetVf.push(`tile=${cols}x${rows}:padding=4:margin=4:color=0x0f172a`);

    const sheetArgs = [
      '-y',
      '-i',
      absInput,
      '-vf',
      sheetVf.join(','),
      '-frames:v',
      '1',
      contactSheetPath,
    ];
    await runFfmpeg(sheetArgs);
  }

  return {
    sourcePath: absInput,
    sourceRangeSec: { start, end, realDurationSec: clipDur },
    slowFactor: sf,
    effectiveFpsAt1FpsSampling: sf,
    timeMappingFormula: `realSec = ${start.toFixed(3)} + (slowmoPlaybackSec / ${sf})`,
    slowmoVideoPath,
    slowmoMetadata: slowmoMeta,
    contactSheetPath,
    burnTimestampApplied: Boolean(burnTimestamp && caps.hasDrawtext && caps.defaultFontFile),
  };
}
