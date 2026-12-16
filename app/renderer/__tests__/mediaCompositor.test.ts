import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GpuChoreExecutor } from '../../lib/gpuChores';
import { MEDIA_PARAMS_LAYOUT, mediaBindingIndex } from '../../lib/shaderContract';
import type { MediaPlateRequest, MediaRequest, MediaVideoRequest } from '../../types/media';
import type { PassFrame } from '../passes/types';

const clock = vi.hoisted(() => ({ now: 0 }));
vi.mock('../../lib/monotonicClock', () => ({ monotonicNow: () => clock.now }));

interface Deferred {
  request: { id: string; imageSrc: string };
  aspect: number;
  deps: { gpuComputeDisabled: boolean; isCurrent: () => boolean };
  resolve: (plate: unknown) => void;
  reject: (error: unknown) => void;
}
const ingests = vi.hoisted(() => ({ calls: [] as Deferred[] }));
vi.mock('../compositor/plateIngest', () => {
  class PlateIngestCancelled extends Error {}
  return {
    PlateIngestCancelled,
    ingestPlate: vi.fn((request: Deferred['request'], aspect: number, deps: Deferred['deps']) =>
      new Promise((resolve, reject) => {
        ingests.calls.push({ request, aspect, deps, resolve, reject });
      })),
  };
});

const {
  EMPTY_MEDIA_REQUEST,
  MEDIA_BASE_COLOR,
  MediaCompositorUnavailableError,
  createMediaCompositor,
  supportsExternalTexture,
} = await import('../compositor/mediaCompositor');
const { PLATE_CROSSFADE_MS } = await import('../compositor/mediaPasses');

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

function fakePlate(id: string, width = 1600, height = 900) {
  const view = { kind: 'plate-view', id } as unknown as GPUTextureView;
  return {
    id,
    texture: {},
    view,
    width,
    height,
    levels: { averageLuminance: 0.2, scrimOpacity: 0.25, vignetteStrength: 0.3 },
    curve: { lift: 0.1, knee: 1, ceiling: 1 },
    gradeBackend: 'wasm',
    gradeReason: 'below GPU break-even',
    destroy: vi.fn(),
  };
}

function makeDevice({ externalTexture = true } = {}) {
  const textures: Array<{ label?: string; destroy: ReturnType<typeof vi.fn>; size: GPUExtent3DDict }> = [];
  const device = {
    pushErrorScope: vi.fn(),
    popErrorScope: vi.fn(async () => null),
    createShaderModule: vi.fn(() => ({ getCompilationInfo: async () => ({ messages: [] as Array<Partial<GPUCompilationMessage>> }) })),
    createBindGroupLayout: vi.fn((descriptor: GPUBindGroupLayoutDescriptor) => ({ ...descriptor })),
    createPipelineLayout: vi.fn((descriptor: GPUPipelineLayoutDescriptor) => ({ ...descriptor })),
    createRenderPipelineAsync: vi.fn(async (descriptor: GPURenderPipelineDescriptor) => ({ label: descriptor.label, descriptor })),
    createBuffer: vi.fn((descriptor: GPUBufferDescriptor) => ({ ...descriptor, destroy: vi.fn() })),
    createSampler: vi.fn(() => ({})),
    createBindGroup: vi.fn((descriptor: GPUBindGroupDescriptor) => ({ ...descriptor })),
    createTexture: vi.fn((descriptor: GPUTextureDescriptor) => {
      const texture = {
        label: descriptor.label,
        size: descriptor.size as GPUExtent3DDict,
        destroy: vi.fn(),
        createView: vi.fn(() => ({ kind: 'view', label: descriptor.label })),
      };
      textures.push(texture);
      return texture;
    }),
    queue: { writeTexture: vi.fn(), writeBuffer: vi.fn() },
    ...(externalTexture ? { importExternalTexture: vi.fn(() => ({ kind: 'external' })) } : {}),
  };
  return { device, textures };
}

async function build(options: { externalTexture?: boolean; loadSource?: () => Promise<string> } = {}) {
  const { device, textures } = makeDevice(options);
  const onChange = vi.fn();
  const compositor = await createMediaCompositor({
    device: device as unknown as GPUDevice,
    uniformsLayout: { label: 'uniforms' } as unknown as GPUBindGroupLayout,
    swapFormat: 'bgra8unorm',
    loadSource: options.loadSource ?? (async () => '// composite'),
    resolveUrl: (path) => `/${path}`,
    executor: {} as GpuChoreExecutor,
    onChange,
  });
  return { compositor, device, textures, onChange };
}

const plateRequest = (id = 'temple-dawn', over: Partial<MediaPlateRequest> = {}): MediaPlateRequest => ({
  id: id as MediaPlateRequest['id'],
  imageSrc: `backgrounds/${id}-16x9.jpg`,
  opacity: 0.5,
  blendMode: 'multiply',
  kenBurns: false,
  tints: [],
  grade: { rgb: [0.4, 0.3, 0.8], alpha: 0.2 },
  averageLuminance: 0.13,
  ...over,
});

const underlay: MediaVideoRequest = { opacity: 0.22, brightness: 0.95, saturation: 0.75, blurCssPx: 12, shade: 1 };

const request = (over: Partial<MediaRequest> = {}): MediaRequest => ({ plate: null, video: null, gpuComputeEnabled: true, ...over });

function fakeVideo(over: Partial<HTMLVideoElement> = {}) {
  return { readyState: 4, videoWidth: 1280, videoHeight: 720, paused: false, currentTime: 1, ...over } as HTMLVideoElement;
}

const frameInput = (over: Partial<Parameters<Awaited<ReturnType<typeof createMediaCompositor>>['prepare']>[0]> = {}) => ({
  request: request(),
  video: null,
  timeSec: 0,
  nowMs: clock.now,
  dtSec: 1 / 60,
  width: 1600,
  height: 900,
  devicePixelRatio: 2,
  videoSampleEnabled: true,
  ...over,
});

function makeEncoder() {
  const passes: Array<{ descriptor: GPURenderPassDescriptor; draw: ReturnType<typeof vi.fn>; setBindGroup: ReturnType<typeof vi.fn> }> = [];
  const encoder = {
    beginRenderPass: vi.fn((descriptor: GPURenderPassDescriptor) => {
      const pass = { descriptor, setPipeline: vi.fn(), setBindGroup: vi.fn(), draw: vi.fn(), end: vi.fn() };
      passes.push(pass);
      return pass;
    }),
  };
  return { encoder: encoder as unknown as GPUCommandEncoder, passes };
}

const presentView = { kind: 'canvas' } as unknown as GPUTextureView;
const passFrame = (): PassFrame => ({
  swapView: {} as GPUTextureView,
  sceneView: {} as GPUTextureView,
  presentView,
  uniforms: { kind: 'uniforms' } as unknown as GPUBindGroup,
  timestampWrites: () => undefined,
} as unknown as PassFrame);

/** Encode every enabled media pass, as the backend does after the scene passes. */
function encodeFrame(compositor: Awaited<ReturnType<typeof createMediaCompositor>>) {
  compositor.writeFrame();
  const { encoder, passes } = makeEncoder();
  const frame = passFrame();
  const labels: string[] = [];
  for (const pass of compositor.passes) {
    if (!pass.enabled(frame)) continue;
    labels.push(String(pass.label));
    pass.encode(encoder, frame);
  }
  return { labels, passes };
}

beforeEach(() => {
  clock.now = 10_000;
  ingests.calls.length = 0;
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
  vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16 });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('createMediaCompositor', () => {
  it('builds group 1 (params + sampler) and per-pass group-2 textures behind the shared group 0', async () => {
    const { compositor, device } = await build();
    expect(compositor.externalTexture).toBe(true);
    const labels = device.createRenderPipelineAsync.mock.calls.map(([descriptor]) => descriptor.label);
    expect(labels).toEqual([
      'Media backdrop pipeline',
      'Media underlay pipeline',
      'Media composite pipeline',
      'Media instructor downsample pipeline',
    ]);
    const layouts = device.createBindGroupLayout.mock.calls.map(([descriptor]) => descriptor);
    const params = layouts.find((layout) => layout.label === 'Media params layout')!;
    expect([...params.entries][0]).toMatchObject({ binding: 0, buffer: { type: 'uniform', minBindingSize: MEDIA_PARAMS_LAYOUT.size } });
    const frame = layouts.find((layout) => layout.label === 'Media instructor frame')!;
    expect([...frame.entries]).toEqual([expect.objectContaining({ binding: mediaBindingIndex('videoTex'), externalTexture: {} })]);
    const scene = layouts.find((layout) => layout.label === 'Media scene texture')!;
    expect([...scene.entries][0]).toMatchObject({ binding: mediaBindingIndex('sceneTex'), texture: { sampleType: 'unfilterable-float' } });
    for (const [descriptor] of device.createPipelineLayout.mock.calls) {
      const groups = [...descriptor.bindGroupLayouts];
      expect(groups[0]).toEqual({ label: 'uniforms' });
      expect(groups[1]).toBe(device.createBindGroupLayout.mock.results[0].value);
    }
  });

  it('skips the external-texture pipeline where importExternalTexture is missing', async () => {
    const { compositor, device } = await build({ externalTexture: false });
    expect(compositor.externalTexture).toBe(false);
    expect(supportsExternalTexture(device as unknown as GPUDevice)).toBe(false);
    expect(device.createRenderPipelineAsync).toHaveBeenCalledTimes(3);
    // An underlay request can never activate it.
    expect(compositor.prepare(frameInput({ request: request({ video: underlay }), video: fakeVideo() }))).toBe(false);
  });

  it('reports a module that fails to compile as unavailable, not fatal', async () => {
    const { device } = makeDevice();
    device.createShaderModule.mockReturnValueOnce({
      getCompilationInfo: async () => ({ messages: [{ type: 'error', lineNum: 3, linePos: 1, message: 'bad' }] }),
    });
    await expect(createMediaCompositor({
      device: device as unknown as GPUDevice,
      uniformsLayout: {} as GPUBindGroupLayout,
      swapFormat: 'bgra8unorm',
      loadSource: async () => 'x',
      resolveUrl: (path) => path,
      executor: {} as GpuChoreExecutor,
    })).rejects.toBeInstanceOf(MediaCompositorUnavailableError);
  });

  it('reports a failed fetch of the module as unavailable', async () => {
    await expect(build({ loadSource: async () => { throw new Error('404 compositor/composite.wgsl'); } }))
      .rejects.toThrow(/404/);
  });
});

describe('media compositor frames', () => {
  it('stays inactive — classic frame, no targets — with nothing to draw', async () => {
    const { compositor, textures } = await build();
    const before = textures.length;
    expect(compositor.prepare(frameInput({ request: EMPTY_MEDIA_REQUEST }))).toBe(false);
    expect(compositor.prepare(frameInput({ request: null }))).toBe(false);
    expect(textures.length).toBe(before);
    expect(() => compositor.sceneTargetView()).toThrow(/no scene target/);
    expect(compositor.passes.every((pass) => !pass.enabled(passFrame()))).toBe(true);
    expect(compositor.report()).toEqual({ externalTexture: true, plateId: null, video: 'off' });
  });

  it('ingests the plate once, then composites backdrop → scene with the plate on screen at once', async () => {
    const { compositor, onChange, device } = await build();
    const input = frameInput({ request: request({ plate: plateRequest() }), width: 900, height: 1600 });
    expect(compositor.prepare(input)).toBe(false);
    expect(compositor.pending()).toBe(true);
    expect(ingests.calls).toHaveLength(1);
    expect(ingests.calls[0].request.id).toBe('temple-dawn');
    expect(ingests.calls[0].aspect).toBeCloseTo(900 / 1600);
    expect(ingests.calls[0].deps.gpuComputeDisabled).toBe(false);
    // Still loading: no second ingest.
    compositor.prepare(input);
    expect(ingests.calls).toHaveLength(1);

    const plate = fakePlate('temple-dawn', 900, 1600);
    ingests.calls[0].resolve(plate);
    await flush();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(compositor.pending()).toBe(false);

    expect(compositor.prepare(input)).toBe(true);
    expect(compositor.sceneTargetView()).toMatchObject({ label: 'Media scene target' });
    const { labels, passes } = encodeFrame(compositor);
    expect(labels).toEqual(['backdrop', 'composite']);
    const backdrop = [...passes[0].descriptor.colorAttachments][0]!;
    expect(backdrop).toMatchObject({ view: presentView, loadOp: 'clear', clearValue: MEDIA_BASE_COLOR });
    const composite = [...passes[1].descriptor.colorAttachments][0]!;
    expect(composite).toMatchObject({ view: presentView, loadOp: 'load' });
    for (const pass of passes) {
      expect(pass.draw).toHaveBeenCalledWith(3);
      expect(pass.setBindGroup).toHaveBeenCalledWith(0, expect.objectContaining({ kind: 'uniforms' }));
    }
    // First plate: no cross-fade from the base colour (the CSS plate it replaces was already up).
    const params = new Float32Array((device.queue.writeBuffer.mock.calls.at(-1)![2] as ArrayBuffer));
    const opacityIndex = MEDIA_PARAMS_LAYOUT.fields.find((field) => field.name === 'plateOpacity')!.offset / 4;
    expect(params[opacityIndex]).toBeCloseTo(0.5);
    expect(compositor.report()).toMatchObject({
      plateId: 'temple-dawn',
      grade: { backend: 'wasm', reason: 'below GPU break-even', lift: 0.1, ceiling: 1 },
    });
  });

  it('grades on WASM / JS when GPU compute is off', async () => {
    const { compositor } = await build();
    compositor.prepare(frameInput({ request: request({ plate: plateRequest(), gpuComputeEnabled: false }) }));
    expect(ingests.calls[0].deps.gpuComputeDisabled).toBe(true);
  });

  it('cross-fades a later plate over the previous one and frees the old texture after the fade', async () => {
    const { compositor } = await build();
    compositor.prepare(frameInput({ request: request({ plate: plateRequest('temple-dawn') }) }));
    const first = fakePlate('temple-dawn');
    ingests.calls[0].resolve(first);
    await flush();
    compositor.prepare(frameInput({ request: request({ plate: plateRequest('temple-dawn') }) }));

    compositor.prepare(frameInput({ request: request({ plate: plateRequest('linen-veil') }) }));
    expect(ingests.calls).toHaveLength(2);
    // The old plate stays on screen while the new one loads.
    expect(compositor.report().plateId).toBe('temple-dawn');
    const second = fakePlate('linen-veil');
    ingests.calls[1].resolve(second);
    await flush();

    compositor.prepare(frameInput({ request: request({ plate: plateRequest('linen-veil') }), nowMs: clock.now + PLATE_CROSSFADE_MS / 2 }));
    expect(compositor.report().plateId).toBe('linen-veil');
    expect(first.destroy).not.toHaveBeenCalled();
    compositor.prepare(frameInput({ request: request({ plate: plateRequest('linen-veil') }), nowMs: clock.now + PLATE_CROSSFADE_MS }));
    expect(first.destroy).toHaveBeenCalledTimes(1);
    expect(second.destroy).not.toHaveBeenCalled();
  });

  it('abandons a plate picked and then reverted before it loaded', async () => {
    const { compositor } = await build();
    compositor.prepare(frameInput({ request: request({ plate: plateRequest('temple-dawn') }) }));
    ingests.calls[0].resolve(fakePlate('temple-dawn'));
    await flush();
    compositor.prepare(frameInput({ request: request({ plate: plateRequest('linen-veil') }) }));
    expect(ingests.calls[1].deps.isCurrent()).toBe(true);
    compositor.prepare(frameInput({ request: request({ plate: plateRequest('temple-dawn') }) }));
    expect(ingests.calls[1].deps.isCurrent()).toBe(false);
    const late = fakePlate('linen-veil');
    ingests.calls[1].resolve(late);
    await flush();
    expect(late.destroy).toHaveBeenCalled();
    expect(compositor.report().plateId).toBe('temple-dawn');
  });

  it('fades the plate out and goes inactive when the plate is removed', async () => {
    const { compositor, textures } = await build();
    compositor.prepare(frameInput({ request: request({ plate: plateRequest() }) }));
    const plate = fakePlate('temple-dawn');
    ingests.calls[0].resolve(plate);
    await flush();
    expect(compositor.prepare(frameInput({ request: request({ plate: plateRequest() }) }))).toBe(true);
    const sceneTarget = textures.find((texture) => texture.label === 'Media scene target')!;

    expect(compositor.prepare(frameInput({ request: EMPTY_MEDIA_REQUEST }))).toBe(true);
    expect(compositor.report().plateId).toBeNull();
    expect(compositor.prepare(frameInput({ request: EMPTY_MEDIA_REQUEST, nowMs: clock.now + PLATE_CROSSFADE_MS }))).toBe(false);
    expect(plate.destroy).toHaveBeenCalled();
    expect(sceneTarget.destroy).toHaveBeenCalled();
  });

  it('reports a plate that cannot load and does not retry it every frame', async () => {
    const { compositor, onChange } = await build();
    const input = frameInput({ request: request({ plate: plateRequest() }) });
    compositor.prepare(input);
    ingests.calls[0].reject(new Error('404 backgrounds/temple-dawn-16x9.jpg'));
    await flush();
    expect(onChange).toHaveBeenCalled();
    expect(compositor.prepare(input)).toBe(false);
    expect(ingests.calls).toHaveLength(1);
    expect(compositor.report().reason).toContain('plate temple-dawn: 404');
  });

  it('samples the instructor with importExternalTexture once it has a frame', async () => {
    const { compositor, device } = await build();
    const waiting = fakeVideo({ readyState: 1 });
    expect(compositor.prepare(frameInput({ request: request({ video: underlay }), video: waiting }))).toBe(false);
    expect(compositor.report().video).toBe('waiting');

    const video = fakeVideo();
    expect(compositor.prepare(frameInput({ request: request({ video: underlay }), video }))).toBe(true);
    const { labels, passes } = encodeFrame(compositor);
    expect(device.importExternalTexture).toHaveBeenCalledWith(expect.objectContaining({ source: video }));
    expect(labels).toEqual(['backdrop', 'video', 'video', 'composite']);
    const down = [...passes[1].descriptor.colorAttachments][0]!;
    expect(down.view).toMatchObject({ label: 'Media instructor frame (downsampled)' });
    const over = [...passes[2].descriptor.colorAttachments][0]!;
    expect(over).toMatchObject({ view: presentView, loadOp: 'load' });
    expect(compositor.report().video).toBe('sampling');
    // A newly requested underlay starts at full strength, like the DOM copy it replaces.
    const params = new Float32Array(device.queue.writeBuffer.mock.calls.at(-1)![2] as ArrayBuffer);
    const index = MEDIA_PARAMS_LAYOUT.fields.find((field) => field.name === 'videoOpacity')!.offset / 4;
    expect(params[index]).toBeCloseTo(0.22);
  });

  it('does not re-import a paused clip every vsync', async () => {
    const { compositor, device } = await build();
    const video = fakeVideo({ paused: true, currentTime: 3 });
    const input = frameInput({ request: request({ video: underlay }), video });
    compositor.prepare(input);
    encodeFrame(compositor);
    compositor.prepare(input);
    const { labels } = encodeFrame(compositor);
    expect(device.importExternalTexture).toHaveBeenCalledTimes(1);
    expect(labels).toEqual(['backdrop', 'video', 'composite']);
    // Seeking while paused shows the new frame.
    (video as { currentTime: number }).currentTime = 4;
    compositor.prepare(input);
    encodeFrame(compositor);
    expect(device.importExternalTexture).toHaveBeenCalledTimes(2);
  });

  it('keeps the last frame when an import throws', async () => {
    const { compositor, device } = await build();
    const video = fakeVideo();
    const input = frameInput({ request: request({ video: underlay }), video });
    compositor.prepare(input);
    encodeFrame(compositor);
    device.importExternalTexture!.mockImplementationOnce(() => { throw new Error('decoder hiccup'); });
    compositor.prepare(input);
    const { labels } = encodeFrame(compositor);
    expect(labels).toEqual(['backdrop', 'video', 'composite']);
    expect(compositor.report().video).toBe('sampling');
  });

  it('lets the governor shed the video sample pass while the plate keeps compositing', async () => {
    const { compositor, device } = await build();
    const video = fakeVideo();
    compositor.prepare(frameInput({ request: request({ plate: plateRequest() }) }));
    ingests.calls[0].resolve(fakePlate('temple-dawn'));
    await flush();
    const both = request({ plate: plateRequest(), video: underlay });
    compositor.prepare(frameInput({ request: both, video }));
    expect(encodeFrame(compositor).labels).toEqual(['backdrop', 'video', 'video', 'composite']);

    compositor.prepare(frameInput({ request: both, video, videoSampleEnabled: false, dtSec: 5 }));
    expect(compositor.report().video).toBe('shed');
    const imports = device.importExternalTexture!.mock.calls.length;
    expect(encodeFrame(compositor).labels).toEqual(['backdrop', 'composite']);
    expect(device.importExternalTexture).toHaveBeenCalledTimes(imports);

    // Restored: it fades back in rather than popping.
    compositor.prepare(frameInput({ request: both, video, videoSampleEnabled: true }));
    expect(encodeFrame(compositor).labels).toEqual(['backdrop', 'video', 'video', 'composite']);
    const params = new Float32Array(device.queue.writeBuffer.mock.calls.at(-1)![2] as ArrayBuffer);
    const index = MEDIA_PARAMS_LAYOUT.fields.find((field) => field.name === 'videoOpacity')!.offset / 4;
    expect(params[index]).toBeGreaterThan(0);
    expect(params[index]).toBeLessThan(0.22 * 0.1);
  });

  it('releases every texture and ignores late plates once destroyed', async () => {
    const { compositor, textures } = await build();
    compositor.prepare(frameInput({ request: request({ plate: plateRequest() }) }));
    compositor.destroy();
    const late = fakePlate('temple-dawn');
    ingests.calls[0].resolve(late);
    await flush();
    expect(late.destroy).toHaveBeenCalled();
    expect(textures.find((texture) => texture.label === 'Media blank plate')!.destroy).toHaveBeenCalled();
    expect(compositor.prepare(frameInput({ request: request({ plate: plateRequest() }) }))).toBe(false);
    compositor.destroy();
  });
});
