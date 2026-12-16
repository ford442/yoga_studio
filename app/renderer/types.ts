import type { UniformValues } from '../lib/shaderContract';
import type { MediaRequest } from '../types/media';
import type { PerformanceMode, RendererBackendDiagnostics, RendererMode } from '../types/renderer';
import type { FrameGovernor } from './frameGovernor';

export type { RendererMode };

/** Animated uniform values a backend reads every frame; `time`/`resolution` are always backend-computed. */
export type AnimatedUniformValues = Omit<UniformValues, 'time' | 'resolution'>;

/** Everything a backend needs to boot and run its render loop. */
export interface RendererBackendContext {
  canvas: HTMLCanvasElement;
  container: HTMLElement;
  shaderPath: string;
  vertexEntry: string;
  fragmentEntry: string;
  performanceMode: PerformanceMode;
  /** Called on every resize/frame to read the current DPR cap (includes governor scale). */
  getMaxDevicePixelRatio: () => number;
  /** Pulls the latest animated prop values without re-triggering React effects. */
  getUniformSnapshot: () => AnimatedUniformValues;
  getTimeScale: () => number;
  /** Adaptive quality controller shared across backends. */
  governor: FrameGovernor;
  /** When false, skip GPU work (e.g. completion overlay covering the canvas). */
  shouldRender: () => boolean;
  /**
   * GPU media compositor (#110, WebGPU only): the plate / instructor underlay
   * React wants drawn behind the scene this frame; null or absent = none.
   */
  getMediaRequest?: () => MediaRequest | null;
  /** The instructor `<video>` to sample (React still owns decode and sync). */
  getMediaVideo?: () => HTMLVideoElement | null;
  /** Fired when the governor tier changes so React can persist / report diagnostics. */
  onGovernorChange?: () => void;
  /** Publishes backend-specific adapter, compiler, and recovery details. */
  onBackendDiagnostics?: (diagnostics: RendererBackendDiagnostics) => void;
  /**
   * Backend hit an unrecoverable error (device lost, context lost, init
   * failure). The caller decides whether/how to fall back.
   */
  onFatalError: (reason: string, error?: unknown) => void;
}

/** A renderer backend owns one GPU API's pipeline, render loop, and cleanup. */
export interface RendererBackend {
  readonly mode: RendererMode;
  start(ctx: RendererBackendContext): Promise<void> | void;
  stop(): void;
}

export type GLUniforms = Record<string, WebGLUniformLocation | null>;

/**
 * One layer of the practice-screen compositor, described rather than owned:
 * CSS/video layers are React components, GPU layers are `FramePass`es. Built
 * by `describeLayers()` in app/lib/visualComposition.ts.
 */
export interface VisualLayer {
  id: 'plate' | 'instructor' | 'scene' | 'overlay' | 'post' | 'wash' | 'bursts';
  kind: 'css' | 'video' | 'gpu';
  /** CSS custom property in globals.css holding this layer's z-index. */
  zIndexVar: `--layer-${string}`;
  opacity: number;
  blendMode: 'normal' | 'screen';
  /** False when lighter visuals, the governor or settings have switched it off. */
  enabled: boolean;
  /** Last measured GPU time (ms) for GPU layers with `timestamp-query`; null otherwise. */
  gpuMs: number | null;
}
