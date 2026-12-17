/**
 * Pure layout maths for the media compositor: crop choice, `object-cover`
 * fitting, the Ken Burns drift, and packing one frame's `MediaParams`. No GPU
 * objects here, so all of it is unit tested in node.
 */

import type { MediaParamsValues } from '../../lib/shaderContract';
import type { Environment } from '../../types/environment';
import type { MediaPlateRequest, MediaTint, MediaTintShape, MediaVideoRequest } from '../../types/media';

export type PlateCrop = '16x9' | '9x16' | '1x1';
export type Vec4 = readonly [number, number, number, number];

/** Same art direction as EnvironmentBackground's `<picture>`: portrait → 9:16, near-square → 1:1. */
export function chooseCrop(aspect: number): PlateCrop {
  if (aspect <= 3 / 4) return '9x16';
  if (aspect <= 5 / 4) return '1x1';
  return '16x9';
}

/** Candidate URLs for one crop, best compression first; the jpg master always last. */
export function plateSources(imageSrc: string, crop: PlateCrop): string[] {
  const base = imageSrc.replace(/-16x9\.jpg$/, `-${crop}`);
  if (base === imageSrc) return [imageSrc];
  return [`${base}.avif`, `${base}.webp`, `${base}.jpg`, ...(crop === '16x9' ? [] : [imageSrc])];
}

/**
 * Fraction of the image `object-cover` shows along each axis when an image of
 * `imageAspect` fills a box of `boxAspect` (both width / height).
 */
export function coverScale(boxAspect: number, imageAspect: number): readonly [number, number] {
  if (!(boxAspect > 0) || !(imageAspect > 0)) return [1, 1];
  return boxAspect > imageAspect ? [1, imageAspect / boxAspect] : [boxAspect / imageAspect, 1];
}

/** CSS `transform: scale(s) translate(tx, ty)` about the centre; t in box units. */
export interface KenBurnsFrame {
  scale: number;
  tx: number;
  ty: number;
}

/** `@keyframes env-ken-burns` in globals.css. */
const KEN_BURNS_KEYS: ReadonlyArray<{ at: number } & KenBurnsFrame> = [
  { at: 0, scale: 1.06, tx: 0, ty: 0 },
  { at: 0.5, scale: 1.12, tx: -0.012, ty: -0.008 },
  { at: 1, scale: 1.08, tx: 0.006, ty: 0.004 },
];
export const KEN_BURNS_PERIOD_SEC = 90;
/** Reduced-motion still frame (`transform: scale(1.08)`). */
export const KEN_BURNS_STILL: KenBurnsFrame = { scale: 1.08, tx: 0, ty: 0 };

/** CSS `cubic-bezier(x1, y1, x2, y2)` timing function. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const bez = (a: number, b: number, t: number) => 3 * a * (1 - t) * (1 - t) * t + 3 * b * (1 - t) * t * t + t * t * t;
  const slope = (a: number, b: number, t: number) =>
    3 * a * (1 - t) * (1 - t) + 6 * (b - a) * (1 - t) * t + 3 * (1 - b) * t * t;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i += 1) {
      const error = bez(x1, x2, t) - x;
      const d = slope(x1, x2, t);
      if (Math.abs(error) < 1e-6 || Math.abs(d) < 1e-6) break;
      t = Math.min(1, Math.max(0, t - error / d));
    }
    return bez(y1, y2, t);
  };
}

export const easeInOut = cubicBezier(0.42, 0, 0.58, 1);

/** The drift at `timeSec`: 90 s per pass, `alternate`, ease-in-out per keyframe segment. */
export function kenBurnsAt(timeSec: number, enabled: boolean): KenBurnsFrame {
  if (!enabled || !Number.isFinite(timeSec)) return KEN_BURNS_STILL;
  const cycle = Math.max(0, timeSec) / KEN_BURNS_PERIOD_SEC;
  const iteration = Math.floor(cycle);
  const local = cycle - iteration;
  const progress = iteration % 2 === 0 ? local : 1 - local;
  const next = KEN_BURNS_KEYS.findIndex((key) => key.at >= progress);
  const b = KEN_BURNS_KEYS[Math.max(1, next)]!;
  const a = KEN_BURNS_KEYS[Math.max(0, Math.max(1, next) - 1)]!;
  const e = easeInOut((progress - a.at) / (b.at - a.at));
  return {
    scale: a.scale + (b.scale - a.scale) * e,
    tx: a.tx + (b.tx - a.tx) * e,
    ty: a.ty + (b.ty - a.ty) * e,
  };
}

/**
 * Texture uv = screen uv × xy + zw for an `object-cover` image under a CSS
 * `scale(s) translate(t)` (screen point c = s·(p + t), p in box units).
 */
export function plateUvTransform(
  boxWidth: number,
  boxHeight: number,
  imageWidth: number,
  imageHeight: number,
  frame: KenBurnsFrame,
): Vec4 {
  const [cx, cy] = coverScale(boxWidth / Math.max(1, boxHeight), imageWidth / Math.max(1, imageHeight));
  const sx = cx / frame.scale;
  const sy = cy / frame.scale;
  return [sx, sy, 0.5 - 0.5 * sx - frame.tx * cx, 0.5 - 0.5 * sy - frame.ty * cy];
}

/** The underlay's `scale-105` over an `object-cover` video. */
export const VIDEO_UNDERLAY_ZOOM = 1.05;

export function videoUvTransform(boxWidth: number, boxHeight: number, videoWidth: number, videoHeight: number): Vec4 {
  return plateUvTransform(boxWidth, boxHeight, videoWidth, videoHeight, { scale: VIDEO_UNDERLAY_ZOOM, tx: 0, ty: 0 });
}

/** Exponential approach toward `target` (frame-rate independent). */
export function smoothToward(current: number, target: number, dtSec: number, tauSec: number): number {
  if (!(dtSec > 0) || !(tauSec > 0)) return target;
  return current + (target - current) * (1 - Math.exp(-dtSec / tauSec));
}

export const BLEND_MODE_INDEX: Record<Environment['blendMode'], number> = {
  normal: 0,
  multiply: 1,
  'soft-light': 2,
  overlay: 3,
};

const NO_TINT: Vec4 = [0, 0, 0, 0];
const NO_SHAPE: Vec4 = [0.5, 0.5, 1, 1];

export interface MediaFrameLayout {
  width: number;
  height: number;
  devicePixelRatio: number;
  timeSec: number;
  /** Plate on screen (fading in or settled) with its image size and opacity. */
  current: { width: number; height: number; opacity: number } | null;
  /** Plate fading out. */
  previous: { width: number; height: number; opacity: number } | null;
  /** 0..1: how much of a plate layer is on screen (scales tints, grade, vignette, shade). */
  presence: number;
  /** Tints, grade, blend and Ken Burns of the plate the washes follow. */
  look: Pick<MediaPlateRequest, 'blendMode' | 'kenBurns' | 'tints' | 'grade'> | null;
  scrimOpacity: number;
  video: (MediaVideoRequest & { width: number; height: number; visibility: number }) | null;
}

/**
 * `MediaTintShape` → the shader's vec4 (see `tintReach` in composite.wgsl).
 * A CSS linear gradient's line depends on the box aspect, so it is resolved
 * here, per frame, into `reach = clamp(dot(uv, xy) + z)` with `w = -1`.
 */
export function tintShapeVec(shape: MediaTintShape, width: number, height: number): Vec4 {
  if (shape.kind === 'radial') return [shape.cx, shape.cy, shape.rx, shape.ry];
  const angle = (shape.angleDeg * Math.PI) / 180;
  // CSS: 0deg points up, 90deg right; in y-down uv the direction is (sin, -cos).
  const dx = Math.sin(angle) * width;
  const dy = -Math.cos(angle) * height;
  const length = Math.abs(dx) + Math.abs(dy) || 1;
  // Gradient position t(uv) = dot(uv, g) + t0, 0.5 at the box centre.
  const gx = dx / length;
  const gy = dy / length;
  const t0 = 0.5 - 0.5 * (gx + gy);
  const span = shape.from - shape.to || 1e-6;
  // reach = (t - to) / (from - to)
  return [gx / span, gy / span, (t0 - shape.to) / span, -1];
}

const tintVec = (tint: MediaTint | undefined, presence: number, width: number, height: number): [Vec4, Vec4] =>
  tint
    ? [[tint.rgb[0], tint.rgb[1], tint.rgb[2], tint.alpha * presence], tintShapeVec(tint.shape, width, height)]
    : [NO_TINT, NO_SHAPE];

/** One frame's `MediaParams`, from the compositor's resolved state. */
export function buildMediaParamsValues(layout: MediaFrameLayout): MediaParamsValues {
  const { width, height, presence, look } = layout;
  const kenBurns = kenBurnsAt(layout.timeSec, look?.kenBurns ?? false);
  const plateUv = layout.current
    ? plateUvTransform(width, height, layout.current.width, layout.current.height, kenBurns)
    : ([1, 1, 0, 0] as Vec4);
  const prevPlateUv = layout.previous
    ? plateUvTransform(width, height, layout.previous.width, layout.previous.height, kenBurns)
    : ([1, 1, 0, 0] as Vec4);
  const [tintA, tintAShape] = tintVec(look?.tints[0], presence, width, height);
  const [tintB, tintBShape] = tintVec(look?.tints[1], presence, width, height);
  const video = layout.video;
  return {
    plateUv,
    prevPlateUv,
    tintA,
    tintAShape,
    tintB,
    tintBShape,
    grade: look ? [look.grade.rgb[0], look.grade.rgb[1], look.grade.rgb[2], look.grade.alpha * presence] : NO_TINT,
    videoUv: video ? videoUvTransform(width, height, video.width, video.height) : [1, 1, 0, 0],
    plateOpacity: layout.current?.opacity ?? 0,
    prevPlateOpacity: layout.previous?.opacity ?? 0,
    scrimOpacity: layout.scrimOpacity * presence,
    blendMode: look ? BLEND_MODE_INDEX[look.blendMode] : 0,
    frameShade: presence,
    videoOpacity: video ? video.opacity * video.visibility : 0,
    videoBrightness: video?.brightness ?? 1,
    videoSaturation: video?.saturation ?? 1,
    videoBlurPx: video ? video.blurCssPx * layout.devicePixelRatio : 0,
    videoShade: video ? video.shade * video.visibility : 0,
  };
}
