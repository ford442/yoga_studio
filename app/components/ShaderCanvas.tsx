'use client';

import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { probeCapabilities, mountRenderer, pickInitialMode } from '../renderer/selectBackend';
import { resolveFieldCeiling, resolveMaxDpr, resolveQualityPreset } from '../renderer/quality';
import {
  createFrameGovernor,
  parseGovernorTier,
  type FrameGovernor,
  type GovernorSnapshot,
  type FieldTier,
  type GovernorTierInput,
} from '../renderer/frameGovernor';
import { getChoresStatus, setChoresPaused } from '../lib/gpuChores';
import type { AnimatedUniformValues } from '../renderer/types';
import type { MediaCompositorReport, MediaRequest } from '../types/media';
import {
  type BreathFieldMode,
  type BreathFieldStatus,
  type GpuFailureStage,
  type RendererMode,
  type RendererDiagnosticsState,
  type GovernorPersistedTier,
  type PerformanceMode,
  type RendererBackendDiagnostics,
} from '../types/renderer';

interface ShaderCanvasProps {
  breathPhase: number;
  intensity?: number;
  chakraPhase?: number;
  phaseProgress?: number;
  theme?: number;
  mandalaStyle?: number;
  figurePose?: number; // 0=lotus, 1=tadasana, 2=tai-chi, 3=heart-open, 4=chinmudra, 5=warrior, 6=tree
  mouse?: { x: number; y: number };
  mouseStrength?: number;
  timeScale?: number;
  strengthLevel?: number; // 0.0=light, 1.0=regular, 2.0=strong
  chakraFocus?: number; // -1=none, 0..6=root..crown
  geometryDensity?: number; // 0.0=sparse, 1.0=default, 3.0=rich
  interference?: number; // 0.0=still, 1.0=strong moire/interference
  qualityPreset?: number; // 0=mobile, 1=high, undefined=auto-detect
  maxDevicePixelRatio?: number; // caps render resolution while preserving CSS size
  overlayEnabled?: boolean; // geometry overlay pass, drawn by the active backend on its own canvas
  /** WebGPU breath field (GPU particles, optional HDR + bloom). Ignored by WebGL2/static. */
  breathField?: BreathFieldMode;
  effectivePerformanceMode: PerformanceMode;
  className?: string;
  shaderPath?: string;
  vertexEntry?: string;
  fragmentEntry?: string;
  reducedMotion?: boolean;
  /** Skip GPU work while the completion overlay covers the canvas. */
  pauseRendering?: boolean;
  /** Seed / persist adaptive quality tier across sessions. */
  persistedGovernorTier?: GovernorPersistedTier;
  onGovernorTierChange?: (tier: GovernorPersistedTier) => void;
  onDiagnostics?: (state: RendererDiagnosticsState) => void;
  /**
   * GPU media compositor (#110, WebGPU only): plate / instructor underlay to
   * draw behind the scene. Read every frame through a ref, never a remount.
   */
  mediaRequest?: MediaRequest | null;
  /** The instructor `<video>` to sample this frame (React keeps decode + sync). */
  getMediaVideo?: () => HTMLVideoElement | null;
  /** The WebGPU backend's compositor report; null whenever no WebGPU backend is running. */
  onMediaReport?: (report: MediaCompositorReport | null) => void;
}

type ShaderPropsRef = Required<
  Pick<
    ShaderCanvasProps,
    | 'breathPhase'
    | 'intensity'
    | 'chakraPhase'
    | 'phaseProgress'
    | 'theme'
    | 'mandalaStyle'
    | 'figurePose'
    | 'mouse'
    | 'mouseStrength'
    | 'timeScale'
    | 'strengthLevel'
    | 'chakraFocus'
    | 'geometryDensity'
    | 'interference'
    | 'qualityPreset'
  >
>;

const capabilities = probeCapabilities();

// The static export is prerendered where no GPU can be probed, so hydration
// must start from the server's answer ('static') and switch to the probed
// mode right after. Reading it via `useState` instead left the server's
// `data-renderer` etc. attributes stale, since React doesn't patch attribute
// mismatches on hydration.
const subscribeNever = () => () => {};
const getProbedMode = (): RendererMode => pickInitialMode(capabilities);
const getServerMode = (): RendererMode => 'static';
const getHydrating = () => false;
const getServerHydrating = () => true;

const toBaseTier = (
  qualityPreset: number,
  overlayEnabled: boolean,
  field: FieldTier,
  videoSampleEnabled: boolean,
): GovernorTierInput => ({
  resolutionScale: 1,
  qualityPreset: qualityPreset >= 0.5 ? 1 : 0,
  overlayEnabled,
  ...field,
  // Only a sampled underlay gives the governor a video pass to shed.
  videoSampleEnabled,
});

/** Thin React shell around the renderer backends: owns refs, prop plumbing, and diagnostics reporting. */
const ShaderCanvas: React.FC<ShaderCanvasProps> = ({
  breathPhase,
  intensity = 1.0,
  chakraPhase = 0,
  phaseProgress = 0,
  theme = 0,
  mandalaStyle = 0,
  figurePose = 0,
  mouse = { x: -2, y: -2 },
  mouseStrength = 0,
  timeScale = 1.0,
  strengthLevel = 1.0,
  chakraFocus = -1,
  geometryDensity = 1.0,
  interference = 0.5,
  qualityPreset,
  maxDevicePixelRatio,
  overlayEnabled = true,
  breathField = 'off',
  effectivePerformanceMode,
  className = '',
  shaderPath = 'sacred-lotus-final.wgsl',
  vertexEntry = 'vs',
  fragmentEntry = 'main',
  reducedMotion = false,
  pauseRendering = false,
  persistedGovernorTier,
  onGovernorTierChange,
  onDiagnostics,
  mediaRequest = null,
  getMediaVideo,
  onMediaReport,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const probedMode = useSyncExternalStore(subscribeNever, getProbedMode, getServerMode);
  const hydrating = useSyncExternalStore(subscribeNever, getHydrating, getServerHydrating);
  const [fallbackMode, setFallbackMode] = useState<RendererMode | null>(null);
  const rendererMode = fallbackMode ?? probedMode;
  const [fallbackReason, setFallbackReason] = useState<string | undefined>(undefined);
  const [gpuFailureStage, setGpuFailureStage] = useState<GpuFailureStage | undefined>(undefined);
  const [governorSnap, setGovernorSnap] = useState<GovernorSnapshot>(() => ({
    resolutionScale: 1,
    qualityPreset: 1,
    overlayEnabled: true,
    p75FrameMs: null,
    p75GpuMs: null,
    gpuPassBreakdown: null,
    particleLevel: 0,
    bloomLevels: 0,
    hdrEnabled: false,
    videoSampleEnabled: false,
    lastChoreMs: null,
    bound: null,
    choresPaused: false,
    instructorVideoEnabled: true,
    stepDownCount: 0,
    paused: false,
  }));

  // Reduce motion: lower quality, cap DPR, and disable the overlay.
  const effectiveQualityPreset = reducedMotion ? 0 : resolveQualityPreset(qualityPreset);
  const effectiveMaxDpr = reducedMotion
    ? Math.min(maxDevicePixelRatio ?? 1.5, 1.5)
    : maxDevicePixelRatio;
  const effectiveOverlayEnabled = reducedMotion ? false : overlayEnabled;
  const resolvedMaxDpr = resolveMaxDpr(effectiveQualityPreset, effectiveMaxDpr);
  const [fieldStatus, setFieldStatus] = useState<{ status: BreathFieldStatus; reason?: string }>({ status: 'off' });
  const fieldCeiling = resolveFieldCeiling({
    mode: breathField,
    rendererMode,
    qualityPreset: effectiveQualityPreset,
    reducedMotion: Boolean(reducedMotion),
    performanceMode: effectivePerformanceMode,
    unavailable: fieldStatus.status === 'unavailable',
  });
  const { particleLevel: fieldParticles, bloomLevels: fieldBloom, hdrEnabled: fieldHdr } = fieldCeiling;
  const mediaVideoWanted = rendererMode === 'webgpu' && Boolean(mediaRequest?.video);

  // The backend reads these every frame; layout effects so a frame never sees a stale request.
  const mediaRequestRef = useRef(mediaRequest);
  const getMediaVideoRef = useRef(getMediaVideo);
  const onMediaReportRef = useRef(onMediaReport);
  useLayoutEffect(() => {
    mediaRequestRef.current = mediaRequest;
    getMediaVideoRef.current = getMediaVideo;
    onMediaReportRef.current = onMediaReport;
  }, [mediaRequest, getMediaVideo, onMediaReport]);

  const pauseRef = useRef(pauseRendering);
  const onGovernorTiersChangeRef = useRef(onGovernorTierChange);
  const onDiagnosticsRef = useRef(onDiagnostics);
  const backendDiagnosticsRef = useRef<RendererBackendDiagnostics>({
    compilationMessages: [],
    recoveryStatus: 'idle',
  });
  const diagMetaRef = useRef({
    rendererMode,
    fallbackReason,
    shaderPath,
    effectiveQualityPreset,
    resolvedMaxDpr,
    effectiveOverlayEnabled,
    reducedMotion: Boolean(reducedMotion),
    pauseRendering,
    fieldStatus,
  });
  const governorRef = useRef<FrameGovernor | null>(null);
  const publishDiagnosticsRef = useRef<() => void>(() => {});
  if (governorRef.current == null) {
    governorRef.current = createFrameGovernor({
      base: toBaseTier(effectiveQualityPreset, effectiveOverlayEnabled, fieldCeiling, mediaVideoWanted),
      initial: parseGovernorTier(persistedGovernorTier),
    });
  }

  useEffect(() => {
    pauseRef.current = pauseRendering;
  }, [pauseRendering]);

  useEffect(() => {
    onGovernorTiersChangeRef.current = onGovernorTierChange;
  }, [onGovernorTierChange]);

  useEffect(() => {
    onDiagnosticsRef.current = onDiagnostics;
  }, [onDiagnostics]);

  useEffect(() => {
    diagMetaRef.current = {
      rendererMode,
      fallbackReason,
      shaderPath,
      effectiveQualityPreset,
      resolvedMaxDpr,
      effectiveOverlayEnabled,
      reducedMotion: Boolean(reducedMotion),
      pauseRendering,
      fieldStatus,
    };
  }, [
    rendererMode,
    fallbackReason,
    shaderPath,
    effectiveQualityPreset,
    resolvedMaxDpr,
    effectiveOverlayEnabled,
    reducedMotion,
    pauseRendering,
    fieldStatus,
  ]);

  // Keep the governor ceiling in sync with technique / performance-mode props.
  useEffect(() => {
    governorRef.current?.setBase(toBaseTier(effectiveQualityPreset, effectiveOverlayEnabled, {
      particleLevel: fieldParticles,
      bloomLevels: fieldBloom,
      hdrEnabled: fieldHdr,
    }, mediaVideoWanted));
  }, [effectiveQualityPreset, effectiveOverlayEnabled, fieldParticles, fieldBloom, fieldHdr, mediaVideoWanted]);

  // Publish diagnostics + data-attribute snapshot on an interval (external timer callback).
  useEffect(() => {
    const publish = () => {
      const governor = governorRef.current;
      const chores = getChoresStatus();
      // gpu-chores already time themselves; the governor never read those
      // breadcrumbs before, so CPU-bound frames looked like shader cost.
      if (chores.lastDurationMs != null) governor?.noteChore(chores.lastDurationMs);
      const snap = governor?.getSnapshot();
      if (!snap) return;
      setChoresPaused(snap.choresPaused);
      setGovernorSnap(snap);
      const meta = diagMetaRef.current;
      onDiagnosticsRef.current?.({
        mode: meta.rendererMode,
        fallbackReason: meta.fallbackReason,
        activeShader: meta.shaderPath,
        qualityPreset: Math.min(meta.effectiveQualityPreset, snap.qualityPreset),
        maxDevicePixelRatio: meta.resolvedMaxDpr * snap.resolutionScale,
        overlayEnabled: snap.overlayEnabled && meta.effectiveOverlayEnabled,
        reducedMotion: meta.reducedMotion,
        batterySaver: false,
        resolutionScale: snap.resolutionScale,
        frameTimeP75Ms: snap.p75FrameMs,
        gpuPassP75Ms: snap.p75GpuMs,
        gpuPassBreakdown: snap.gpuPassBreakdown,
        breathField: {
          status: meta.fieldStatus.status,
          particleLevel: snap.particleLevel,
          bloomLevels: snap.bloomLevels,
          hdrEnabled: snap.hdrEnabled,
          ...(meta.fieldStatus.reason ? { reason: meta.fieldStatus.reason } : {}),
        },
        choreLastMs: snap.lastChoreMs,
        gpuTimestamps: backendDiagnosticsRef.current.gpuTimestamps ?? 'unsupported',
        governorBound: snap.bound,
        choresPaused: snap.choresPaused,
        instructorVideoEnabled: snap.instructorVideoEnabled,
        governorStepDowns: snap.stepDownCount,
        governorPaused: snap.paused || meta.pauseRendering,
        adapterInfo: backendDiagnosticsRef.current.adapterInfo,
        enabledFeatures: backendDiagnosticsRef.current.enabledFeatures,
        canvasConfig: backendDiagnosticsRef.current.canvasConfig,
        compilationMessages: backendDiagnosticsRef.current.compilationMessages ?? [],
        recoveryStatus: backendDiagnosticsRef.current.recoveryStatus ?? 'idle',
        gpuFailureStage: backendDiagnosticsRef.current.gpuFailureStage,
        gpuFailureReason: backendDiagnosticsRef.current.gpuFailureReason,
        webgpuProbe: backendDiagnosticsRef.current.webgpuProbe,
        chores,
        ...(meta.rendererMode === 'webgpu' && backendDiagnosticsRef.current.media
          ? { media: backendDiagnosticsRef.current.media }
          : {}),
        videoSampleEnabled: snap.videoSampleEnabled,
      });
    };

    const id = window.setInterval(publish, 500);
    publishDiagnosticsRef.current = publish;
    return () => window.clearInterval(id);
  }, []);

  // Mutable refs for animated values so the graphics backend only initializes once.
  const propsRef = useRef<ShaderPropsRef>({
    breathPhase,
    intensity,
    chakraPhase,
    phaseProgress,
    theme,
    mandalaStyle,
    figurePose,
    mouse,
    mouseStrength,
    timeScale,
    strengthLevel,
    chakraFocus,
    geometryDensity,
    interference,
    qualityPreset: effectiveQualityPreset,
  });

  useEffect(() => {
    propsRef.current = {
      breathPhase,
      intensity,
      chakraPhase,
      phaseProgress,
      theme,
      mandalaStyle,
      figurePose,
      mouse,
      mouseStrength,
      timeScale,
      strengthLevel,
      chakraFocus,
      geometryDensity,
      interference,
      qualityPreset: effectiveQualityPreset,
    };
  }, [breathPhase, intensity, chakraPhase, phaseProgress, theme, mandalaStyle, figurePose, mouse, mouseStrength, timeScale, strengthLevel, chakraFocus, geometryDensity, interference, effectiveQualityPreset]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    const governor = governorRef.current;
    // Wait out the hydration pass, which still carries the server's 'static'.
    if (hydrating || !canvas || !container || !governor) return;

    const getUniformSnapshot = (): AnimatedUniformValues => {
      const base = propsRef.current;
      const snap = governor.getSnapshot();
      return {
        ...base,
        qualityPreset: Math.min(base.qualityPreset, snap.qualityPreset),
      };
    };

    const unmount = mountRenderer({
      mode: rendererMode,
      caps: capabilities,
      canvas,
      container,
      shaderPath,
      vertexEntry,
      fragmentEntry,
      performanceMode: effectivePerformanceMode,
      governor,
      shouldRender: () => !pauseRef.current,
      getMaxDevicePixelRatio: () =>
        resolveMaxDpr(propsRef.current.qualityPreset, effectiveMaxDpr) * governor.getSnapshot().resolutionScale,
      getUniformSnapshot,
      getTimeScale: () => propsRef.current.timeScale,
      getMediaRequest: () => mediaRequestRef.current ?? null,
      getMediaVideo: () => getMediaVideoRef.current?.() ?? null,
      onGovernorChange: () => {
        const snap = governor.getSnapshot();
        onGovernorTiersChangeRef.current?.({
          resolutionScale: snap.resolutionScale,
          qualityPreset: snap.qualityPreset,
          overlayEnabled: snap.overlayEnabled,
          particleLevel: snap.particleLevel,
          bloomLevels: snap.bloomLevels,
          hdrEnabled: snap.hdrEnabled,
          videoSampleEnabled: snap.videoSampleEnabled,
        });
        setGovernorSnap(snap);
      },
      onBackendDiagnostics: (next) => {
        backendDiagnosticsRef.current = {
          ...backendDiagnosticsRef.current,
          ...next,
        };
        if ('gpuFailureStage' in next) setGpuFailureStage(next.gpuFailureStage);
        if (next.breathFieldStatus) {
          const status = next.breathFieldStatus;
          const reason = next.breathFieldReason;
          setFieldStatus((prev) => (prev.status === status && prev.reason === reason ? prev : { status, reason }));
        }
        if ('media' in next) onMediaReportRef.current?.(next.media ?? null);
        if (next.gpuFailureStage || next.webgpuProbe) publishDiagnosticsRef.current();
      },
      onFallback: (nextMode, reason) => {
        setFallbackReason(reason);
        setFallbackMode(nextMode);
      },
    });

    // Only the WebGPU backend composites media; any other backend leaves the
    // plate and underlay to the DOM.
    if (rendererMode !== 'webgpu') onMediaReportRef.current?.(null);

    // The overlay toggles through the governor's base tier (see `setBase` above),
    // so turning it on/off never remounts the renderer.
    return () => {
      unmount();
      // The backend's last word was 'off'; with no backend at all the DOM owns everything.
      backendDiagnosticsRef.current = { ...backendDiagnosticsRef.current, media: undefined };
      onMediaReportRef.current?.(null);
    };
  }, [hydrating, shaderPath, vertexEntry, fragmentEntry, rendererMode, effectiveMaxDpr, effectivePerformanceMode]);

  return (
    <div
      ref={containerRef}
      className={`absolute inset-0 w-full h-full ${className}`}
      // Absent in the prerendered HTML: the server can't know which backend will run,
      // nor the viewport/DPR/device heuristics behind quality and the DPR cap.
      data-renderer={hydrating ? undefined : rendererMode}
      data-shader={shaderPath}
      data-fallback-reason={fallbackReason ?? ''}
      data-gpu-failure-stage={gpuFailureStage ?? ''}
      data-quality={hydrating ? undefined : Math.min(effectiveQualityPreset, governorSnap.qualityPreset)}
      data-dpr-cap={hydrating ? undefined : resolvedMaxDpr}
      data-resolution-scale={governorSnap.resolutionScale}
      data-overlay={governorSnap.overlayEnabled && effectiveOverlayEnabled}
      data-breath-field={hydrating ? undefined : `${fieldStatus.status}:p${governorSnap.particleLevel}:b${governorSnap.bloomLevels}:${governorSnap.hdrEnabled ? 'hdr' : 'sdr'}`}
      data-reduced-motion={Boolean(reducedMotion)}
    >
      <canvas
        key={rendererMode}
        ref={canvasRef}
        className="absolute inset-0 w-full h-full"
        style={{ display: 'block' }}
      />
    </div>
  );
};

export default ShaderCanvas;
