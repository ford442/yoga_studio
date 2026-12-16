/**
 * Names and fixed-function state shared by the media compositor and
 * `scripts/validate-shaders.ts`. Kept free of GPU globals so the validator can
 * import it under Node.
 */

/** Public path of the composite module (fetched like the breath-field modules). */
export const MEDIA_MODULE = 'compositor/composite.wgsl';

export const MEDIA_ENTRY_POINTS = {
  vertex: 'media_vs',
  fragment: {
    backdrop: 'backdrop_fs',
    videoDown: 'video_down_fs',
    video: 'video_fs',
    composite: 'composite_fs',
  },
} as const;

/** Timestamp / diagnostics labels. `video` covers both video passes (summed). */
export const MEDIA_PASS_LABELS = {
  backdrop: 'backdrop',
  video: 'video',
  composite: 'composite',
} as const;

/** The instructor frame is box-filtered down by this factor before the blur. */
export const MEDIA_VIDEO_DOWNSAMPLE = 8;
/** Format of the downsampled instructor frame. */
export const MEDIA_VIDEO_FORMAT: GPUTextureFormat = 'rgba8unorm';
/** Format the graded plates are uploaded in (sRGB-encoded bytes, like the CSS stack blends). */
export const MEDIA_PLATE_FORMAT: GPUTextureFormat = 'rgba8unorm';

/** Plate cross-fade, matching EnvironmentBackground's 1400 ms CSS transition. */
export const PLATE_CROSSFADE_MS = 1400;
/** Time constant for opacity changes (the CSS layers used ~1 s transitions). */
export const OPACITY_SMOOTHING_SEC = 0.35;

/** Premultiplied "over" onto the opaque backdrop; the canvas alpha stays 1. */
export const PREMULTIPLIED_OVER_BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
};

/**
 * Screen: `dst + src·(1 − dst)`. The scene target over the backdrop — the same
 * maths as the CSS `mix-blend-mode: screen` the canvas used to need.
 */
export const SCREEN_BLEND: GPUBlendState = {
  color: { srcFactor: 'one-minus-dst', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
};
