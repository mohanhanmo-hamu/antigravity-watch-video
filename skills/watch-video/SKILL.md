---
name: watch-video
description: >-
  Dual-engine video recording and slow-motion visual QA workflow (Playwright Web
  engine + FFmpeg Desktop/Window engine). Use whenever testing or reviewing UI
  animations, CSS/JS transitions, Canvas/WebGL motion, video playback, scroll
  effects, interaction fluidity, or native desktop/Electron app visual behavior
  so Gemini can natively watch recorded MP4 videos and slow-motion clips instead
  of relying on low-frequency static screenshots.
---

# Watch Video QA — Visual & Animation Verification SOP

Static screenshots miss transient animation glitches (flicker, layout jumps,
jank, broken easing curves, clipping/z-index flashes, trigger-to-response lag).
This skill defines the standard workflow to **record continuous video**,
**inspect it natively via `read_file`**, and **zoom into slow-motion slices** to
defeat ~1 FPS video sampling blindspots.

## Step 0: Pick the Right Recording Engine

Call `check_environment` once if you have not verified tools in this session.

- **Web Engine (`start_web_recording` + `run_web_actions`)** — *Preferred for all web/frontend URLs, localhost dev servers, HTML files, Canvas/WebGL, and interactive UI components.*
  - Runs cleanly in the background (headless by default, or `headless: false` to observe live), fixed viewport, zero window occlusion.
  - Injects non-intrusive visual telemetry: virtual mouse cursor, click ripple rings, live `requestAnimationFrame` FPS + millisecond clock, and current step banner.
  - Captures `console`, `pageerror`, and failed network requests correlated with video timestamps.
- **Desktop Engine (`list_windows` + `start_desktop_recording`)** — *Use for native desktop apps, Electron apps, games, mobile emulators, IDE panels, or Antigravity's built-in browser window.*
  - Call `list_windows` first to find the exact `title` and DPI-accurate physical bounds.
  - Prefer `captureMode: "window_bounds"` (the default when `windowTitle` is supplied) over `window_gdi` on Windows, because GPU-accelerated Electron/Chromium/DirectX apps render black frames under GDI window capture.
  - Ensure the target window is visible and unobstructed (`focusWindow: true` if appropriate).

## Step 1: Design & Record a Clean Test Run

1. **Include breathing room around every transition.**
   - In `run_web_actions`, place `marker` actions right before key interactions (`{ type: "marker", label: "open-modal" }`).
   - Add `pauseAfterMs` (typically `500`–`1200` ms) after clicks, hovers, or drags so full animation curves, spring settle periods, and delayed glitches finish on camera.
   - Use multi-step `scroll` (`steps: 12`, `stepDelayMs: 30`) instead of instant jumps when testing sticky headers, parallax, or scroll-triggered animations.
2. **Stop and export cleanly.**
   - Call `stop_recording` to flush the video stream and produce a Gemini-ready H.264 MP4 (`recording.mp4`) plus `session-report.json`.
   - For Desktop recordings (or Web recordings with `showHud: false`), pass `burnTimestamp: true` so every frame displays its exact elapsed timestamp.

## Step 2: Two-Pass Native Video Inspection (Critical!)

### Pass 1 — Full-Flow Overview
1. Call `read_file` directly on the returned `videoPath` (`recording.mp4`).
2. Review overall choreography, pacing, responsiveness, layout stability, and any errors reported in `errorSummary`.
3. Note the exact timestamp ranges (`[tStartSec, tEndSec]`) from the returned `timeline` and `markers` for every key animation or suspicious moment.

### Pass 2 — Defeat the 1 FPS Sampling Blindspot (Mandatory for Animations!)
Because native video understanding commonly samples ~1 frame per second on normal-speed clips, **sub-second bugs (100ms–500ms flickers, single-frame layout jumps, transient z-index flashes, frame drops) can slip completely between sampled frames.**

**Never sign off an animation as "smooth / bug-free" from a 1× overview alone.** For every key animation or suspect interval:
1. Call `inspect_clip` with:
   - `videoPathOrSessionId`: the session ID or `videoPath`
   - `startSec` / `endSec`: tightly bracketing the interaction (e.g. `marker.tSec - 0.2` to `marker.tSec + 1.8`)
   - `slowFactor`: `5` for normal transitions (500ms–2s), or `8`–`10` for micro-interactions (<400ms)
   - `burnTimestamp: true` (burns the **original real-world timestamp** before time-stretching!)
   - `includeContactSheet: true` (`4x4` grid of 16 evenly spaced timestamped frames)
   - Optional `crop` to zoom into a small component (e.g., dropdown, badge, loader, chart)
2. Call `read_file` on **BOTH**:
   - `slowmoVideoPath` — to inspect continuous motion, easing, stutter, and responsiveness at 5×–10× effective sampling density.
   - `contactSheetPath` — to catch single-frame flickers, white flashes, alignment shifts, or clipping artifacts across 16 simultaneous frames.

## Step 3: Report Visual Bugs with Precision

Structure your QA report with concrete visual evidence:
- **Timestamp (`t=X.XXXs` real time)** and **Trigger Action** (e.g. `click #open-modal`)
- **Defect Type**: `Flicker / Flash`, `Layout Jump / Shift`, `Jank / Frame Drop`, `Broken Easing / Overshoot`, `Clipping / Z-Index Overlap`, `Input-to-Visual Lag`, or `Video / Media Stutter`
- **Observed Visual Evidence**: Describe exactly what appeared in the slow-motion clip / contact sheet frames (and reference the HUD FPS reading if it dropped).
- **Correlated Telemetry**: Attach any matching `consoleErrors`, `pageErrors`, or `networkErrors` at the same timestamp.
- **Actionable Root Cause & Fix**: Point to the specific CSS/JS/rendering cause (e.g., animating `top`/`height` causing reflow, missing `opacity: 0` initial state causing FOUC flash, synchronous main-thread loop blocking `rAF`).

## Guardrails

- Always call `stop_recording` even if an intermediate action fails so browser/FFmpeg processes are never orphaned.
- Keep recordings focused (typically 5–30 seconds per scenario) to save context tokens and maximize visual detail.
- Use `cleanup_recordings` periodically if generating many test runs.
