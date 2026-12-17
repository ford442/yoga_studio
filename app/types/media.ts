import type { ChoresBackend } from '../lib/gpuChores/types';
import type { Environment, EnvironmentId } from './environment';

/** RGB in 0..1. */
export type Rgb = readonly [number, number, number];

/**
 * Where a tint wash reaches, in the terms of the CSS gradient it replaces.
 * `radial`: full at the centre, linear to 0 at the ellipse (uv units, y down).
 * `linear`: along a CSS `linear-gradient(<angleDeg>)` line, full at gradient
 * position `from`, 0 at `to` (0..1); resolved per frame for the canvas aspect.
 */
export type MediaTintShape =
  | { kind: 'radial'; cx: number; cy: number; rx: number; ry: number }
  | { kind: 'linear'; angleDeg: number; from: number; to: number };

/** One tint wash over the plate: colour, alpha, and its reach. */
export interface MediaTint {
  rgb: Rgb;
  alpha: number;
  shape: MediaTintShape;
}

/** What the page wants the GPU to draw as the environment plate this frame. */
export interface MediaPlateRequest {
  id: EnvironmentId;
  /** Landscape jpg master (`backgrounds/<id>-16x9.jpg`); crops and formats are derived. */
  imageSrc: string;
  /** Final plate opacity from `composeVisualMix` (already breath- and complexity-scaled). */
  opacity: number;
  /** Blend for the tint washes and the theme grade over the photo. */
  blendMode: Environment['blendMode'];
  kenBurns: boolean;
  /** Up to two washes (theme and/or chakra), mirroring EnvironmentBackground. */
  tints: readonly MediaTint[];
  /** Theme colour grade (`mix.plateGrade`). */
  grade: { rgb: Rgb; alpha: number };
  /** Baked mean luminance, used for the vignette until the histogram lands. */
  averageLuminance?: number;
}

/** The instructor underlay, when the GPU samples it instead of the DOM drawing it. */
export interface MediaVideoRequest {
  opacity: number;
  brightness: number;
  /** 0.75 = Tailwind `saturate-75`. */
  saturation: number;
  /** Blur radius in CSS pixels (scaled by the canvas DPR on the GPU). */
  blurCssPx: number;
  /** 0..1 strength of the dark radial the DOM underlay drew over itself. */
  shade: number;
}

/**
 * Read by the WebGPU backend every frame (via a ref, never a React effect):
 * which backdrop layers the GPU owns right now. `null` layers are drawn by
 * the DOM, or not at all.
 */
export interface MediaRequest {
  plate: MediaPlateRequest | null;
  video: MediaVideoRequest | null;
  /** Settings toggle behind `?no_gpu_compute`: off grades plates on WASM / JS. */
  gpuComputeEnabled: boolean;
}

export type MediaCompositorStatus = 'off' | 'building' | 'ready' | 'unavailable';

/** What the backend reports back about the compositor (diagnostics + ownership). */
export interface MediaCompositorReport {
  status: MediaCompositorStatus;
  /** Why the compositor could not be built, or the last plate error. */
  reason?: string;
  /** The device can `importExternalTexture` (the instructor can be sampled in-shader). */
  externalTexture: boolean;
  /** Plate texture currently on screen (null while loading / none). */
  plateId: EnvironmentId | null;
  /** Where the plate's LUT grade ran (gpu-chores tier) and the curve it applied. */
  grade?: { backend: ChoresBackend; reason: string; lift: number; ceiling: number };
  /** Instructor sampling this frame. */
  video: 'off' | 'waiting' | 'sampling' | 'shed';
}

export const MEDIA_REPORT_OFF: MediaCompositorReport = {
  status: 'off',
  externalTexture: false,
  plateId: null,
  video: 'off',
};

/** Which layer draws each backdrop: the GPU compositor, or the CSS/DOM layers. */
export interface MediaOwnership {
  plate: 'gpu' | 'css';
  video: 'gpu' | 'dom';
}
