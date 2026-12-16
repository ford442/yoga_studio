'use client';

import React from 'react';
import { describeLayers, type VisualMix } from '../lib/visualComposition';
import type { MediaOwnership } from '../types/media';
import { PARTICLE_COUNTS } from '../renderer/frameGovernor';
import {
  GPU_FAILURE_STAGE_LABEL,
  type RendererDiagnosticsState,
} from '../types/renderer';

interface RendererDiagnosticsProps {
  state: RendererDiagnosticsState | null;
  /** Page composition; when given, a per-layer row is shown. */
  mix?: VisualMix;
  /** Which backdrop layers the GPU media compositor draws (#110). */
  mediaOwnership?: MediaOwnership;
}

/** Always-on GPU failure banner (not gated on the diagnostics toggle). */
export function GpuErrorBanner({ state }: RendererDiagnosticsProps) {
  // WebGL2 took over: the failure is still in the diagnostics probe, but the
  // user only needs a quiet note, not an error.
  if (state?.mode === 'webgl2') {
    return (
      <div
        className="fixed top-4 left-1/2 z-40 -translate-x-1/2 rounded-full border border-white/10 bg-black/30 px-3 py-1 text-white/60 text-[11px] pointer-events-none backdrop-blur-sm"
        data-testid="compat-mode-notice"
        role="status"
      >
        Running in compatibility mode
      </div>
    );
  }
  if (!state?.gpuFailureStage) return null;
  const firstError = state.compilationMessages.find((message) => message.type === 'error');
  const reason = state.gpuFailureReason ?? state.fallbackReason ?? 'WebGPU initialization failed.';

  return (
    <div
      className="fixed top-4 left-1/2 z-50 -translate-x-1/2 rounded-xl border border-red-400/40 bg-red-950/80 px-4 py-2 text-red-100 text-xs font-mono pointer-events-none max-w-[min(92vw,420px)] leading-tight"
      data-testid="gpu-error-banner"
      data-gpu-failure-stage={state.gpuFailureStage}
    >
      <div>GPU error ({GPU_FAILURE_STAGE_LABEL[state.gpuFailureStage]}): {reason}</div>
      {firstError && (
        <div className="mt-1 text-red-200/90">
          {firstError.line}:{firstError.column} {firstError.text}
        </div>
      )}
    </div>
  );
}

const qualityLabel = (preset: number): string =>
  preset >= 0.5 ? 'high' : 'mobile';

export default function RendererDiagnostics({ state, mix, mediaOwnership }: RendererDiagnosticsProps) {
  if (!state) return null;

  const modeText =
    state.mode === 'webgpu' ? 'WebGPU' : state.mode === 'webgl2' ? 'WebGL2 fallback' : 'Static fallback';
  const fallback = state.fallbackReason ? `Fallback: ${state.fallbackReason}` : undefined;
  const ms = (value: number | null) => (value == null ? '—' : `${value.toFixed(1)}ms`);
  const cpuP75 = ms(state.frameTimeP75Ms);
  const gpuP75 = ms(state.gpuPassP75Ms);
  const choreMs = ms(state.choreLastMs);
  const timestamps = state.gpuTimestamps === 'on' ? 'on' : state.gpuTimestamps;
  const adapter = state.adapterInfo
    ? [state.adapterInfo.vendor, state.adapterInfo.architecture, state.adapterInfo.device, state.adapterInfo.description]
      .filter(Boolean)
      .join(' · ')
    : '';
  const visibleMessages = state.compilationMessages
    .filter((message) => message.type !== 'info')
    .slice(0, 3);
  const hiddenMessageCount = Math.max(
    0,
    state.compilationMessages.filter((message) => message.type !== 'info').length - visibleMessages.length,
  );

  return (
    <div
      className="fixed bottom-4 left-4 z-40 rounded-2xl bg-black/40 backdrop-blur-md border border-white/10 px-4 py-3 text-white/90 text-xs font-mono pointer-events-none motion-reduce:transition-none"
      data-testid="renderer-diagnostics"
    >
      <div className="flex items-center gap-2 mb-1">
        <span
          className={`inline-block w-2 h-2 rounded-full ${
            state.mode === 'webgpu' ? 'bg-emerald-400' : state.mode === 'webgl2' ? 'bg-amber-400' : 'bg-red-400'
          }`}
        />
        <span className="font-semibold tracking-wide">{modeText}</span>
        {state.governorPaused && <span className="text-amber-300">paused</span>}
      </div>
      <div className="space-y-0.5 text-white/70">
        <div>Shader: {state.activeShader}</div>
        <div>
          Quality: {qualityLabel(state.qualityPreset)} · Scale: {state.resolutionScale.toFixed(2)} · DPR:{' '}
          {state.maxDevicePixelRatio.toFixed(2)} · Overlay: {state.overlayEnabled ? 'on' : 'off'}
        </div>
        <div data-testid="governor-timing" data-governor-bound={state.governorBound ?? 'none'}>
          cpu p75: {cpuP75} · gpu p75: {gpuP75} · chores: {choreMs} · timestamps: {timestamps}
        </div>
        {state.gpuPassBreakdown && (
          <div className="max-w-[320px] leading-tight" data-testid="gpu-pass-breakdown">
            Passes:{' '}
            {Object.entries(state.gpuPassBreakdown)
              .map(([label, value]) => `${label} ${value.toFixed(1)}`)
              .join(' · ')}
          </div>
        )}
        {state.breathField.status !== 'off' && (
          <div className="max-w-[320px] leading-tight" data-testid="breath-field-diagnostics">
            Field: {state.breathField.status}
            {state.breathField.status === 'on'
              ? ` · particles ${PARTICLE_COUNTS[state.breathField.particleLevel] ?? 0} · bloom ${state.breathField.bloomLevels} · ${state.breathField.hdrEnabled ? 'HDR' : 'SDR'}`
              : ''}
            {state.breathField.reason ? ` · ${state.breathField.reason}` : ''}
          </div>
        )}
        {mix && (
          <div className="max-w-[320px] leading-tight" data-testid="layer-graph">
            Layers:{' '}
            {describeLayers(mix, {
              overlayEnabled: state.overlayEnabled,
              bloomLevels: state.breathField.status === 'on' ? state.breathField.bloomLevels : 0,
              gpuPassBreakdown: state.gpuPassBreakdown,
              videoSampleEnabled: state.videoSampleEnabled,
            }, mediaOwnership)
              .filter((layer) => layer.enabled)
              .map((layer) =>
                `${layer.id}${layer.kind === 'gpu' ? '' : ` ${layer.opacity.toFixed(2)}`}${layer.gpuMs !== null ? ` ${layer.gpuMs.toFixed(1)}ms` : ''}`,
              )
              .join(' · ')}
          </div>
        )}
        {state.media && state.media.status !== 'off' && (
          <div
            className="max-w-[320px] leading-tight"
            data-testid="media-diagnostics"
            data-media-status={state.media.status}
            data-media-grade-backend={state.media.grade?.backend ?? ''}
          >
            Media: {state.media.status}
            {state.media.plateId ? ` · plate ${state.media.plateId}` : ''}
            {state.media.grade
              ? ` · grade ${state.media.grade.backend} (lift ${state.media.grade.lift.toFixed(3)}, ceiling ${state.media.grade.ceiling.toFixed(2)})`
              : ''}
            {` · video ${state.media.video}`}
            {state.media.externalTexture ? '' : ' · no external textures'}
            {state.media.reason ? ` · ${state.media.reason}` : ''}
          </div>
        )}
        <div>
          Step-downs: {state.governorStepDowns}
          {state.governorBound ? ` · ${state.governorBound}-bound` : ''}
          {state.choresPaused ? ' · chores paused' : ''}
          {state.instructorVideoEnabled ? '' : ' · video off'}
          {state.media?.video === 'shed' ? ' · underlay shed' : ''}
        </div>
        {adapter && <div className="max-w-[320px] leading-tight">Adapter: {adapter}</div>}
        {state.canvasConfig && (
          <div className="max-w-[320px] leading-tight">
            Canvas: {state.canvasConfig.format} · {state.canvasConfig.alphaMode} · {state.canvasConfig.colorSpace}
          </div>
        )}
        {state.enabledFeatures && state.enabledFeatures.length > 0 && (
          <div className="max-w-[320px] leading-tight">Features: {state.enabledFeatures.join(', ')}</div>
        )}
        <div data-testid="chores-backend" data-chores-backend={state.chores?.backend ?? 'idle'}>
          Chores: {state.chores?.backend ?? 'idle'} · {state.chores?.reason ?? 'no chores run yet'}
        </div>
        {state.recoveryStatus !== 'idle' && (
          <div className="text-amber-300">Recovery: {state.recoveryStatus}</div>
        )}
        {visibleMessages.map((message, index) => (
          <div
            key={`${message.type}-${message.line}-${message.column}-${index}`}
            className={message.type === 'error' ? 'text-red-300 max-w-[320px] leading-tight' : 'text-amber-300 max-w-[320px] leading-tight'}
          >
            {message.type.toUpperCase()} {message.line}:{message.column} {message.text}
          </div>
        ))}
        {hiddenMessageCount > 0 && <div>+{hiddenMessageCount} more compiler messages</div>}
        {state.reducedMotion && <div className="text-amber-300">Reduced motion active</div>}
        {fallback && <div className="text-amber-300/90 max-w-[260px] leading-tight">{fallback}</div>}
        {state.webgpuProbe && (
          <div className="text-white/55 max-w-[320px] leading-tight break-all" data-testid="webgpu-probe">
            Probe: {state.webgpuProbe.ok ? 'ok' : state.webgpuProbe.stage}
            {state.webgpuProbe.error ? ` · ${state.webgpuProbe.error}` : ''}
          </div>
        )}
      </div>
    </div>
  );
}
