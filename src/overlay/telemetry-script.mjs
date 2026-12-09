/**
 * Generates an init script injected into Playwright pages via context.addInitScript().
 * Renders non-intrusive visual telemetry inside a closed Shadow DOM so recorded videos
 * show pointer movement, click ripples, live rAF frame counter/FPS, elapsed ms, and step labels.
 */
export function buildTelemetryInitScript(options = {}) {
  const cfg = {
    showCursor: options.showCursor !== false,
    showClicks: options.showClicks !== false,
    showHud: options.showHud !== false,
    hudPosition: options.hudPosition || 'top-right',
    sessionStartEpochMs: options.sessionStartEpochMs || Date.now(),
  };

  return `(() => {
    if (window.__watchVideoTelemetryInstalled) return;
    window.__watchVideoTelemetryInstalled = true;

    const CFG = ${JSON.stringify(cfg)};
    let host = null;
    let root = null;
    let cursorEl = null;
    let hudTimeEl = null;
    let hudFpsEl = null;
    let hudStepEl = null;
    let currentBanner = 'READY';
    let lastX = -100;
    let lastY = -100;
    let frameCount = 0;
    let fpsFrameCounter = 0;
    let fpsLastSample = performance.now();
    let currentFps = 60;
    const t0Perf = performance.now();

    function ensureMounted() {
      if (host && host.isConnected) return true;
      const target = document.documentElement || document.body;
      if (!target) return false;

      host = document.createElement('div');
      host.setAttribute('data-watch-video-overlay', 'true');
      host.style.cssText =
        'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;overflow:hidden;contain:layout style;';
      root = host.attachShadow({ mode: 'open' });

      const posStyle =
        CFG.hudPosition === 'bottom-right'
          ? 'bottom:10px;right:10px;'
          : CFG.hudPosition === 'bottom-left'
            ? 'bottom:10px;left:10px;'
            : CFG.hudPosition === 'top-left'
              ? 'top:10px;left:10px;'
              : 'top:10px;right:10px;';

      const style = document.createElement('style');
      style.textContent = \`
        .wv-cursor {
          position: fixed;
          top: 0;
          left: 0;
          width: 22px;
          height: 22px;
          margin-left: -11px;
          margin-top: -11px;
          border-radius: 50%;
          border: 2.5px solid #0ea5e9;
          background: rgba(14, 165, 233, 0.22);
          box-shadow: 0 0 0 1.5px rgba(15, 23, 42, 0.85), 0 2px 8px rgba(0, 0, 0, 0.45);
          transform: translate3d(-100px, -100px, 0);
          transition: transform 16ms linear;
          will-change: transform;
        }
        .wv-cursor::after {
          content: '';
          position: absolute;
          top: 50%;
          left: 50%;
          width: 5px;
          height: 5px;
          margin: -2.5px 0 0 -2.5px;
          border-radius: 50%;
          background: #ffffff;
          box-shadow: 0 0 2px #000;
        }
        .wv-cursor.wv-down {
          border-color: #f43f5e;
          background: rgba(244, 63, 94, 0.35);
          scale: 0.82;
        }
        .wv-ripple {
          position: fixed;
          width: 44px;
          height: 44px;
          margin-left: -22px;
          margin-top: -22px;
          border-radius: 50%;
          border: 3px solid #f43f5e;
          background: rgba(244, 63, 94, 0.16);
          box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.75);
          pointer-events: none;
          animation: wv-ripple-anim 460ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
        }
        @keyframes wv-ripple-anim {
          0% { transform: scale(0.35); opacity: 1; }
          100% { transform: scale(1.65); opacity: 0; }
        }
        .wv-hud {
          position: fixed;
          \${posStyle}
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          font-size: 11px;
          line-height: 1.35;
          color: #f8fafc;
          background: rgba(15, 23, 42, 0.82);
          border: 1px solid rgba(148, 163, 184, 0.38);
          border-radius: 8px;
          padding: 5px 9px;
          box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35);
          display: flex;
          flex-direction: column;
          gap: 2px;
          max-width: 340px;
          backdrop-filter: blur(4px);
        }
        .wv-hud-row {
          display: flex;
          align-items: center;
          gap: 8px;
          white-space: nowrap;
        }
        .wv-rec {
          display: inline-block;
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #f43f5e;
        }
        .wv-fps-ok { color: #4ade80; }
        .wv-fps-warn { color: #facc15; }
        .wv-fps-bad { color: #fb7185; font-weight: 700; }
        .wv-step {
          color: #38bdf8;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
      \`;
      root.appendChild(style);

      if (CFG.showCursor) {
        cursorEl = document.createElement('div');
        cursorEl.className = 'wv-cursor';
        root.appendChild(cursorEl);
      }

      if (CFG.showHud) {
        const hud = document.createElement('div');
        hud.className = 'wv-hud';
        const row1 = document.createElement('div');
        row1.className = 'wv-hud-row';
        const recDot = document.createElement('span');
        recDot.className = 'wv-rec';
        hudTimeEl = document.createElement('span');
        hudTimeEl.textContent = '00.000s | #0';
        hudFpsEl = document.createElement('span');
        hudFpsEl.className = 'wv-fps-ok';
        hudFpsEl.textContent = '60fps';
        row1.appendChild(recDot);
        row1.appendChild(hudTimeEl);
        row1.appendChild(hudFpsEl);

        hudStepEl = document.createElement('div');
        hudStepEl.className = 'wv-step';
        hudStepEl.textContent = currentBanner;

        hud.appendChild(row1);
        hud.appendChild(hudStepEl);
        root.appendChild(hud);
      }

      target.appendChild(host);
      return true;
    }

    function moveCursor(x, y) {
      lastX = x;
      lastY = y;
      if (!ensureMounted() || !cursorEl) return;
      cursorEl.style.transform = \`translate3d(\${x}px, \${y}px, 0)\`;
    }

    function spawnRipple(x, y) {
      if (!CFG.showClicks || !ensureMounted() || !root) return;
      const el = document.createElement('div');
      el.className = 'wv-ripple';
      el.style.left = \`\${x}px\`;
      el.style.top = \`\${y}px\`;
      root.appendChild(el);
      setTimeout(() => el.remove(), 500);
    }

    function setBanner(text) {
      currentBanner = String(text || '');
      if (ensureMounted() && hudStepEl) {
        hudStepEl.textContent = currentBanner;
      }
    }

    window.addEventListener('pointermove', (e) => moveCursor(e.clientX, e.clientY), { capture: true, passive: true });
    window.addEventListener('mousemove', (e) => moveCursor(e.clientX, e.clientY), { capture: true, passive: true });
    window.addEventListener('pointerdown', (e) => {
      moveCursor(e.clientX, e.clientY);
      if (cursorEl) cursorEl.classList.add('wv-down');
      spawnRipple(e.clientX, e.clientY);
    }, { capture: true, passive: true });
    window.addEventListener('pointerup', () => {
      if (cursorEl) cursorEl.classList.remove('wv-down');
    }, { capture: true, passive: true });

    function tick(now) {
      frameCount += 1;
      fpsFrameCounter += 1;
      const dt = now - fpsLastSample;
      if (dt >= 250) {
        currentFps = Math.round((fpsFrameCounter * 1000) / dt);
        fpsFrameCounter = 0;
        fpsLastSample = now;
      }
      if (ensureMounted() && hudTimeEl && hudFpsEl) {
        const elapsedSec = Math.max(0, (Date.now() - CFG.sessionStartEpochMs) / 1000);
        hudTimeEl.textContent = \`t=\${elapsedSec.toFixed(3)}s | #\${frameCount}\`;
        hudFpsEl.textContent = \`\${currentFps}fps\`;
        hudFpsEl.className = currentFps >= 45 ? 'wv-fps-ok' : currentFps >= 24 ? 'wv-fps-warn' : 'wv-fps-bad';
      }
      requestAnimationFrame(tick);
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => ensureMounted(), { once: true });
    } else {
      ensureMounted();
    }
    requestAnimationFrame(tick);

    window.__watchVideoTelemetry = {
      moveCursor,
      spawnRipple,
      setBanner,
      getStats: () => ({
        frameCount,
        currentFps,
        elapsedMs: Math.max(0, Date.now() - CFG.sessionStartEpochMs),
        pagePerfMs: Math.round(performance.now() - t0Perf),
      }),
    };
  })();`;
}
