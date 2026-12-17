'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { ENVIRONMENT_BY_ID } from '../data/environments';
import {
  buildMediaRequest,
  plateKind,
  resolveMediaOwnership,
  type MediaOwnershipResult,
} from '../lib/mediaComposition';
import type { VisualMix } from '../lib/visualComposition';
import type { EnvironmentId } from '../types/environment';
import type { MediaCompositorReport, MediaOwnership, MediaRequest } from '../types/media';

export type InstructorVideoSlot = 'front' | 'back';

interface UseMediaCompositorArgs {
  environmentId: EnvironmentId;
  mix: VisualMix;
  theme: number;
  chakraPhase: number;
  gpuComputeEnabled: boolean;
}

export interface MediaCompositorBinding {
  /** What the WebGPU backend should draw behind the scene (read every frame through a ref). */
  request: MediaRequest | null;
  /** Which layer draws the plate / underlay right now. */
  ownership: MediaOwnership;
  /** The mix's scene blend, or `normal` once the GPU composites the whole backdrop. */
  sceneBlend: VisualMix['sceneBlend'];
  report: MediaCompositorReport | null;
  /** ShaderCanvas → here: the backend's latest report, or null when no WebGPU backend runs. */
  onMediaReport: (report: MediaCompositorReport | null) => void;
  /** InstructorVideoGuide → here: its front / fading-out `<video>` elements. */
  registerVideo: (slot: InstructorVideoSlot, element: HTMLVideoElement | null) => void;
  /** Backend → here, each frame: the clip to sample (the front one once it has a frame). */
  getVideoElement: () => HTMLVideoElement | null;
}

/**
 * Glue between the page's visual mix and the GPU media compositor (#110).
 * React keeps owning the `<video>` (decode, sync, aria-hidden); the GPU only
 * samples it. See app/lib/mediaComposition.ts for the ownership rule.
 */
export function useMediaCompositor({
  environmentId,
  mix,
  theme,
  chakraPhase,
  gpuComputeEnabled,
}: UseMediaCompositorArgs): MediaCompositorBinding {
  const [report, setReport] = useState<MediaCompositorReport | null>(null);
  // The renderer mode is implied by the report: only a WebGPU backend sends one.
  const rendererMode = report ? 'webgpu' : null;
  const videosRef = useRef<Record<InstructorVideoSlot, HTMLVideoElement | null>>({ front: null, back: null });

  const env = ENVIRONMENT_BY_ID[environmentId];
  const resolved: MediaOwnershipResult = useMemo(
    () =>
      resolveMediaOwnership({
        rendererMode,
        report,
        plate: plateKind(env, mix.plateOpacity),
        underlayWanted: mix.video.mode === 'underlay',
      }),
    [rendererMode, report, env, mix.plateOpacity, mix.video.mode],
  );

  const request = useMemo(
    () =>
      buildMediaRequest({
        env,
        mix,
        theme,
        chakraPhase,
        gpuComputeEnabled,
        request: resolved.request,
      }),
    [env, mix, theme, chakraPhase, gpuComputeEnabled, resolved.request],
  );

  const onMediaReport = useCallback((next: MediaCompositorReport | null) => {
    setReport((prev) => (sameReport(prev, next) ? prev : next));
  }, []);

  const registerVideo = useCallback((slot: InstructorVideoSlot, element: HTMLVideoElement | null) => {
    videosRef.current[slot] = element;
  }, []);

  const getVideoElement = useCallback((): HTMLVideoElement | null => {
    const { front, back } = videosRef.current;
    // During a clip cross-fade the new clip may not have a frame yet: keep
    // sampling the outgoing one until it does.
    if (front && front.readyState >= 2) return front;
    return back ?? front;
  }, []);

  return {
    request,
    ownership: resolved.ownership,
    sceneBlend: resolved.sceneBlend ?? mix.sceneBlend,
    report,
    onMediaReport,
    registerVideo,
    getVideoElement,
  };
}

function sameReport(a: MediaCompositorReport | null, b: MediaCompositorReport | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
