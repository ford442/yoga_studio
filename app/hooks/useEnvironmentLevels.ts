'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  areChoresPaused,
  isGpuComputeDisabled,
  measurePlateLevels,
  staticLevelsFor,
  type EnvironmentLevels,
} from '../lib/gpuChores';
import { resolveAssetUrl } from '../lib/resolveAssetUrl';
import { createWebGpuChoreExecutor } from '../renderer/gpuChores/webgpuJobs';

export { LEVELS_THUMB_HEIGHT, LEVELS_THUMB_WIDTH } from '../lib/gpuChores';

/** How long to wait before re-checking a governor-imposed chore pause. */
export const CHORES_PAUSED_RETRY_MS = 1000;

const executor = createWebGpuChoreExecutor();

/** Levels derived from the plate's declared average luminance, used until the chore lands. */
export const staticLevels = staticLevelsFor;

async function measure(url: string, gpuComputeDisabled: boolean): Promise<EnvironmentLevels> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`levels: ${response.status} ${url}`);
  const bitmap = await createImageBitmap(await response.blob());
  try {
    return (await measurePlateLevels(bitmap, { executor, gpuComputeDisabled })).levels;
  } finally {
    bitmap.close();
  }
}

/**
 * Measures the active background plate through gpu-chores and returns the scrim
 * strength the background layer should use. Falls back to the plate's baked
 * `averageLuminance` whenever the measurement is unavailable (no
 * `createImageBitmap`, offline, or the chore threw).
 */
export function useEnvironmentLevels(
  imageSrc: string | undefined,
  averageLuminance?: number,
  gpuComputeEnabled = true,
): EnvironmentLevels {
  const fallback = useMemo(() => staticLevels(averageLuminance), [averageLuminance]);
  const [measured, setMeasured] = useState<{ src: string; levels: EnvironmentLevels } | null>(null);

  useEffect(() => {
    if (!imageSrc || typeof window === 'undefined' || typeof createImageBitmap !== 'function') return;

    let cancelled = false;
    let retry: number | null = null;
    const disabled = isGpuComputeDisabled(gpuComputeEnabled);
    const run = () => {
      if (cancelled) return;
      // The governor pauses chores when the frame is CPU-bound; wait it out
      // rather than adding main-thread work to a frame that is already late.
      if (areChoresPaused()) {
        retry = window.setTimeout(run, CHORES_PAUSED_RETRY_MS);
        return;
      }
      void measure(resolveAssetUrl(imageSrc), disabled)
        .then((levels) => {
          if (!cancelled) setMeasured({ src: imageSrc, levels });
        })
        .catch((error) => {
          console.warn('[gpu-chores] environment levels unavailable:', error);
        });
    };

    // Off the first-paint path: the plate is already fading in with the baked scrim.
    const idle = typeof window.requestIdleCallback === 'function';
    const handle = idle ? window.requestIdleCallback(run) : window.setTimeout(run, 200);

    return () => {
      cancelled = true;
      if (retry != null) window.clearTimeout(retry);
      if (idle) window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
    };
  }, [imageSrc, gpuComputeEnabled]);

  return measured && measured.src === imageSrc ? measured.levels : fallback;
}
