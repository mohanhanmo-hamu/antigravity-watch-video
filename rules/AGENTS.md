# Watch Video QA Routing Rule

When the user asks to test, inspect, debug, or verify **UI animations, transitions, motion smoothness, Canvas/WebGL rendering, video or audio playback, sound effects, A/V synchronization, scroll choreography, hover/drag micro-interactions, or visual/audio regressions across time**:

1. Activate and follow the `watch-video` skill instead of relying solely on low-frequency static screenshots.
2. Choose an appropriate `qualityPreset` (`draft`, `balanced`, `high`, or `ultra` for 60fps) and duration (`record_timed` for fixed-duration observation, or `start_*` + `stop_recording` for multi-step interaction).
3. Enable audio capture (`recordAudio: true` for Web Engine; `audioMode: "system"` / `"mic"` for Desktop Engine) whenever sound effects, media playback, voice, or A/V sync are part of the test.
4. Always inspect exported `.mp4` recordings, audio tracks, and waveform PNGs natively using `read_file`, and run `inspect_clip` (slow-motion video + contact sheet + isolated audio clip) on every key animation/audio interval to catch sub-second defects missed by 1 FPS sampling.
