export const QUALITY_PRESETS = {
  draft: {
    name: 'draft',
    description: 'Low-token long-flow overview (854x480, 15fps, crf 28)',
    width: 854,
    height: 480,
    maxWidth: 854,
    fps: 15,
    jpegQuality: 75,
    crf: 28,
  },
  balanced: {
    name: 'balanced',
    description: 'Default everyday visual QA (1280x720, 30fps, crf 23)',
    width: 1280,
    height: 720,
    maxWidth: 1280,
    fps: 30,
    jpegQuality: 90,
    crf: 23,
  },
  high: {
    name: 'high',
    description: 'Crisp typography & fine micro-animation detail (1600x900, 30fps, crf 19)',
    width: 1600,
    height: 900,
    maxWidth: 1600,
    fps: 30,
    jpegQuality: 94,
    crf: 19,
  },
  ultra: {
    name: 'ultra',
    description: '60fps silky motion & pixel-sharp visual QA (1920x1080, 60fps, crf 16)',
    width: 1920,
    height: 1080,
    maxWidth: 1920,
    fps: 60,
    jpegQuality: 96,
    crf: 16,
  },
};

export function resolveQualityPreset(presetName = 'balanced', overrides = {}) {
  const base = QUALITY_PRESETS[presetName] || QUALITY_PRESETS.balanced;
  return {
    preset: base.name,
    width: overrides.width ?? base.width,
    height: overrides.height ?? base.height,
    maxWidth: overrides.maxWidth ?? base.maxWidth,
    fps: overrides.fps ?? base.fps,
    jpegQuality: overrides.jpegQuality ?? base.jpegQuality,
    crf: overrides.crf ?? base.crf,
  };
}
