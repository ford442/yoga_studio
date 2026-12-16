import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import RendererDiagnostics, { GpuErrorBanner } from '../RendererDiagnostics';
import type { RendererDiagnosticsState } from '../../types/renderer';

const base = (patch: Partial<RendererDiagnosticsState>): RendererDiagnosticsState => ({
  mode: 'webgpu',
  activeShader: 'sacred-monk.wgsl',
  qualityPreset: 1,
  maxDevicePixelRatio: 2,
  overlayEnabled: false,
  reducedMotion: false,
  batterySaver: false,
  resolutionScale: 1,
  frameTimeP75Ms: null,
  gpuPassP75Ms: null,
  choreLastMs: null,
  gpuTimestamps: 'unsupported',
  gpuPassBreakdown: null,
  breathField: { status: 'off', particleLevel: 0, bloomLevels: 0, hdrEnabled: false },
  governorBound: null,
  choresPaused: false,
  instructorVideoEnabled: true,
  governorStepDowns: 0,
  governorPaused: false,
  compilationMessages: [],
  recoveryStatus: 'idle',
  ...patch,
});

describe('GpuErrorBanner', () => {
  it('shows a quiet compatibility notice instead of the red banner once WebGL2 is active', () => {
    render(
      <GpuErrorBanner state={base({ mode: 'webgl2', gpuFailureStage: 'device', gpuFailureReason: 'WebGPU device failed.' })} />,
    );
    expect(screen.queryByTestId('gpu-error-banner')).toBeNull();
    expect(screen.getByTestId('compat-mode-notice').textContent).toContain('compatibility mode');
  });

  it('names shader module vs render pipeline vs device', () => {
    const { rerender } = render(
      <GpuErrorBanner state={base({ gpuFailureStage: 'module', gpuFailureReason: 'WebGPU shader module failed.' })} />,
    );
    expect(screen.getByTestId('gpu-error-banner').textContent).toContain('GPU error (shader module)');
    rerender(
      <GpuErrorBanner state={base({ gpuFailureStage: 'pipeline', gpuFailureReason: 'WebGPU render pipeline failed.' })} />,
    );
    expect(screen.getByTestId('gpu-error-banner').textContent).toContain('GPU error (render pipeline)');
    rerender(
      <GpuErrorBanner state={base({ gpuFailureStage: 'device', gpuFailureReason: 'WebGPU device failed.' })} />,
    );
    expect(screen.getByTestId('gpu-error-banner').textContent).toContain('GPU error (device)');
  });
});

describe('RendererDiagnostics', () => {
  it('splits cpu p75, gpu p75, chore time and timestamp state', () => {
    render(
      <RendererDiagnostics
        state={base({
          frameTimeP75Ms: 21.4,
          gpuPassP75Ms: 14.2,
          choreLastMs: 3.5,
          gpuTimestamps: 'on',
          governorBound: 'gpu',
        })}
      />,
    );

    const row = screen.getByTestId('governor-timing');
    expect(row.textContent).toContain('cpu p75: 21.4ms');
    expect(row.textContent).toContain('gpu p75: 14.2ms');
    expect(row.textContent).toContain('chores: 3.5ms');
    expect(row.textContent).toContain('timestamps: on');
    expect(row.dataset.governorBound).toBe('gpu');
  });

  it('marks GPU timing unsupported and shows CPU-bound relief', () => {
    render(
      <RendererDiagnostics
        state={base({
          frameTimeP75Ms: 30,
          gpuTimestamps: 'unsupported',
          governorBound: 'cpu',
          choresPaused: true,
          instructorVideoEnabled: false,
        })}
      />,
    );

    const row = screen.getByTestId('governor-timing');
    expect(row.textContent).toContain('gpu p75: —');
    expect(row.textContent).toContain('timestamps: unsupported');
    expect(screen.getByTestId('renderer-diagnostics').textContent).toContain('chores paused');
    expect(screen.getByTestId('renderer-diagnostics').textContent).toContain('video off');
  });

  it('shows the gpu-chores backend and why it was picked', () => {
    render(
      <RendererDiagnostics
        state={base({ chores: { backend: 'webgpu', reason: 'adopted renderer GPUDevice', jobCount: 2, lastDurationMs: 3.5 } })}
      />,
    );

    const row = screen.getByTestId('chores-backend');
    expect(row.dataset.choresBackend).toBe('webgpu');
    expect(row.textContent).toContain('adopted renderer GPUDevice');
  });

  it('reads as idle before any chore has run', () => {
    render(<RendererDiagnostics state={base({})} />);

    const row = screen.getByTestId('chores-backend');
    expect(row.dataset.choresBackend).toBe('idle');
    expect(row.textContent).toContain('no chores run yet');
  });
});

describe('RendererDiagnostics media row', () => {
  it('shows the compositor state, the plate grade tier and the underlay', () => {
    render(
      <RendererDiagnostics
        state={base({
          media: {
            status: 'ready',
            externalTexture: true,
            plateId: 'linen-veil',
            grade: { backend: 'wasm', reason: 'GPU compute disabled (kill switch)', lift: 0.1, ceiling: 1 },
            video: 'shed',
          },
        })}
      />,
    );
    const row = screen.getByTestId('media-diagnostics');
    expect(row.dataset.mediaStatus).toBe('ready');
    expect(row.dataset.mediaGradeBackend).toBe('wasm');
    expect(row.textContent).toContain('plate linen-veil');
    expect(row.textContent).toContain('grade wasm (lift 0.100, ceiling 1.00)');
    expect(row.textContent).toContain('video shed');
    expect(screen.getByText(/underlay shed/)).toBeTruthy();
  });

  it('says why the GPU path is off', () => {
    render(
      <RendererDiagnostics
        state={base({ media: { status: 'unavailable', reason: 'composite.wgsl 3:1 bad', externalTexture: false, plateId: null, video: 'off' } })}
      />,
    );
    const row = screen.getByTestId('media-diagnostics');
    expect(row.textContent).toContain('no external textures');
    expect(row.textContent).toContain('composite.wgsl 3:1 bad');
  });

  it('hides the row while the compositor is off', () => {
    render(<RendererDiagnostics state={base({ media: { status: 'off', externalTexture: true, plateId: null, video: 'off' } })} />);
    expect(screen.queryByTestId('media-diagnostics')).toBeNull();
  });
});
