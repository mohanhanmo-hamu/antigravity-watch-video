/**
 * Generates an init script injected via Playwright context.addInitScript()
 * when recordAudio=true.
 *
 * Captures all in-page Web Audio (AudioContext / webkitAudioContext) and
 * HTMLMediaElement (<audio>, <video>) audio into a continuous drift-free
 * MediaRecorder stream (with silent PCM keepalive) so audio stays millisecond-
 * aligned with CDP video frames even in headless Chrome.
 */
export function buildAudioCaptureInitScript() {
  return `(() => {
    if (window.__watchVideoAudioInstalled) return;
    window.__watchVideoAudioInstalled = true;

    const OrigAudioContext = window.AudioContext || window.webkitAudioContext;
    if (!OrigAudioContext || typeof MediaRecorder === 'undefined') {
      window.__watchVideoAudio = {
        supported: false,
        flushAndExport: async () => ({
          supported: false,
          base64: null,
          warnings: ['Web Audio API or MediaRecorder unavailable in this page context.'],
        }),
      };
      return;
    }

    const origConnect = AudioNode.prototype.connect;
    let masterCtx = null;
    let masterDest = null;
    let recorder = null;
    let chunks = [];
    let startedEpochMs = null;
    let tapCount = 0;
    const warnings = [];
    const tappedElements = new WeakSet();
    const bridgedContexts = new WeakSet();

    function pickMimeType() {
      const candidates = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
      ];
      for (const m of candidates) {
        try {
          if (MediaRecorder.isTypeSupported(m)) return m;
        } catch {}
      }
      return '';
    }

    function ensureMaster() {
      if (masterCtx && masterDest && recorder) {
        if (masterCtx.state === 'suspended') {
          masterCtx.resume().catch(() => {});
        }
        return true;
      }
      try {
        masterCtx = new OrigAudioContext();
        masterDest = masterCtx.createMediaStreamDestination();

        // Silent 0-gain oscillator keeps continuous PCM frames flowing so
        // MediaRecorder never skips quiet gaps and stays locked to wall-clock time.
        const keepOsc = masterCtx.createOscillator();
        const keepGain = masterCtx.createGain();
        keepGain.gain.value = 0.000001; // tiny sub-audible epsilon prevents Chrome silence-skip optimizations
        origConnect.call(keepOsc, keepGain);
        origConnect.call(keepGain, masterDest);
        keepOsc.start();

        const mimeType = pickMimeType();
        recorder = mimeType
          ? new MediaRecorder(masterDest.stream, { mimeType, audioBitsPerSecond: 128000 })
          : new MediaRecorder(masterDest.stream);

        chunks = [];
        recorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) chunks.push(e.data);
        };
        startedEpochMs = Date.now();
        recorder.start(200);
        if (masterCtx.state === 'suspended') {
          masterCtx.resume().catch(() => {});
        }
        return true;
      } catch (err) {
        warnings.push('Failed to init master audio recorder: ' + String(err && err.message || err));
        return false;
      }
    }

    function bridgeAudioContext(ctx) {
      if (!ctx || ctx === masterCtx || bridgedContexts.has(ctx)) return;
      if (!ensureMaster()) return;
      try {
        const subDest = ctx.createMediaStreamDestination();
        ctx.__wvSubDest = subDest;
        const src = masterCtx.createMediaStreamSource(subDest.stream);
        origConnect.call(src, masterDest);
        bridgedContexts.add(ctx);
        tapCount += 1;
      } catch (err) {
        warnings.push('Failed to bridge AudioContext: ' + String(err && err.message || err));
      }
    }

    // Patch AudioNode.prototype.connect so anything routed to ctx.destination
    // is mirrored into ctx.__wvSubDest -> masterDest.
    AudioNode.prototype.connect = function (destination, ...rest) {
      const result = origConnect.apply(this, [destination, ...rest]);
      try {
        const ctx = this.context;
        if (ctx && ctx !== masterCtx && destination === ctx.destination) {
          bridgeAudioContext(ctx);
          if (ctx.__wvSubDest) {
            origConnect.call(this, ctx.__wvSubDest);
          }
        }
      } catch {
        // Never break host page audio graph
      }
      return result;
    };

    // Wrap AudioContext constructor so even early references are tracked
    class WrappedAudioContext extends OrigAudioContext {
      constructor(...args) {
        super(...args);
        bridgeAudioContext(this);
      }
    }
    try {
      window.AudioContext = WrappedAudioContext;
      if (window.webkitAudioContext) {
        window.webkitAudioContext = WrappedAudioContext;
      }
    } catch {}

    // Tap <audio> and <video> elements on play
    function tapMediaElement(el) {
      if (!el || tappedElements.has(el)) return;
      if (!ensureMaster()) return;
      tappedElements.add(el);
      try {
        const stream =
          typeof el.captureStream === 'function'
            ? el.captureStream()
            : typeof el.mozCaptureStream === 'function'
              ? el.mozCaptureStream()
              : null;
        if (stream) {
          const src = masterCtx.createMediaStreamSource(stream);
          origConnect.call(src, masterDest);
          tapCount += 1;
          return;
        }
      } catch (err) {
        warnings.push('captureStream blocked (likely cross-origin media): ' + String(err && err.message || err));
      }
      try {
        const src = masterCtx.createMediaElementSource(el);
        origConnect.call(src, masterDest);
        origConnect.call(src, masterCtx.destination);
        tapCount += 1;
      } catch (err) {
        warnings.push('createMediaElementSource fallback failed: ' + String(err && err.message || err));
      }
    }

    document.addEventListener(
      'play',
      (e) => {
        if (e.target instanceof HTMLMediaElement) {
          tapMediaElement(e.target);
        }
      },
      true
    );

    // Start master recorder as early as possible so t=0 aligns with video start
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => ensureMaster(), { once: true });
    }
    ensureMaster();

    // Resume masterCtx on first user gesture in case autoplay policy suspended it
    const resumeHandler = () => {
      if (masterCtx && masterCtx.state === 'suspended') {
        masterCtx.resume().catch(() => {});
      }
    };
    window.addEventListener('pointerdown', resumeHandler, { capture: true, passive: true });
    window.addEventListener('keydown', resumeHandler, { capture: true, passive: true });

    async function flushAndExport() {
      if (!recorder || recorder.state === 'inactive') {
        return {
          supported: true,
          base64: null,
          mimeType: null,
          startedEpochMs,
          stoppedEpochMs: Date.now(),
          tapCount,
          warnings,
        };
      }

      const mimeType = recorder.mimeType || 'audio/webm';
      const stoppedEpochMs = Date.now();

      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2500);
        recorder.addEventListener(
          'stop',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
        try {
          recorder.requestData();
        } catch {}
        try {
          recorder.stop();
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });

      const blob = new Blob(chunks, { type: mimeType });
      chunks = [];
      if (blob.size === 0) {
        return {
          supported: true,
          base64: null,
          mimeType,
          startedEpochMs,
          stoppedEpochMs,
          tapCount,
          warnings,
        };
      }

      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const dataUrl = String(reader.result || '');
          const idx = dataUrl.indexOf(',');
          resolve(idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl);
        };
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });

      return {
        supported: true,
        base64,
        mimeType,
        bytes: blob.size,
        startedEpochMs,
        stoppedEpochMs,
        tapCount,
        warnings,
      };
    }

    window.__watchVideoAudio = {
      supported: true,
      ensureMaster,
      getStatus: () => ({
        state: recorder?.state || 'uninitialized',
        contextState: masterCtx?.state || 'uninitialized',
        startedEpochMs,
        tapCount,
        warnings,
      }),
      flushAndExport,
    };
  })();`;
}
