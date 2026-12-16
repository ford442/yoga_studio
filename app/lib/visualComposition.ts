/**
 * Visual composition: one pure function that decides how the practice
 * screen's layers sit together (photo plate → instructor underlay → scene
 * canvas → wash → particle bursts → UI). See docs/visual-composition.md.
 *
 * Everything here is cheap and deterministic so it can run on every render;
 * the layers animate between results with CSS opacity transitions.
 */

import type { InstructorLayout, InstructorPipSize } from '../types/instructorVideo';
import type { BreathFieldMode } from '../types/renderer';
import type { VisualLayer } from '../renderer/types';
import type { MediaOwnership } from '../types/media';

export interface CompositionTechnique {
  strengthLevel?: number;
  geometryDensity?: number;
  interference?: number;
  shaderPath?: string;
  theme: number;
}

export interface CompositionPlate {
  /** Mean Rec.709 luminance, 0..1 (measured or baked). */
  luminance: number;
  /** Baked colour temperature, -1 (cool/blue) .. +1 (warm/amber). */
  warmth: number;
  /** Per-plate opacity ceiling from `app/data/environments.ts`. */
  maxOpacity: number;
}

export interface CompositionInput {
  technique: CompositionTechnique;
  breathField: BreathFieldMode;
  /** `null` = no photo plate (Cosmic Void). */
  plate: CompositionPlate | null;
  /** Settings "lighter visuals", OS reduced motion or battery saver. */
  lighterVisuals: boolean;
  /** Viewport is phone-sized (`max-width: 640px`). */
  smallScreen: boolean;
  instructor: {
    enabled: boolean;
    layout: InstructorLayout;
    pipSize: InstructorPipSize;
  };
  /** Frame governor's CPU-relief verdict: false = stop decoding video. */
  governorAllowsVideo: boolean;
  /**
   * Shared breath state from `useSession()`: 0..1 intensity (see
   * `computeIntensity`). Omitted = resting (0.3), used when idle/prerendering.
   */
  breathIntensity?: number;
}

export interface VisualMix {
  /** 0..1 how busy the scene shader is for this technique. */
  complexity: number;
  /** 0..1 how hard the supporting layers back off (smoothstep of complexity). */
  pressure: number;
  /** 0..1 breath energy the supporting layers follow (0 while lighter visuals is on). */
  breathLift: number;
  /** Final photo-plate opacity; 0 hides (and unmounts) the plate. */
  plateOpacity: number;
  /** Colour-grade overlay that pulls the plate toward the theme's temperature. */
  plateGrade: { color: string; alpha: number };
  /** Blend for the scene canvas: `screen` only when something sits behind it. */
  sceneBlend: 'screen' | 'normal';
  /** Edge darkness of the vignette wash over the scene, 0..1. */
  washOpacity: number;
  /** Darkness of the soft scrim right behind the phase label/countdown, 0..1. */
  focusScrim: number;
  /** Instructor video: `off` unmounts it (no decode). */
  video: {
    mode: 'off' | InstructorLayout;
    pipSize: InstructorPipSize;
    underlayOpacity: number;
    /** CSS brightness() for the figure, following the breath. */
    brightness: number;
  };
  particleBursts: boolean;
  kenBurns: boolean;
}

/** Theme base hues (match the plate tints in EnvironmentBackground). */
export const THEME_GRADE_RGB: Record<number, readonly [number, number, number]> = {
  0: [120, 90, 220], // Cosmic violet
  1: [220, 160, 60], // Golden
  2: [40, 140, 200], // Ocean
  3: [72, 202, 228], // Aqua
};

/** Same warm/cool measure used for the plates: (r - b) / max(r, g, b). */
export const warmthOf = ([r, g, b]: readonly [number, number, number]): number =>
  (r - b) / Math.max(1e-6, r, g, b);

/** Plate luminance the plate is scaled toward so a screen-blended scene keeps its contrast. */
export const TARGET_PLATE_LUMA = 0.12;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const norm = (v: number, lo: number, hi: number) => clamp01((v - lo) / (hi - lo));
const smoothstep = (lo: number, hi: number, v: number) => {
  const t = norm(v, lo, hi);
  return t * t * (3 - 2 * t);
};

const SHADER_WEIGHT: Array<[RegExp, number]> = [
  [/sacred-ultra/, 0.15],
  [/sacred-lotus/, 0.12], // ribbons
  [/sacred-monk/, 0.05],
];

/** 0..1: dense mandala + strong strength + interference + field layers. */
export function sceneComplexity(technique: CompositionTechnique, breathField: BreathFieldMode): number {
  const density = norm(technique.geometryDensity ?? 1, 0.85, 1.6);
  const strength = norm(technique.strengthLevel ?? 1, 0.8, 2);
  const interference = norm(technique.interference ?? 0.5, 0.3, 0.7);
  const shader = SHADER_WEIGHT.find(([re]) => re.test(technique.shaderPath ?? ''))?.[1] ?? 0;
  const field = breathField === 'hdr' ? 0.2 : breathField === 'particles' ? 0.1 : 0;
  return clamp01(0.35 * density + 0.25 * strength + 0.15 * interference + shader + field);
}

export function composeVisualMix(input: CompositionInput): VisualMix {
  const { technique, plate, lighterVisuals, smallScreen, instructor } = input;
  const complexity = sceneComplexity(technique, input.breathField);
  // Lighter visuals freezes the breath modulation (no pulsing layers).
  const breathLift = lighterVisuals ? 0 : clamp01(input.breathIntensity ?? 0.3);
  const pressure = smoothstep(0.3, 0.8, complexity);

  // --- Photo plate ---------------------------------------------------------
  const themeRgb = THEME_GRADE_RGB[technique.theme] ?? THEME_GRADE_RGB[0];
  let plateOpacity = 0;
  let gradeAlpha = 0;
  if (plate && !lighterVisuals) {
    // Bright plates are scaled down so the screen-blended neon still reads.
    const lumaFactor = Math.min(1, Math.max(0.15, TARGET_PLATE_LUMA / Math.max(plate.luminance, 1e-3)));
    // A warm plate under a cool theme (or vice versa) recedes a little and
    // is graded toward the theme's temperature.
    const clash = clamp01(Math.abs(plate.warmth - warmthOf(themeRgb)) / 2);
    gradeAlpha = 0.28 * clash;
    plateOpacity =
      plate.maxOpacity *
      lumaFactor *
      (1 - 0.45 * pressure) *
      (1 - 0.25 * clash) *
      (smallScreen ? 0.8 : 1) *
      // The plate breathes with the scene: a quiet room on the exhale.
      (0.85 + 0.15 * breathLift);
  }

  // --- Instructor video ----------------------------------------------------
  let videoMode: VisualMix['video']['mode'] = 'off';
  if (instructor.enabled && input.governorAllowsVideo) {
    // Full-screen blurred video is the most expensive layer and the most
    // motion: phones and lighter visuals get the PiP instead.
    videoMode = instructor.layout === 'underlay' && (lighterVisuals || smallScreen) ? 'pip' : instructor.layout;
  }
  const pipSize: InstructorPipSize = smallScreen ? 'sm' : instructor.pipSize;
  // The underlay recedes on the inhale peak so it never competes with the scene.
  const underlayOpacity = videoMode === 'underlay' ? 0.22 * (1 - 0.5 * pressure) * (1 - 0.2 * breathLift) : 0;

  const hasBackdrop = plateOpacity > 0.01 || underlayOpacity > 0;
  const plateBrightness = plate && plateOpacity > 0 ? plate.luminance * plateOpacity : 0;

  return {
    complexity,
    pressure,
    breathLift,
    plateOpacity,
    plateGrade: { color: `rgb(${themeRgb.join(', ')})`, alpha: plateOpacity > 0 ? gradeAlpha : 0 },
    sceneBlend: hasBackdrop ? 'screen' : 'normal',
    washOpacity: 0.42 + 0.18 * pressure,
    focusScrim: clamp01(0.3 + 0.3 * pressure + 1.5 * plateBrightness),
    video: { mode: videoMode, pipSize, underlayOpacity, brightness: 0.9 + 0.18 * breathLift },
    particleBursts: !lighterVisuals,
    kenBurns: !lighterVisuals,
  };
}

/**
 * Layer graph for the practice screen, bottom to top (z-order follows
 * `--layer-*` in globals.css). With `media`, the plate / underlay the GPU
 * media compositor draws are GPU layers timed by their own passes.
 */
export function describeLayers(
  mix: VisualMix,
  governor: {
    overlayEnabled: boolean;
    bloomLevels: number;
    gpuPassBreakdown: Readonly<Record<string, number>> | null;
    /** The governor's media knob: false = the GPU underlay's sample pass is shed. */
    videoSampleEnabled?: boolean;
  },
  media: MediaOwnership = { plate: 'css', video: 'dom' },
): VisualLayer[] {
  const gpuUnderlay = media.video === 'gpu' && mix.video.mode === 'underlay';
  const gpu = governor.gpuPassBreakdown;
  // Labels are the FramePass labels (gpuTimestamps / passes / breathField).
  const gpuMs = (...labels: string[]) => {
    if (!gpu) return null;
    const hits = labels.filter((label) => label in gpu);
    return hits.length ? hits.reduce((sum, label) => sum + gpu[label], 0) : null;
  };
  return [
    media.plate === 'gpu'
      ? { id: 'plate', kind: 'gpu', zIndexVar: '--layer-scene', opacity: mix.plateOpacity, blendMode: 'normal', enabled: mix.plateOpacity > 0, gpuMs: gpuMs('backdrop') }
      : { id: 'plate', kind: 'css', zIndexVar: '--layer-plate', opacity: mix.plateOpacity, blendMode: 'normal', enabled: mix.plateOpacity > 0, gpuMs: null },
    {
      id: 'instructor',
      kind: gpuUnderlay ? 'gpu' : 'video',
      zIndexVar: mix.video.mode === 'pip' ? '--layer-pip' : gpuUnderlay ? '--layer-scene' : '--layer-video',
      opacity: mix.video.mode === 'underlay' ? mix.video.underlayOpacity : mix.video.mode === 'off' ? 0 : 1,
      blendMode: 'normal',
      enabled: mix.video.mode !== 'off' && !(gpuUnderlay && governor.videoSampleEnabled === false),
      gpuMs: gpuUnderlay ? gpuMs('video') : null,
    },
    {
      id: 'scene',
      kind: 'gpu',
      zIndexVar: '--layer-scene',
      opacity: 1,
      // Composited onto the GPU backdrop with the same screen blend the CSS used.
      blendMode: media.plate === 'gpu' || media.video === 'gpu' ? 'screen' : mix.sceneBlend,
      enabled: true,
      gpuMs: gpuMs('scene', 'field-sim', 'particles', 'composite'),
    },
    { id: 'overlay', kind: 'gpu', zIndexVar: '--layer-scene', opacity: 1, blendMode: 'screen', enabled: governor.overlayEnabled, gpuMs: gpuMs('overlay') },
    { id: 'post', kind: 'gpu', zIndexVar: '--layer-scene', opacity: 1, blendMode: 'normal', enabled: governor.bloomLevels > 0, gpuMs: gpuMs('bloom', 'tonemap') },
    { id: 'wash', kind: 'css', zIndexVar: '--layer-wash', opacity: mix.washOpacity, blendMode: 'normal', enabled: true, gpuMs: null },
    { id: 'bursts', kind: 'css', zIndexVar: '--layer-fx', opacity: 1, blendMode: 'normal', enabled: mix.particleBursts, gpuMs: null },
  ];
}
