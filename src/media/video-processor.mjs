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
    throw new Error(`Media file not found: ${absPath}`);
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
    Number(parsed.format?.duration || videoStream?.duration || audioStream?.duration || 0).toFixed(3)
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
    audioCodec: audioStream?.codec_name || null,
    audioSampleRate: audioStream?.sample_rate ? Number(audioStream.sample_rate) : null,
    audioChannels: audioStream?.channels || null,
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

/**
 * Analyzes audio track loudness, clipping, silence/active intervals, optionally renders a
 * high-contrast waveform PNG, and optionally extracts a standalone MP3 (real-time or pitch-preserved atempo).
 */
export async function analyzeAudio({
  inputPath,
  outputDir = null,
  startSec = null,
  endSec = null,
  silenceNoiseDb = -45,
  silenceMinDurationSec = 0.35,
  renderWaveform = true,
  extractMp3 = false,
  audioTempo = 1,
  label = 'audio',
}) {
  requireFfmpeg();
  const absInput = path.resolve(inputPath);
  const meta = await probeVideo(absInput);

  if (!meta.hasAudio) {
    return {
      hasAudio: false,
      sourcePath: absInput,
      message: 'Input file does not contain an audio stream.',
    };
  }

  const totalDur = meta.durationSec || 0;
  const hasRange = startSec != null || endSec != null;
  const rangeStart = hasRange ? Math.max(0, Number(startSec || 0)) : 0;
  const rangeEnd = hasRange
    ? endSec != null
      ? Math.min(totalDur || Number(endSec), Math.max(rangeStart + 0.05, Number(endSec)))
      : totalDur || rangeStart + 3
    : totalDur;
  const analyzedDur = Number(Math.max(0.05, rangeEnd - rangeStart).toFixed(3));

  const baseAf = [];
  if (hasRange) {
    baseAf.push(`atrim=start=${rangeStart.toFixed(3)}:end=${rangeEnd.toFixed(3)}`);
    baseAf.push('asetpts=PTS-STARTPTS');
  }

  const detectAf = [
    ...baseAf,
    'volumedetect',
    `silencedetect=noise=${Number(silenceNoiseDb)}dB:d=${Math.max(0.05, Number(silenceMinDurationSec))}`,
  ];

  const { stderr } = await runFfmpeg([
    '-hide_banner',
    '-i',
    absInput,
    '-vn',
    '-af',
    detectAf.join(','),
    '-f',
    'null',
    '-',
  ]);

  const meanMatch = stderr.match(/mean_volume:\s*([-\d.]+)\s*dB/);
  const maxMatch = stderr.match(/max_volume:\s*([-\d.]+)\s*dB/);
  const meanVolumeDb = meanMatch ? Number(meanMatch[1]) : null;
  const maxVolumeDb = maxMatch ? Number(maxMatch[1]) : null;

  const silenceIntervals = [];
  let pendingStart = null;
  for (const line of stderr.split(/\r?\n/)) {
    const sm = line.match(/silence_start:\s*([\d.]+)/);
    if (sm) {
      pendingStart = Number(sm[1]);
      continue;
    }
    const em = line.match(/silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/);
    if (em) {
      const sStart = pendingStart != null ? pendingStart : Math.max(0, Number(em[1]) - Number(em[2]));
      const sEnd = Number(em[1]);
      silenceIntervals.push({
        startSec: Number((rangeStart + sStart).toFixed(3)),
        endSec: Number((rangeStart + sEnd).toFixed(3)),
        durationSec: Number(Number(em[2]).toFixed(3)),
      });
      pendingStart = null;
    }
  }
  if (pendingStart != null && rangeEnd > rangeStart + pendingStart) {
    const absStart = Number((rangeStart + pendingStart).toFixed(3));
    silenceIntervals.push({
      startSec: absStart,
      endSec: Number(rangeEnd.toFixed(3)),
      durationSec: Number(Math.max(0, rangeEnd - absStart).toFixed(3)),
    });
  }

  // Invert silence intervals to surface exact active sound bursts!
  const activeAudioIntervals = [];
  let cursor = rangeStart;
  for (const sil of silenceIntervals) {
    if (sil.startSec - cursor >= 0.03) {
      activeAudioIntervals.push({
        startSec: Number(cursor.toFixed(3)),
        endSec: Number(sil.startSec.toFixed(3)),
        durationSec: Number((sil.startSec - cursor).toFixed(3)),
      });
    }
    cursor = Math.max(cursor, sil.endSec);
  }
  if (rangeEnd - cursor >= 0.03) {
    activeAudioIntervals.push({
      startSec: Number(cursor.toFixed(3)),
      endSec: Number(rangeEnd.toFixed(3)),
      durationSec: Number((rangeEnd - cursor).toFixed(3)),
    });
  }

  const outDir = ensureDir(outputDir ? path.resolve(outputDir) : path.dirname(absInput));
  const slug = sanitizeSlug(label, 'audio');

  let waveformPath = null;
  if (renderWaveform) {
    waveformPath = path.join(outDir, `${slug}_waveform.png`);
    const wavePre = baseAf.length > 0 ? `${baseAf.join(',')},` : '';
    const filterComplex =
      `color=c=0x0f172a:s=1200x240[bg];` +
      `[0:a]${wavePre}aformat=channel_layouts=mono,showwavespic=s=1200x240:colors=#38bdf8[fg];` +
      `[bg][fg]overlay=format=auto`;
    await runFfmpeg([
      '-y',
      '-hide_banner',
      '-i',
      absInput,
      '-filter_complex',
      filterComplex,
      '-frames:v',
      '1',
      waveformPath,
    ]);
  }

  let audioMp3Path = null;
  const tempo = Math.max(0.5, Math.min(2.0, Number(audioTempo || 1)));
  if (extractMp3) {
    const tempoTag = tempo !== 1 ? `_${tempo}x` : '';
    audioMp3Path = path.join(outDir, `${slug}${tempoTag}.mp3`);
    const mp3Af = [...baseAf];
    if (tempo !== 1) {
      mp3Af.push(`atempo=${tempo.toFixed(2)}`);
    }
    const mp3Args = ['-y', '-hide_banner', '-i', absInput, '-vn'];
    if (mp3Af.length > 0) {
      mp3Args.push('-af', mp3Af.join(','));
    }
    mp3Args.push('-c:a', 'libmp3lame', '-b:a', '128k', audioMp3Path);
    await runFfmpeg(mp3Args);
  }

  return {
    hasAudio: true,
    sourcePath: absInput,
    rangeSec: { start: rangeStart, end: rangeEnd, durationSec: analyzedDur },
    codec: meta.audioCodec,
    sampleRate: meta.audioSampleRate,
    channels: meta.audioChannels,
    meanVolumeDb,
    maxVolumeDb,
    effectivelySilent: maxVolumeDb != null ? maxVolumeDb <= -65 : null,
    possibleClipping: maxVolumeDb != null ? maxVolumeDb >= -0.5 : null,
    silenceThresholdDb: Number(silenceNoiseDb),
    silenceIntervals,
    activeAudioIntervals,
    waveformPath,
    audioMp3Path,
    audioTempo: extractMp3 ? tempo : null,
  };
}

export async function exportRecording({
  inputPath,
  outputPath,
  audioInputPath = null,
  audioOffsetSec = 0,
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

  const absVideo = path.resolve(inputPath);
  const absAudio = audioInputPath && fs.existsSync(audioInputPath) ? path.resolve(audioInputPath) : null;
  const videoProbe = await probeVideo(absVideo);

  const filters = [];

  if (trimStatic) {
    filters.push('mpdecimate=hi=768:lo=320:frac=0.33,setpts=N/FRAME_RATE/TB');
  }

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

  const wantAudio = Boolean(includeAudio && sf === 1 && !trimStatic);
  const args = ['-y', '-hide_banner', '-i', absVideo];

  if (wantAudio && absAudio) {
    args.push('-i', absAudio);
    const vChain = `[0:v]${filters.join(',')}[vout]`;
    const aFilters = [];
    const offset = Number(audioOffsetSec || 0);
    if (offset > 0.015) {
      const delayMs = Math.round(offset * 1000);
      aFilters.push(`adelay=${delayMs}|${delayMs}`);
    } else if (offset < -0.015) {
      aFilters.push(`atrim=start=${Math.abs(offset).toFixed(3)}`, 'asetpts=PTS-STARTPTS');
    }
    // Pad or trim audio to exact finite video duration (avoids FFmpeg 6.x infinite apad + -shortest ENOSPC bug)
    const videoDur = Number((videoProbe.durationSec || 0).toFixed(3));
    if (videoDur > 0) {
      aFilters.push(`apad=whole_dur=${videoDur}`, `atrim=0:${videoDur}`, 'asetpts=PTS-STARTPTS');
    }
    const aChain =
      aFilters.length > 0
        ? `[1:a]${aFilters.join(',')}[aout]`
        : '[1:a]acopy[aout]';

    args.push(
      '-filter_complex',
      `${vChain};${aChain}`,
      '-map',
      '[vout]',
      '-map',
      '[aout]'
    );
  } else {
    if (filters.length > 0) {
      args.push('-vf', filters.join(','));
    }
    if (wantAudio && videoProbe.hasAudio) {
      args.push('-map', '0:v:0', '-map', '0:a:0');
    } else {
      args.push('-an');
    }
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

  if (wantAudio && (absAudio || videoProbe.hasAudio)) {
    args.push('-c:a', 'aac', '-b:a', '128k', '-ar', '48000');
  }

  args.push(path.resolve(outputPath));

  await runFfmpeg(args);
  const meta = await probeVideo(outputPath);
  return {
    outputPath: path.resolve(outputPath),
    slowFactor: sf,
    targetFps: Math.min(60, Math.max(10, Number(targetFps || 30))),
    burnTimestampApplied: Boolean(burnTimestamp && caps.hasDrawtext && caps.defaultFontFile),
    trimStaticApplied: Boolean(trimStatic),
    audioMuxed: Boolean(meta.hasAudio),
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
  extractAudio = true,
  audioTempo = 1,
  label = 'clip',
}) {
  const caps = requireFfmpeg();
  const absInput = path.resolve(inputPath);
  const sourceMeta = await probeVideo(absInput);
  const totalDur = sourceMeta.durationSec || 0;

  const start = Math.max(0, Number(startSec || 0));
  const rawEnd =
    endSec != null ? Number(endSec) : totalDur > 0 ? Math.min(totalDur, start + 3) : start + 3;
  const end =
    totalDur > 0
      ? Math.min(totalDur, Math.max(start + 0.1, rawEnd))
      : Math.max(start + 0.1, rawEnd);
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

  // Burn real-world timestamp BEFORE time-stretching so displayed time matches original test time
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

    await runFfmpeg([
      '-y',
      '-i',
      absInput,
      '-vf',
      sheetVf.join(','),
      '-frames:v',
      '1',
      contactSheetPath,
    ]);
  }

  let clipAudio = null;
  if (extractAudio && sourceMeta.hasAudio) {
    clipAudio = await analyzeAudio({
      inputPath: absInput,
      outputDir: clipsDir,
      startSec: start,
      endSec: end,
      renderWaveform: true,
      extractMp3: true,
      audioTempo,
      label: `${slug}_${start.toFixed(2)}s-${end.toFixed(2)}s_audio`,
    });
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
    clipAudioPath: clipAudio?.audioMp3Path || null,
    clipWaveformPath: clipAudio?.waveformPath || null,
    clipAudioAnalysis: clipAudio,
    burnTimestampApplied: Boolean(burnTimestamp && caps.hasDrawtext && caps.defaultFontFile),
  };
}
