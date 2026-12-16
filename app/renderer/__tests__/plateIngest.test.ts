import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistogramResult } from '../../lib/gpuChores';

const chores = vi.hoisted(() => ({
  paused: false,
  histogram: null as HistogramResult | null,
  lutCalls: [] as Array<{ lut: Uint8Array; options: { gpuComputeDisabled?: boolean } }>,
}));

vi.mock('../../lib/gpuChores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/gpuChores')>();
  return {
    ...actual,
    areChoresPaused: () => chores.paused,
    measurePlateLevels: vi.fn(async () => ({
      histogram: chores.histogram!,
      levels: actual.deriveEnvironmentLevels(chores.histogram!),
      backend: 'js',
    })),
    runLutU8Map: vi.fn(async (source: { width: number; height: number }, lut: Uint8Array, options: { gpuComputeDisabled?: boolean }) => {
      chores.lutCalls.push({ lut, options });
      return {
        value: { width: source.width, height: source.height, data: new Uint8ClampedArray(source.width * source.height * 4) },
        backend: options.gpuComputeDisabled ? 'wasm' : 'webgpu',
        reason: options.gpuComputeDisabled ? 'GPU compute disabled (kill switch)' : 'adopted renderer GPUDevice',
      };
    }),
  };
});

const { ingestPlate, PlateIngestCancelled } = await import('../compositor/plateIngest');
const { generateMipmaps, mipLevelCount } = await import('../compositor/mipmaps');

/** A histogram of a bright, flat plate (linen-veil-like): every pixel at `bin`. */
const flatHistogram = (bin: number, pixels = 128 * 72): HistogramResult => {
  const bins = new Uint32Array(256);
  bins[bin] = pixels;
  return { bins, total: pixels, meanLuma: bin / 255 };
};

function makeDevice(scopeError: GPUError | null = null) {
  const textures: Array<{ descriptor: GPUTextureDescriptor; destroy: ReturnType<typeof vi.fn> }> = [];
  const encoder = { beginRenderPass: vi.fn(() => ({ setPipeline: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn(), end: vi.fn() })), finish: vi.fn(() => ({})) };
  let pops = 0;
  const device = {
    pushErrorScope: vi.fn(),
    popErrorScope: vi.fn(async () => (pops++ === 0 ? scopeError : null)),
    createTexture: vi.fn((descriptor: GPUTextureDescriptor) => {
      const texture = {
        descriptor,
        mipLevelCount: descriptor.mipLevelCount ?? 1,
        format: descriptor.format,
        destroy: vi.fn(),
        createView: vi.fn(() => ({})),
      };
      textures.push(texture);
      return texture;
    }),
    createShaderModule: vi.fn(() => ({})),
    createRenderPipeline: vi.fn(() => ({ getBindGroupLayout: vi.fn(() => ({})) })),
    createSampler: vi.fn(() => ({})),
    createBindGroup: vi.fn(() => ({})),
    createCommandEncoder: vi.fn(() => encoder),
    queue: { writeTexture: vi.fn(), submit: vi.fn() },
  };
  return { device, textures, encoder };
}

const bitmaps: Array<{ width: number; height: number; close: ReturnType<typeof vi.fn> }> = [];

function deps(device: ReturnType<typeof makeDevice>['device'], over: Record<string, unknown> = {}) {
  return {
    device: device as unknown as GPUDevice,
    executor: {} as never,
    gpuComputeDisabled: false,
    resolveUrl: (path: string) => `/base/${path}`,
    isCurrent: () => true,
    pauseRetryMs: 1,
    ...over,
  };
}

const okResponse = () => ({ ok: true, status: 200, blob: async () => new Blob(['img']) }) as Response;
const missing = (status = 404) => ({ ok: false, status, blob: async () => new Blob() }) as Response;

beforeEach(() => {
  chores.paused = false;
  chores.histogram = flatHistogram(210);
  chores.lutCalls.length = 0;
  bitmaps.length = 0;
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16 });
  vi.stubGlobal('createImageBitmap', vi.fn(async () => {
    const bitmap = { width: 160, height: 90, close: vi.fn() };
    bitmaps.push(bitmap);
    return bitmap;
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const request = { id: 'linen-veil' as const, imageSrc: 'backgrounds/linen-veil-16x9.jpg' };

describe('ingestPlate', () => {
  it('fetches the crop for the canvas aspect, falling back avif → webp → jpg', async () => {
    const { device } = makeDevice();
    const fetchImpl = vi.fn(async (url: string) => (url.endsWith('.jpg') ? okResponse() : missing()));
    const plate = await ingestPlate(request, 9 / 16, deps(device, { fetchImpl }));
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      '/base/backgrounds/linen-veil-9x16.avif',
      '/base/backgrounds/linen-veil-9x16.webp',
      '/base/backgrounds/linen-veil-9x16.jpg',
    ]);
    expect(plate).toMatchObject({ id: 'linen-veil', width: 160, height: 90 });
    expect(bitmaps[0].close).toHaveBeenCalled();
  });

  it('grades with a histogram-derived LUT and uploads a mipmapped texture', async () => {
    const { device, textures } = makeDevice();
    const plate = await ingestPlate(request, 16 / 9, deps(device, { fetchImpl: async () => okResponse() }));
    // A bright plate lifts its shadows: lut[0] > 0, highlights untouched.
    expect(plate.curve.lift).toBeGreaterThan(0);
    expect(chores.lutCalls[0].lut[0]).toBeGreaterThan(0);
    expect(chores.lutCalls[0].lut[255]).toBe(255);
    expect(plate.gradeBackend).toBe('webgpu');
    expect(plate.levels.scrimOpacity).toBeGreaterThan(0);
    expect(textures[0].descriptor).toMatchObject({ format: 'rgba8unorm', size: { width: 160, height: 90 }, mipLevelCount: mipLevelCount(160, 90) });
    expect(device.queue.writeTexture).toHaveBeenCalledWith(
      { texture: textures[0] },
      expect.any(Uint8ClampedArray),
      { bytesPerRow: 160 * 4, rowsPerImage: 90 },
      { width: 160, height: 90 },
    );
    // Mip levels generated once, on their own submit.
    expect(device.queue.submit).toHaveBeenCalledTimes(1);
    plate.destroy();
    expect(textures[0].destroy).toHaveBeenCalled();
  });

  it('holds neon on a near-black plate (ceiling, no lift)', async () => {
    chores.histogram = flatHistogram(8);
    const { device } = makeDevice();
    const plate = await ingestPlate(request, 16 / 9, deps(device, { fetchImpl: async () => okResponse() }));
    expect(plate.curve.lift).toBe(0);
    expect(plate.curve.ceiling).toBeLessThan(1);
    expect(chores.lutCalls[0].lut[0]).toBe(0);
    expect(chores.lutCalls[0].lut[255]).toBeLessThan(255);
  });

  it('still grades — on WASM / JS — with GPU compute switched off', async () => {
    const { device } = makeDevice();
    const plate = await ingestPlate(request, 16 / 9, deps(device, { gpuComputeDisabled: true, fetchImpl: async () => okResponse() }));
    expect(chores.lutCalls[0].options.gpuComputeDisabled).toBe(true);
    expect(plate.gradeBackend).toBe('wasm');
    expect(plate.gradeReason).toMatch(/kill switch/);
  });

  it('rejects with the last error when no source decodes', async () => {
    const { device } = makeDevice();
    await expect(ingestPlate(request, 16 / 9, deps(device, { fetchImpl: async () => missing(500) })))
      .rejects.toThrow(/500 \/base\/backgrounds\/linen-veil-16x9\.jpg/);
  });

  it('stops before fetching when superseded', async () => {
    const { device } = makeDevice();
    const fetchImpl = vi.fn(async () => okResponse());
    await expect(ingestPlate(request, 16 / 9, deps(device, { fetchImpl, isCurrent: () => false })))
      .rejects.toBeInstanceOf(PlateIngestCancelled);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('waits out a governor chore pause, and cancels if superseded meanwhile', async () => {
    const { device } = makeDevice();
    chores.paused = true;
    let current = true;
    const pending = ingestPlate(request, 16 / 9, deps(device, { fetchImpl: async () => okResponse(), isCurrent: () => current }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(chores.lutCalls).toHaveLength(0);
    current = false;
    await expect(pending).rejects.toBeInstanceOf(PlateIngestCancelled);
    expect(bitmaps[0].close).toHaveBeenCalled();
  });

  it('frees the texture when superseded during upload', async () => {
    const { device, textures } = makeDevice();
    let calls = 0;
    // Current through grading, superseded by the time the upload's scopes pop.
    const isCurrent = () => (calls++ < 4);
    await expect(ingestPlate(request, 16 / 9, deps(device, { fetchImpl: async () => okResponse(), isCurrent })))
      .rejects.toBeInstanceOf(PlateIngestCancelled);
    expect(textures[0]?.destroy).toHaveBeenCalled();
  });

  it('turns an upload validation error into this plate\'s error', async () => {
    const { device, textures } = makeDevice({ message: 'texture too large' } as GPUError);
    await expect(ingestPlate(request, 16 / 9, deps(device, { fetchImpl: async () => okResponse() })))
      .rejects.toThrow(/plate upload failed: texture too large/);
    expect(textures[0].destroy).toHaveBeenCalled();
  });
});

describe('mipmaps', () => {
  it('counts levels down to 1×1', () => {
    expect(mipLevelCount(1, 1)).toBe(1);
    expect(mipLevelCount(1600, 900)).toBe(11);
    expect(mipLevelCount(2, 1)).toBe(2);
  });

  it('draws one pass per level and reuses the pipeline per device and format', () => {
    const { device, encoder } = makeDevice();
    const texture = { mipLevelCount: 4, format: 'rgba8unorm', createView: vi.fn(() => ({})) } as unknown as GPUTexture;
    generateMipmaps(device as unknown as GPUDevice, texture);
    generateMipmaps(device as unknown as GPUDevice, texture);
    expect(encoder.beginRenderPass).toHaveBeenCalledTimes(6);
    expect(device.createRenderPipeline).toHaveBeenCalledTimes(1);
    expect(device.queue.submit).toHaveBeenCalledTimes(2);
  });

  it('does nothing for a single-level texture', () => {
    const { device } = makeDevice();
    generateMipmaps(device as unknown as GPUDevice, { mipLevelCount: 1 } as GPUTexture);
    expect(device.createCommandEncoder).not.toHaveBeenCalled();
  });
});
