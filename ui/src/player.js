import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Watch Video QA Player', version: '0.3.0' }, {});

const state = {
  sessions: [],
  currentSession: null,
  activeTab: 'video', // 'video' | 'clips' | 'contact' | 'waveform'
  activeVideoPath: null,
  activeContactPath: null,
  activeWaveformPath: null,
  blobUrls: new Map(),
  loading: false,
  playbackEnabled: false,
  canMessage: false,
  fps: 30,
};

const $ = (id) => document.getElementById(id);

function setStatus(msg, isError = false) {
  const el = $('status-bar');
  if (!el) return;
  el.textContent = msg;
  el.className = isError ? 'status error' : 'status';
}

function revokeAllBlobs() {
  for (const url of state.blobUrls.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {}
  }
  state.blobUrls.clear();
}

function parseServerJson(result) {
  if (result?.structuredContent) return result.structuredContent;
  const txt = result?.content?.[0]?.text;
  if (!txt) return null;
  try {
    return JSON.parse(txt);
  } catch {
    return null;
  }
}

async function fetchMediaAsBlobUrl(filePath, fallbackMime = 'application/octet-stream') {
  if (!filePath) return null;
  if (state.blobUrls.has(filePath)) return state.blobUrls.get(filePath);

  const chunks = [];
  let offset = 0;
  let mimeType = fallbackMime;
  let totalBytes = 0;

  while (true) {
    setStatus(
      totalBytes > 0
        ? `Loading media (${Math.min(100, Math.round((offset / totalBytes) * 100))}%)...`
        : 'Loading media...'
    );
    const res = await app.callServerTool({
      name: 'app_read_media_chunk',
      arguments: { filePath, offset, chunkBytes: 420000 },
    });
    if (res?.isError) {
      const errObj = parseServerJson(res);
      throw new Error(errObj?.error || 'Failed to read media chunk');
    }
    const data = parseServerJson(res);
    if (!data) throw new Error('Empty media chunk response');
    mimeType = data.mimeType || mimeType;
    totalBytes = data.totalBytes || totalBytes;

    if (data.base64) {
      const bin = atob(data.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      chunks.push(bytes);
    }
    if (data.eof || !data.bytesRead) break;
    offset += data.bytesRead;
  }

  const blob = new Blob(chunks, { type: mimeType });
  const url = URL.createObjectURL(blob);
  state.blobUrls.set(filePath, url);
  setStatus(`Loaded (${(blob.size / 1024).toFixed(1)} KB)`);
  return url;
}

function formatSec(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, '0')}:${rem.toFixed(3).padStart(6, '0')}`;
}

function renderSessionSelector() {
  const sel = $('session-select');
  sel.innerHTML = '';
  if (!state.sessions.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No completed recordings yet';
    sel.appendChild(opt);
    return;
  }
  for (const s of state.sessions) {
    const opt = document.createElement('option');
    opt.value = s.sessionId;
    const dur = s.metadata?.durationSec ? `${s.metadata.durationSec}s` : '';
    const aud = s.audioMuxed ? ' 🔊' : '';
    opt.textContent = `${s.sessionId} (${s.engine} ${dur}${aud})`;
    if (state.currentSession?.sessionId === s.sessionId) opt.selected = true;
    sel.appendChild(opt);
  }
}

function renderAssetPills() {
  const container = $('asset-pills');
  container.innerHTML = '';
  const sess = state.currentSession;
  if (!sess) return;

  const items = [];
  if (sess.videoPath) {
    items.push({ kind: 'video', label: '1× Overview MP4', path: sess.videoPath });
  }
  for (const clip of sess.clips || []) {
    if (clip.endsWith('.mp4')) {
      const name = clip.split(/[\\/]/).pop();
      items.push({ kind: 'video', label: `Slow-Mo: ${name}`, path: clip });
    } else if (clip.endsWith('.png') && clip.includes('grid')) {
      const name = clip.split(/[\\/]/).pop();
      items.push({ kind: 'contact', label: `Grid: ${name}`, path: clip });
    }
  }
  if (sess.waveformPath) {
    items.push({ kind: 'waveform', label: 'Audio Waveform', path: sess.waveformPath });
  }

  for (const item of items) {
    const btn = document.createElement('button');
    btn.className = 'pill';
    if (
      (state.activeTab === 'video' && item.kind === 'video' && state.activeVideoPath === item.path) ||
      (state.activeTab === 'contact' && item.kind === 'contact' && state.activeContactPath === item.path) ||
      (state.activeTab === 'waveform' && item.kind === 'waveform')
    ) {
      btn.classList.add('active');
    }
    btn.textContent = item.label;
    btn.onclick = () => selectAsset(item);
    container.appendChild(btn);
  }
}

function renderMarkersAndAudio() {
  const list = $('markers-list');
  list.innerHTML = '';
  const sess = state.currentSession;
  if (!sess) return;

  const markers = sess.markers || [];
  const bursts = sess.audioAnalysis?.activeAudioIntervals || [];

  if (sess.audioAnalysis?.hasAudio) {
    const badge = document.createElement('div');
    badge.className = sess.audioAnalysis.possibleClipping ? 'audio-summary warn' : 'audio-summary';
    badge.textContent =
      `Audio: mean ${sess.audioAnalysis.meanVolumeDb ?? '?'} dB | max ${sess.audioAnalysis.maxVolumeDb ?? '?'} dB` +
      (sess.audioAnalysis.possibleClipping ? '  ⚠ CLIPPING DETECTED' : '  ✓ Clean');
    list.appendChild(badge);
  }

  if (!markers.length && !bursts.length) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = 'No timeline markers or audio bursts recorded for this session.';
    list.appendChild(empty);
    return;
  }

  for (const m of markers) {
    const btn = document.createElement('button');
    btn.className = 'marker-chip';
    btn.innerHTML = `<span class="tag">★</span> <strong>${m.label}</strong> <span class="time">${formatSec(m.tSec)}</span>`;
    btn.onclick = () => seekVideoTo(m.tSec);
    list.appendChild(btn);
  }

  bursts.forEach((b, i) => {
    const btn = document.createElement('button');
    btn.className = 'marker-chip audio';
    btn.innerHTML = `<span class="tag">🔊</span> <strong>Sound #${i + 1}</strong> <span class="time">${formatSec(b.startSec)}–${formatSec(b.endSec)}</span>`;
    btn.onclick = () => seekVideoTo(b.startSec);
    list.appendChild(btn);
  });
}

function seekVideoTo(sec) {
  const video = $('video-el');
  if (!video) return;
  if (state.activeTab !== 'video') {
    state.activeTab = 'video';
    updateStageVisibility();
    renderAssetPills();
  }
  video.currentTime = Math.max(0, Math.min(video.duration || sec, Number(sec) || 0));
  updateTimeReadout();
}

function updateStageVisibility() {
  $('video-stage').style.display = state.activeTab === 'video' ? 'flex' : 'none';
  $('image-stage').style.display = state.activeTab !== 'video' ? 'flex' : 'none';
}

function updateTimeReadout() {
  const video = $('video-el');
  const el = $('time-readout');
  if (!video || !el) return;
  el.textContent = `${formatSec(video.currentTime)} / ${formatSec(video.duration || 0)}`;
}

async function selectAsset(item) {
  try {
    state.loading = true;
    if (item.kind === 'video') {
      state.activeTab = 'video';
      state.activeVideoPath = item.path;
      updateStageVisibility();
      renderAssetPills();
      const url = await fetchMediaAsBlobUrl(item.path, 'video/mp4');
      const video = $('video-el');
      video.src = url;
      video.load();
    } else if (item.kind === 'contact') {
      state.activeTab = 'contact';
      state.activeContactPath = item.path;
      updateStageVisibility();
      renderAssetPills();
      const url = await fetchMediaAsBlobUrl(item.path, 'image/png');
      $('image-el').src = url;
      $('image-caption').textContent = 'Contact Sheet (frame-by-frame grid)';
    } else if (item.kind === 'waveform') {
      state.activeTab = 'waveform';
      state.activeWaveformPath = item.path;
      updateStageVisibility();
      renderAssetPills();
      const url = await fetchMediaAsBlobUrl(item.path, 'image/png');
      $('image-el').src = url;
      $('image-caption').textContent = 'Audio Waveform (click anywhere along the waveform to seek video)';
    }
  } catch (err) {
    setStatus(`Load failed: ${err.message}`, true);
  } finally {
    state.loading = false;
  }
}

async function loadSession(sessionObj, autoLoadMedia = true) {
  state.currentSession = sessionObj;
  state.fps = sessionObj?.metadata?.fps || 30;
  renderSessionSelector();
  renderMarkersAndAudio();

  if (!autoLoadMedia) {
    $('opt-in-gate').style.display = 'flex';
    $('player-workspace').style.display = 'none';
    setStatus('Playback UI is OFF by default. Click "Load Video Preview" to decode and play.');
    return;
  }

  $('opt-in-gate').style.display = 'none';
  $('player-workspace').style.display = 'flex';
  state.playbackEnabled = true;

  if (sessionObj?.videoPath) {
    await selectAsset({ kind: 'video', label: '1× Overview MP4', path: sessionObj.videoPath });
  } else {
    renderAssetPills();
    setStatus('Select a recorded session to preview.');
  }

  // Also load compact waveform preview strip underneath the video when available
  const waveStrip = $('waveform-strip-wrap');
  if (sessionObj?.waveformPath) {
    try {
      const wUrl = await fetchMediaAsBlobUrl(sessionObj.waveformPath, 'image/png');
      $('waveform-strip').src = wUrl;
      waveStrip.style.display = 'block';
    } catch {
      waveStrip.style.display = 'none';
    }
  } else {
    waveStrip.style.display = 'none';
  }
}

async function refreshSessionList(preferredSessionId = null, autoLoad = false) {
  try {
    setStatus('Loading sessions...');
    const res = await app.callServerTool({ name: 'app_list_sessions', arguments: {} });
    const data = parseServerJson(res);
    state.sessions = data?.sessions || [];
    const target =
      (preferredSessionId && state.sessions.find((s) => s.sessionId === preferredSessionId)) ||
      state.sessions[0] ||
      null;
    renderSessionSelector();
    if (target) {
      await loadSession(target, autoLoad || state.playbackEnabled);
    } else {
      $('opt-in-gate').style.display = 'none';
      $('player-workspace').style.display = 'flex';
      setStatus('No completed recordings found yet. Run a recording first, then click Refresh.');
    }
  } catch (err) {
    setStatus(`Could not list sessions: ${err.message}`, true);
  }
}

function wireControls() {
  const video = $('video-el');
  video.addEventListener('timeupdate', updateTimeReadout);
  video.addEventListener('loadedmetadata', updateTimeReadout);

  $('btn-enable-preview').onclick = async () => {
    if (state.currentSession) {
      await loadSession(state.currentSession, true);
    } else {
      await refreshSessionList(null, true);
    }
  };

  $('session-select').onchange = async (e) => {
    const chosen = state.sessions.find((s) => s.sessionId === e.target.value);
    if (chosen) {
      revokeAllBlobs();
      await loadSession(chosen, true);
    }
  };

  $('btn-refresh').onclick = () => refreshSessionList(state.currentSession?.sessionId, state.playbackEnabled);

  $('btn-play').onclick = () => {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  };

  $('btn-prev-frame').onclick = () => {
    video.pause();
    const step = 1 / Math.max(10, state.fps || 30);
    video.currentTime = Math.max(0, video.currentTime - step);
    updateTimeReadout();
  };

  $('btn-next-frame').onclick = () => {
    video.pause();
    const step = 1 / Math.max(10, state.fps || 30);
    video.currentTime = Math.min(video.duration || 9999, video.currentTime + step);
    updateTimeReadout();
  };

  for (const btn of document.querySelectorAll('[data-speed]')) {
    btn.onclick = () => {
      const rate = Number(btn.getAttribute('data-speed') || 1);
      video.playbackRate = rate;
      for (const b of document.querySelectorAll('[data-speed]')) b.classList.remove('active');
      btn.classList.add('active');
    };
  }

  // Click anywhere on the waveform strip (or full waveform view) to seek video to that exact time!
  const handleWaveClick = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !video.duration) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekVideoTo(ratio * video.duration);
  };
  $('waveform-strip').onclick = handleWaveClick;
  $('image-el').onclick = (e) => {
    if (state.activeTab === 'waveform') handleWaveClick(e);
  };

  $('btn-ask-gemini').onclick = async () => {
    if (!state.canMessage || !state.currentSession) return;
    const t = Number(video.currentTime || 0);
    const s = Math.max(0, t - 0.5).toFixed(2);
    const e = (t + 1.0).toFixed(2);
    await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `请调用 inspect_clip 对会话 ${state.currentSession.sessionId} 的 ${s}s–${e}s 区间生成慢动作切片与关键帧拼图（如含音频请一并分析），重点检查 t=${t.toFixed(2)}s 附近的画面与声音问题。`,
        },
      ],
    });
  };
}

// Register handlers BEFORE app.connect() per MCP Apps spec
app.ontoolinput = () => {
  setStatus('Preparing Watch Video QA Player...');
};

app.ontoolresult = async (result) => {
  const data = parseServerJson(result);
  if (!data) return;
  if (Array.isArray(data.recentSessions)) {
    state.sessions = data.recentSessions;
  }
  const shouldAutoLoad = Boolean(data.autoLoad);
  if (data.session) {
    await loadSession(data.session, shouldAutoLoad);
  } else {
    await refreshSessionList(data.sessionId || null, shouldAutoLoad);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init() {
  wireControls();
  await app.connect();

  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  const caps = app.getHostCapabilities();
  state.canMessage = Boolean(caps?.message);
  $('btn-ask-gemini').style.display = state.canMessage ? 'inline-flex' : 'none';
}

init().catch((err) => {
  setStatus(`Init error: ${err?.message || err}`, true);
});
