'use client';

import React, { useRef, useState } from 'react';
import ShaderCanvas from '../../components/ShaderCanvas';
import { monotonicNow } from '../../lib/monotonicClock';
import { useRippleAudio } from '../../hooks/useRippleAudio';
import type { BreathFieldMode, PerformanceMode, RendererDiagnosticsState, GovernorPersistedTier } from '../../types/renderer';
import type { SessionMode } from '../../types/sessionMode';
import type { MediaCompositorReport, MediaOwnership, MediaRequest } from '../../types/media';

interface BreathCanvasProps {
  breathPhase: number;
  intensity: number;
  chakraPhase: number;
  phaseProgress: number;
  selectedMode: SessionMode;
  effectivePerformanceMode: PerformanceMode;
  reducedMotion: boolean;
  pauseRendering?: boolean;
  breathField?: BreathFieldMode;
  persistedGovernorTier?: GovernorPersistedTier;
  onGovernorTierChange?: (tier: GovernorPersistedTier) => void;
  onDiagnostics: (state: RendererDiagnosticsState) => void;
  /** GPU media compositor wiring from `useMediaCompositor` (#110). */
  media?: {
    request: MediaRequest | null;
    ownership: MediaOwnership;
    report: MediaCompositorReport | null;
    getVideoElement: () => HTMLVideoElement | null;
    onMediaReport: (report: MediaCompositorReport | null) => void;
  };
}

/** The interactive WebGPU canvas: pointer-driven ripple/mouse uniforms plus the shader itself. */
export default function BreathCanvas({
  breathPhase,
  intensity,
  chakraPhase,
  phaseProgress,
  selectedMode,
  effectivePerformanceMode,
  reducedMotion,
  pauseRendering = false,
  breathField = 'off',
  persistedGovernorTier,
  onGovernorTierChange,
  onDiagnostics,
  media,
}: BreathCanvasProps) {
  const [mouse, setMouse] = useState({ x: -2, y: -2 });
  const [mouseStrength, setMouseStrength] = useState(0);
  const { playRipple } = useRippleAudio();
  const lastRippleRef = useRef(0);

  return (
    <div
      className="layer-scene absolute inset-0"
      // Decorative: the phase announcer and countdown carry the information.
      aria-hidden="true"
      // Which layer draws the backdrop (e2e + diagnostics): gpu = composited on this canvas.
      data-media-plate={media?.ownership.plate ?? 'css'}
      data-media-video={media?.ownership.video ?? 'dom'}
      data-media-status={media?.report?.status ?? 'none'}
      onPointerMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        const canvasW = rect.width * dpr;
        const canvasH = rect.height * dpr;
        const px = (e.clientX - rect.left) * dpr;
        const py = (e.clientY - rect.top) * dpr;
        setMouse({ x: (px - canvasW / 2) / canvasH, y: (py - canvasH / 2) / canvasH });
        setMouseStrength(0.7);
        const now = monotonicNow();
        if (now - lastRippleRef.current > 100) {
          lastRippleRef.current = now;
          playRipple(0.6);
        }
      }}
      onPointerLeave={() => { setMouse({ x: -2, y: -2 }); setMouseStrength(0); }}
      onPointerUp={() => { setMouse({ x: -2, y: -2 }); setMouseStrength(0); }}
    >
      <ShaderCanvas
        breathPhase={breathPhase}
        intensity={intensity}
        chakraPhase={chakraPhase}
        phaseProgress={phaseProgress}
        theme={selectedMode.theme}
        mandalaStyle={selectedMode.mandalaStyle}
        figurePose={selectedMode.figurePose}
        mouse={mouse}
        mouseStrength={mouseStrength}
        timeScale={1.0}
        strengthLevel={selectedMode.strengthLevel ?? 1.0}
        chakraFocus={selectedMode.chakraFocusIndex}
        geometryDensity={selectedMode.geometryDensity ?? 1.0}
        interference={selectedMode.interference ?? 0.5}
        qualityPreset={effectivePerformanceMode === 'performance' ? 0 : effectivePerformanceMode === 'quality' ? 1 : selectedMode.qualityPreset}
        maxDevicePixelRatio={effectivePerformanceMode === 'performance' ? 1 : effectivePerformanceMode === 'quality' ? 2 : selectedMode.maxDevicePixelRatio}
        overlayEnabled={effectivePerformanceMode !== 'performance'}
        breathField={breathField}
        effectivePerformanceMode={effectivePerformanceMode}
        reducedMotion={reducedMotion}
        pauseRendering={pauseRendering}
        persistedGovernorTier={persistedGovernorTier}
        onGovernorTierChange={onGovernorTierChange}
        shaderPath={selectedMode.shaderPath}
        vertexEntry={selectedMode.vertexEntry}
        fragmentEntry={selectedMode.fragmentEntry}
        onDiagnostics={onDiagnostics}
        mediaRequest={media?.request ?? null}
        getMediaVideo={media?.getVideoElement}
        onMediaReport={media?.onMediaReport}
        className="w-full h-full"
      />
    </div>
  );
}
