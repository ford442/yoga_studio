import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { VisualMix } from '../../lib/visualComposition';
import type { EnvironmentId } from '../../types/environment';
import type { MediaCompositorReport } from '../../types/media';
import { useMediaCompositor } from '../useMediaCompositor';

const mix = (over: Partial<VisualMix> = {}): VisualMix => ({
  complexity: 0.5,
  pressure: 0.4,
  breathLift: 0.3,
  plateOpacity: 0.4,
  plateGrade: { color: 'rgba(0, 0, 0, 0)', alpha: 0.1 },
  sceneBlend: 'screen',
  washOpacity: 0.3,
  focusScrim: 0.2,
  video: { mode: 'underlay', pipSize: 'md', underlayOpacity: 0.22, brightness: 0.95 },
  particleBursts: true,
  kenBurns: true,
  ...over,
});

const ready = (over: Partial<MediaCompositorReport> = {}): MediaCompositorReport => ({
  status: 'ready',
  externalTexture: true,
  plateId: 'temple-dawn',
  video: 'sampling',
  ...over,
});

function setup(environmentId: EnvironmentId = 'temple-dawn', visualMix = mix()) {
  return renderHook((props: { environmentId: EnvironmentId; mix: VisualMix }) =>
    useMediaCompositor({ ...props, theme: 0, chakraPhase: 0, gpuComputeEnabled: true }),
  { initialProps: { environmentId, mix: visualMix } });
}

describe('useMediaCompositor', () => {
  it('asks the GPU for nothing until a WebGPU backend reports in', () => {
    const { result } = setup();
    expect(result.current.request).toBeNull();
    expect(result.current.ownership).toEqual({ plate: 'css', video: 'dom' });
    expect(result.current.sceneBlend).toBe('screen');
  });

  it('requests the plate and underlay while building, then hands both over', () => {
    const { result } = setup();
    act(() => result.current.onMediaReport({ status: 'building', externalTexture: true, plateId: null, video: 'off' }));
    expect(result.current.request?.plate?.id).toBe('temple-dawn');
    expect(result.current.request?.video).toMatchObject({ opacity: 0.22, brightness: 0.95 });
    expect(result.current.ownership).toEqual({ plate: 'css', video: 'dom' });

    act(() => result.current.onMediaReport(ready()));
    expect(result.current.ownership).toEqual({ plate: 'gpu', video: 'gpu' });
    expect(result.current.sceneBlend).toBe('normal');
  });

  it('keeps the DOM PiP path on engines without importExternalTexture', () => {
    const { result } = setup();
    act(() => result.current.onMediaReport(ready({ externalTexture: false, video: 'off' })));
    expect(result.current.request).toBeNull();
    expect(result.current.ownership).toEqual({ plate: 'css', video: 'dom' });
  });

  it('gives everything back when the backend goes away or fails', () => {
    const { result } = setup();
    act(() => result.current.onMediaReport(ready()));
    act(() => result.current.onMediaReport(ready({ status: 'unavailable', reason: 'boom' })));
    expect(result.current.ownership).toEqual({ plate: 'css', video: 'dom' });
    act(() => result.current.onMediaReport(ready()));
    act(() => result.current.onMediaReport(null));
    expect(result.current.request).toBeNull();
    expect(result.current.sceneBlend).toBe('screen');
  });

  it('ignores a report identical to the last one', () => {
    const { result } = setup();
    act(() => result.current.onMediaReport(ready()));
    const before = result.current.report;
    act(() => result.current.onMediaReport(ready()));
    expect(result.current.report).toBe(before);
  });

  it('samples the front clip once it has a frame, the outgoing one until then', () => {
    const { result } = setup();
    const front = { readyState: 1 } as HTMLVideoElement;
    const back = { readyState: 4 } as HTMLVideoElement;
    expect(result.current.getVideoElement()).toBeNull();
    result.current.registerVideo('front', front);
    expect(result.current.getVideoElement()).toBe(front);
    result.current.registerVideo('back', back);
    expect(result.current.getVideoElement()).toBe(back);
    (front as { readyState: number }).readyState = 2;
    expect(result.current.getVideoElement()).toBe(front);
  });
});
