import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MountRendererOptions } from '../../renderer/selectBackend';
import type { MediaRequest } from '../../types/media';

const mocks = vi.hoisted(() => ({
  mountRenderer: vi.fn<(options: MountRendererOptions) => () => void>(() => vi.fn()),
}));

vi.mock('../../renderer/selectBackend', () => ({
  probeCapabilities: () => ({ webgpu: true, webgl2: true }),
  pickInitialMode: () => 'webgpu',
  mountRenderer: mocks.mountRenderer,
}));

import ShaderCanvas from '../ShaderCanvas';

describe('ShaderCanvas', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    mocks.mountRenderer.mockClear();
  });

  it('renders one canvas and opens no WebGL context for a WebGPU session with the overlay on', () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    const { container } = render(
      <ShaderCanvas breathPhase={0} overlayEnabled effectivePerformanceMode="quality" />,
    );

    expect(container.querySelectorAll('canvas')).toHaveLength(1);
    expect(container.querySelector('[data-layer="webgl2-overlay"]')).toBeNull();
    expect(getContext.mock.calls.filter(([kind]) => /webgl/.test(String(kind)))).toEqual([]);
    expect(mocks.mountRenderer).toHaveBeenCalledTimes(1);
    expect(mocks.mountRenderer.mock.calls[0][0]).not.toHaveProperty('overlay');
  });

  it('toggles the overlay through the governor without remounting the renderer', () => {
    const { rerender, container } = render(
      <ShaderCanvas breathPhase={0} overlayEnabled effectivePerformanceMode="quality" />,
    );
    const { governor } = mocks.mountRenderer.mock.calls[0][0];
    expect(governor.getSnapshot().overlayEnabled).toBe(true);

    rerender(<ShaderCanvas breathPhase={0} overlayEnabled={false} effectivePerformanceMode="quality" />);

    expect(mocks.mountRenderer).toHaveBeenCalledTimes(1);
    expect(governor.getSnapshot().overlayEnabled).toBe(false);
    expect(container.querySelector('[data-overlay]')?.getAttribute('data-overlay')).toBe('false');
  });

  describe('media compositor plumbing', () => {
    const underlay: MediaRequest = {
      plate: null,
      video: { opacity: 0.22, brightness: 1, saturation: 0.75, blurCssPx: 12, shade: 1 },
      gpuComputeEnabled: true,
    };

    it('hands the backend the latest request and video every frame without remounting', () => {
      const video = document.createElement('video');
      const { rerender } = render(
        <ShaderCanvas breathPhase={0} effectivePerformanceMode="quality" mediaRequest={null} getMediaVideo={() => video} />,
      );
      const options = mocks.mountRenderer.mock.calls[0][0];
      expect(options.getMediaRequest?.()).toBeNull();
      expect(options.getMediaVideo?.()).toBe(video);

      rerender(<ShaderCanvas breathPhase={0} effectivePerformanceMode="quality" mediaRequest={underlay} getMediaVideo={() => video} />);
      expect(mocks.mountRenderer).toHaveBeenCalledTimes(1);
      expect(options.getMediaRequest?.()).toBe(underlay);
    });

    it('opens the governor\'s video sample knob only while a WebGPU underlay is requested', () => {
      const { rerender } = render(<ShaderCanvas breathPhase={0} effectivePerformanceMode="quality" mediaRequest={null} />);
      const { governor } = mocks.mountRenderer.mock.calls[0][0];
      expect(governor.getSnapshot().videoSampleEnabled).toBe(false);
      rerender(<ShaderCanvas breathPhase={0} effectivePerformanceMode="quality" mediaRequest={underlay} />);
      expect(governor.getSnapshot().videoSampleEnabled).toBe(true);
      rerender(<ShaderCanvas breathPhase={0} effectivePerformanceMode="quality" mediaRequest={{ ...underlay, video: null }} />);
      expect(governor.getSnapshot().videoSampleEnabled).toBe(false);
    });

    it('relays the backend\'s media report, and null once the backend is gone', () => {
      const onMediaReport = vi.fn();
      const { unmount } = render(
        <ShaderCanvas breathPhase={0} effectivePerformanceMode="quality" onMediaReport={onMediaReport} />,
      );
      const options = mocks.mountRenderer.mock.calls[0][0];
      const report = { status: 'ready' as const, externalTexture: true, plateId: null, video: 'sampling' as const };
      act(() => options.onBackendDiagnostics?.({ media: report }));
      expect(onMediaReport).toHaveBeenLastCalledWith(report);
      unmount();
      expect(onMediaReport).toHaveBeenLastCalledWith(null);
    });
  });
});
