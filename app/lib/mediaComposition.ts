/**
 * Which backdrop layers the GPU media compositor (#110) draws, and what it is
 * asked to draw. Pure, so ownership and the request are unit tested in node.
 *
 * The rule is all-or-nothing per frame: while the GPU composites anything
 * behind the scene its canvas is opaque, so a layer the GPU can't draw would
 * be hidden under it. Hence the GPU only takes the backdrop when it can take
 * every part of it — an image plate (or none), and the instructor underlay
 * only where `importExternalTexture` exists. Otherwise the CSS plate and the
 * DOM underlay stay exactly as before and the canvas screen-blends over them.
 *
 * Handover is per layer and one way per compositor: the CSS/DOM layer stays
 * until the backend reports its GPU counterpart on screen, and only then does
 * it hide (and the canvas stop screen-blending), so nothing blinks.
 */

import type { Environment } from '../types/environment';
import type {
  MediaCompositorReport,
  MediaOwnership,
  MediaRequest,
  MediaTint,
  MediaVideoRequest,
  Rgb,
} from '../types/media';
import type { RendererMode } from '../types/renderer';
import { THEME_GRADE_RGB, type VisualMix } from './visualComposition';

/** Byte RGB + alpha, as the CSS `rgba()` strings EnvironmentBackground draws. */
export interface TintColor {
  rgb: readonly [number, number, number];
  alpha: number;
}

/** Plate tint that follows the technique theme (0=Cosmic, 1=Golden, 2=Ocean, 3=Aqua). */
export const THEME_TINTS: Record<number, TintColor> = {
  0: { rgb: [120, 90, 220], alpha: 0.22 },
  1: { rgb: [220, 160, 60], alpha: 0.2 },
  2: { rgb: [40, 140, 200], alpha: 0.22 },
  3: { rgb: [72, 202, 228], alpha: 0.2 },
};

/** Plate tint that follows the breath phase (inhale, hold, exhale, hold). */
export const CHAKRA_TINTS: Record<number, TintColor> = {
  0: { rgb: [34, 211, 238], alpha: 0.18 },
  1: { rgb: [168, 85, 247], alpha: 0.18 },
  2: { rgb: [251, 146, 60], alpha: 0.18 },
  3: { rgb: [139, 92, 246], alpha: 0.18 },
};

export const tintCss = ({ rgb, alpha }: TintColor): string =>
  `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha.toFixed(2)})`;

export const themeTint = (theme: number): TintColor => THEME_TINTS[theme] ?? THEME_TINTS[0];
export const chakraTint = (chakraPhase: number): TintColor => CHAKRA_TINTS[chakraPhase] ?? CHAKRA_TINTS[0];

const toRgb = (rgb: readonly [number, number, number]): Rgb => [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255];

/**
 * CSS `radial-gradient(ellipse at X Y, c, transparent stop)` with the default
 * `farthest-corner` size, as a uv ellipse: the farthest-side radii scaled by
 * √2 (through the corner, same aspect), then by the stop.
 */
function radialReach(cx: number, cy: number, stop: number): MediaTint['shape'] {
  const sideX = Math.max(cx, 1 - cx);
  const sideY = Math.max(cy, 1 - cy);
  return { kind: 'radial', cx, cy, rx: sideX * Math.SQRT2 * stop, ry: sideY * Math.SQRT2 * stop };
}

/** The tint washes EnvironmentBackground draws over a plate, in GPU terms. */
export function plateTints(
  env: Pick<Environment, 'tintByTheme' | 'tintByChakra'>,
  theme: number,
  chakraPhase: number,
): MediaTint[] {
  const themeColor = themeTint(theme);
  const chakraColor = chakraTint(chakraPhase);
  if (env.tintByTheme && env.tintByChakra) {
    // linear-gradient(160deg, theme, transparent 55%, chakra)
    return [
      { rgb: toRgb(themeColor.rgb), alpha: themeColor.alpha, shape: { kind: 'linear', angleDeg: 160, from: 0, to: 0.55 } },
      { rgb: toRgb(chakraColor.rgb), alpha: chakraColor.alpha, shape: { kind: 'linear', angleDeg: 160, from: 1, to: 0.55 } },
    ];
  }
  if (env.tintByTheme) {
    // radial-gradient(ellipse at 50% 30%, theme, transparent 70%)
    return [{ rgb: toRgb(themeColor.rgb), alpha: themeColor.alpha, shape: radialReach(0.5, 0.3, 0.7) }];
  }
  if (env.tintByChakra) {
    // radial-gradient(ellipse at 50% 60%, chakra, transparent 65%)
    return [{ rgb: toRgb(chakraColor.rgb), alpha: chakraColor.alpha, shape: radialReach(0.5, 0.6, 0.65) }];
  }
  return [];
}

/** Tailwind `blur-md` (v4: 12px) / `saturate-75` on the DOM underlay. */
export const UNDERLAY_BLUR_CSS_PX = 12;
export const UNDERLAY_SATURATION = 0.75;

/**
 * Whether this engine can import `HTMLVideoElement` frames into WebGPU at
 * all. Feature-detected on the prototype so it is known before a device
 * exists; the backend confirms it per device in its report.
 */
export function engineSupportsExternalTexture(): boolean {
  return (
    typeof GPUDevice !== 'undefined' &&
    typeof (GPUDevice.prototype as Partial<GPUDevice>).importExternalTexture === 'function'
  );
}

export type PlateKind = 'none' | 'image' | 'css-only';

export function plateKind(env: Pick<Environment, 'id' | 'imageSrc' | 'gradientCss'> | undefined, plateOpacity: number): PlateKind {
  if (!env || env.id === 'none' || plateOpacity <= 0.01) return 'none';
  return env.imageSrc ? 'image' : env.gradientCss ? 'css-only' : 'none';
}

export interface MediaOwnershipInput {
  /** Backend this page is rendering with; `null` while hydrating. */
  rendererMode: RendererMode | null;
  /** What the WebGPU backend last reported; `null` = no WebGPU backend is running. */
  report: MediaCompositorReport | null;
  plate: PlateKind;
  /** The mix put the instructor in the underlay layout. */
  underlayWanted: boolean;
}

export interface MediaOwnershipResult {
  /** The GPU should be asked to draw these layers. */
  request: { plate: boolean; video: boolean };
  /** Which layer actually draws each one this frame (CSS/DOM until the GPU reports it on screen). */
  ownership: MediaOwnership;
  /** Blend for the scene canvas: `normal` once the GPU draws the whole backdrop itself. */
  sceneBlend: VisualMix['sceneBlend'] | null;
}

const ALL_DOM: MediaOwnershipResult = {
  request: { plate: false, video: false },
  ownership: { plate: 'css', video: 'dom' },
  sceneBlend: null,
};

export function resolveMediaOwnership(input: MediaOwnershipInput): MediaOwnershipResult {
  const { report, plate, underlayWanted } = input;
  const plateWanted = plate === 'image';
  if (input.rendererMode !== 'webgpu' || !report || report.status === 'unavailable') return ALL_DOM;
  if (!plateWanted && !underlayWanted) return ALL_DOM;
  // A gradient plate stays CSS, and so does everything with it (see above).
  if (plate === 'css-only') return ALL_DOM;
  if (underlayWanted && !report.externalTexture) return ALL_DOM;

  const ready = report.status === 'ready';
  // Sticky per compositor: once a plate is up, environment changes cross-fade on the GPU.
  const plateOnGpu = plateWanted && ready && report.plateId !== null;
  // 'shed' = the governor turned the sample pass off: the DOM underlay must not come back for it.
  const videoOnGpu = underlayWanted && ready && (report.video === 'sampling' || report.video === 'shed');
  const allOnGpu = (!plateWanted || plateOnGpu) && (!underlayWanted || videoOnGpu);
  return {
    request: { plate: plateWanted, video: underlayWanted },
    ownership: { plate: plateOnGpu ? 'gpu' : 'css', video: videoOnGpu ? 'gpu' : 'dom' },
    sceneBlend: allOnGpu ? 'normal' : null,
  };
}

export interface MediaRequestInput {
  env: Environment | undefined;
  mix: Pick<VisualMix, 'plateOpacity' | 'plateGrade' | 'kenBurns' | 'video'>;
  theme: number;
  chakraPhase: number;
  gpuComputeEnabled: boolean;
  request: MediaOwnershipResult['request'];
}

export function buildUnderlayRequest(mix: Pick<VisualMix, 'video'>): MediaVideoRequest {
  return {
    opacity: mix.video.underlayOpacity,
    brightness: mix.video.brightness,
    saturation: UNDERLAY_SATURATION,
    blurCssPx: UNDERLAY_BLUR_CSS_PX,
    shade: 1,
  };
}

/** The per-frame request the WebGPU backend reads; null = nothing for the GPU to draw. */
export function buildMediaRequest(input: MediaRequestInput): MediaRequest | null {
  const { env, mix, request } = input;
  const plate =
    request.plate && env?.imageSrc
      ? {
          id: env.id,
          imageSrc: env.imageSrc,
          opacity: mix.plateOpacity,
          blendMode: env.blendMode,
          kenBurns: Boolean(env.kenBurns) && mix.kenBurns,
          tints: plateTints(env, input.theme, input.chakraPhase),
          grade: {
            rgb: toRgb(THEME_GRADE_RGB[input.theme] ?? THEME_GRADE_RGB[0]),
            alpha: mix.plateGrade.alpha,
          },
          ...(env.averageLuminance !== undefined ? { averageLuminance: env.averageLuminance } : {}),
        }
      : null;
  const video = request.video ? buildUnderlayRequest(mix) : null;
  if (!plate && !video) return null;
  return { plate, video, gpuComputeEnabled: input.gpuComputeEnabled };
}
