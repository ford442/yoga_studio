/**
 * Environment plate → graded, mipmapped GPUTexture. Runs once per plate
 * change, off the frame loop:
 *
 *   fetch (crop for the canvas aspect, avif → webp → jpg)
 *   → ImageBitmap
 *   → levels: thumb + BT.709 histogram          (gpu-chores)
 *   → tone curve → 256-entry LUT                 (app/lib/plateGrade.ts)
 *   → lut_u8_map over the full plate             (gpu-chores: WebGPU → WASM → JS)
 *   → rgba8unorm texture + mip chain
 *
 * With `?no_gpu_compute` (or the settings toggle) every chore runs on WASM,
 * else JS, and the plate is still graded. Nothing here decodes video.
 */

import {
  areChoresPaused,
  measurePlateLevels,
  runLutU8Map,
  type ChoresBackend,
  type EnvironmentLevels,
  type GpuChoreExecutor,
} from '../../lib/gpuChores';
import { buildGradeLut, derivePlateGrade, type PlateGradeCurve } from '../../lib/plateGrade';
import type { EnvironmentId } from '../../types/environment';
import { MEDIA_PLATE_FORMAT } from './mediaPasses';
import { chooseCrop, plateSources } from './mediaLayout';
import { generateMipmaps, mipLevelCount } from './mipmaps';

export interface IngestedPlate {
  id: EnvironmentId;
  texture: GPUTexture;
  view: GPUTextureView;
  width: number;
  height: number;
  levels: EnvironmentLevels;
  curve: PlateGradeCurve;
  /** Tier the full-plate LUT ran on. */
  gradeBackend: ChoresBackend;
  gradeReason: string;
  destroy(): void;
}

export interface PlateIngestDeps {
  device: GPUDevice;
  /** WebGPU tier of gpu-chores (borrowing the renderer's device). */
  executor: GpuChoreExecutor;
  gpuComputeDisabled: boolean;
  resolveUrl: (publicPath: string) => string;
  /** False once a newer request (or teardown) has superseded this ingest. */
  isCurrent: () => boolean;
  fetchImpl?: typeof fetch;
  /** How long to wait before re-checking a governor-imposed chore pause. */
  pauseRetryMs?: number;
}

export class PlateIngestCancelled extends Error {
  constructor() {
    super('plate ingest superseded');
    this.name = 'PlateIngestCancelled';
  }
}

async function decodeFirst(urls: string[], fetchImpl: typeof fetch, isCurrent: () => boolean): Promise<ImageBitmap> {
  let lastError: unknown = null;
  for (const url of urls) {
    if (!isCurrent()) throw new PlateIngestCancelled();
    try {
      const response = await fetchImpl(url);
      if (!response.ok) throw new Error(`${response.status} ${url}`);
      return await createImageBitmap(await response.blob());
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`no decodable plate source (${urls.join(', ')})`);
}

/** The governor pauses chores while frames are CPU-bound; don't add a full-plate LUT to a late frame. */
async function waitForChores(isCurrent: () => boolean, retryMs: number): Promise<void> {
  while (areChoresPaused()) {
    if (!isCurrent()) throw new PlateIngestCancelled();
    await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
  if (!isCurrent()) throw new PlateIngestCancelled();
}

/** Create + fill inside error scopes, so a bad upload is this plate's error, not a fatal device error. */
async function uploadPlate(device: GPUDevice, data: Uint8ClampedArray, width: number, height: number): Promise<GPUTexture> {
  device.pushErrorScope('out-of-memory');
  device.pushErrorScope('validation');
  let texture: GPUTexture | null = null;
  let thrown: unknown = null;
  try {
    texture = device.createTexture({
      label: 'Media plate',
      size: { width, height },
      format: MEDIA_PLATE_FORMAT,
      mipLevelCount: mipLevelCount(width, height),
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    device.queue.writeTexture(
      { texture },
      data as GPUAllowSharedBufferSource,
      { bytesPerRow: width * 4, rowsPerImage: height },
      { width, height },
    );
    generateMipmaps(device, texture);
  } catch (error) {
    thrown = error;
  }
  // Both pops issued in this task, so no frame's scopes can interleave with ours.
  const [validation, oom] = await Promise.all([device.popErrorScope(), device.popErrorScope()]);
  const scopeError = validation ?? oom;
  if (thrown || scopeError) {
    try { texture?.destroy(); } catch { /* never created */ }
    throw thrown instanceof Error ? thrown : new Error(`plate upload failed: ${scopeError?.message ?? String(thrown)}`);
  }
  return texture!;
}

export async function ingestPlate(
  request: { id: EnvironmentId; imageSrc: string },
  canvasAspect: number,
  deps: PlateIngestDeps,
): Promise<IngestedPlate> {
  const { device, executor, gpuComputeDisabled, isCurrent } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const urls = plateSources(request.imageSrc, chooseCrop(canvasAspect)).map(deps.resolveUrl);
  const bitmap = await decodeFirst(urls, fetchImpl, isCurrent);
  try {
    await waitForChores(isCurrent, deps.pauseRetryMs ?? 1000);
    const options = { executor, gpuComputeDisabled };
    const measured = await measurePlateLevels(bitmap, options);
    const curve = derivePlateGrade(measured.histogram);
    await waitForChores(isCurrent, deps.pauseRetryMs ?? 1000);
    const graded = await runLutU8Map(bitmap, buildGradeLut(curve), options);
    if (!isCurrent()) throw new PlateIngestCancelled();
    const { width, height, data } = graded.value;
    const texture = await uploadPlate(device, data, width, height);
    if (!isCurrent()) {
      texture.destroy();
      throw new PlateIngestCancelled();
    }
    return {
      id: request.id,
      texture,
      view: texture.createView(),
      width,
      height,
      levels: measured.levels,
      curve,
      gradeBackend: graded.backend,
      gradeReason: graded.reason,
      destroy: () => {
        try { texture.destroy(); } catch { /* device already gone */ }
      },
    };
  } finally {
    bitmap.close();
  }
}
