/**
 * GPU media compositor (issue #110): the environment plate, the instructor
 * underlay and the technique's scene as one image on the one WebGPU canvas.
 *
 * Frame order when it is active (anything to draw behind the scene):
 *
 *   scene passes (scene, field, overlay…) → offscreen scene target
 *   backdrop   → canvas   plates + tints + grade + vignette   (clear)
 *   video-down → 1/8 res  instructor frame (importExternalTexture)
 *   video      → canvas   blurred underlay, premultiplied over
 *   composite  → canvas   scene target, screen blend
 *
 * When there is nothing behind the scene the compositor is inactive and the
 * frame is exactly the pre-compositor `scene → overlay` straight to the
 * canvas — no extra target, no extra pass.
 *
 * Built lazily by the WebGPU backend; any failure here disables only the
 * compositor (the page falls back to the CSS/DOM layers), never the session.
 */

import { isGpuComputeDisabled, staticLevelsFor, type GpuChoreExecutor } from '../../lib/gpuChores';
import { monotonicNow } from '../../lib/monotonicClock';
import { buildMediaParams, MEDIA_PARAMS_LAYOUT, mediaBindingIndex } from '../../lib/shaderContract';
import type { MediaCompositorReport, MediaPlateRequest, MediaRequest, MediaVideoRequest } from '../../types/media';
import { createWithValidationScope, GpuStageError } from '../gpuValidation';
import type { FramePass, PassFrame } from '../passes/types';
import { buildMediaParamsValues, easeInOut, smoothToward, type MediaFrameLayout } from './mediaLayout';
import {
  MEDIA_ENTRY_POINTS,
  MEDIA_MODULE,
  MEDIA_PASS_LABELS,
  MEDIA_PLATE_FORMAT,
  MEDIA_VIDEO_DOWNSAMPLE,
  MEDIA_VIDEO_FORMAT,
  OPACITY_SMOOTHING_SEC,
  PLATE_CROSSFADE_MS,
  PREMULTIPLIED_OVER_BLEND,
  SCREEN_BLEND,
} from './mediaPasses';
import { ingestPlate, PlateIngestCancelled, type IngestedPlate } from './plateIngest';

export const MEDIA_GROUP_INDEX = 1;
export const MEDIA_TEXTURES_GROUP_INDEX = 2;
/** The page base colour (#05010a); the backdrop clears to it. */
export const MEDIA_BASE_COLOR: GPUColor = [5 / 255, 1 / 255, 10 / 255, 1];
/** Below this the outgoing video / plate counts as gone. */
const VISIBLE_EPSILON = 0.002;

export class MediaCompositorUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaCompositorUnavailableError';
  }
}

export interface MediaCompositorDeps {
  device: GPUDevice;
  /** Group-0 uniforms layout shared with the scene/overlay passes. */
  uniformsLayout: GPUBindGroupLayout;
  /** Canvas format; the scene target uses it too, so every scene pipeline draws into it unchanged. */
  swapFormat: GPUTextureFormat;
  /** Fetch + `@include`-compose a public WGSL module. */
  loadSource: (publicPath: string) => Promise<string>;
  resolveUrl: (publicPath: string) => string;
  /** gpu-chores' WebGPU tier for the plate grade (borrows the renderer's device). */
  executor: GpuChoreExecutor;
  /** A plate ingest settled (ready or failed): report and redraw. */
  onChange?: () => void;
  fetchImpl?: typeof fetch;
}

export interface MediaFrameInput {
  request: MediaRequest | null;
  /** The instructor `<video>` React registered (front clip, or the outgoing one until it is ready). */
  video: HTMLVideoElement | null;
  /** Uniform `time` (Ken Burns phase). */
  timeSec: number;
  /** Monotonic ms (cross-fades). */
  nowMs: number;
  dtSec: number;
  width: number;
  height: number;
  /** Canvas pixels per CSS pixel (DPR × governor scale). */
  devicePixelRatio: number;
  /** Governor: may the video sample pass run? */
  videoSampleEnabled: boolean;
}

export interface MediaCompositor {
  /** The device can import `HTMLVideoElement` frames. */
  readonly externalTexture: boolean;
  /** backdrop, video-down, video, composite — append after the scene passes. */
  readonly passes: readonly FramePass[];
  /** Resolve this frame. True = the media passes run and the scene must render into `sceneTargetView()`. */
  prepare(input: MediaFrameInput): boolean;
  sceneTargetView(): GPUTextureView;
  /** Uniform write + per-frame bind groups (imports the instructor frame). Call before encoding. */
  writeFrame(): void;
  report(): Omit<MediaCompositorReport, 'status'>;
  /** A plate ingest is in flight (readback captures wait for it). */
  pending(): boolean;
  destroy(): void;
}

interface Target {
  texture: GPUTexture;
  view: GPUTextureView;
  width: number;
  height: number;
}

interface ShownPlate {
  plate: IngestedPlate;
  /** Monotonic ms the cross-fade started. */
  since: number;
  /** Visibility at the moment it started fading out (previous plates only). */
  from: number;
}

async function compileModule(device: GPUDevice, code: string): Promise<GPUShaderModule> {
  return createWithValidationScope(device, 'module', async () => {
    const created = device.createShaderModule({ label: 'Media composite module', code });
    const info = typeof created.getCompilationInfo === 'function' ? await created.getCompilationInfo() : null;
    const error = info ? Array.from(info.messages).find((message) => message.type === 'error') : undefined;
    if (error) throw new GpuStageError('module', `composite.wgsl ${error.lineNum}:${error.linePos} ${error.message}`);
    return created;
  });
}

const renderPipeline = (device: GPUDevice, descriptor: GPURenderPipelineDescriptor) =>
  createWithValidationScope(device, 'pipeline', () =>
    typeof device.createRenderPipelineAsync === 'function'
      ? device.createRenderPipelineAsync(descriptor)
      : device.createRenderPipeline(descriptor),
  );

const textureEntry = (name: Parameters<typeof mediaBindingIndex>[0], sampleType: GPUTextureSampleType): GPUBindGroupLayoutEntry => ({
  binding: mediaBindingIndex(name),
  visibility: GPUShaderStage.FRAGMENT,
  texture: { sampleType },
});

export function supportsExternalTexture(device: GPUDevice): boolean {
  return typeof (device as Partial<GPUDevice>).importExternalTexture === 'function';
}

/** Build every compositor pipeline, or throw `MediaCompositorUnavailableError`. */
export async function createMediaCompositor(deps: MediaCompositorDeps): Promise<MediaCompositor> {
  const { device, uniformsLayout, swapFormat } = deps;
  const externalTexture = supportsExternalTexture(device);
  const created: Array<{ destroy(): void }> = [];
  const track = <T extends { destroy(): void }>(resource: T): T => {
    created.push(resource);
    return resource;
  };
  const destroyAll = () => {
    for (const resource of created.splice(0)) {
      try { resource.destroy(); } catch { /* device already gone */ }
    }
  };

  let shaderModule: GPUShaderModule;
  let pipelines: {
    backdrop: GPURenderPipeline;
    video: GPURenderPipeline;
    composite: GPURenderPipeline;
    videoDown: GPURenderPipeline | null;
  };
  let layouts: {
    media: GPUBindGroupLayout;
    backdrop: GPUBindGroupLayout;
    videoDown: GPUBindGroupLayout | null;
    video: GPUBindGroupLayout;
    composite: GPUBindGroupLayout;
  };
  try {
    shaderModule = await compileModule(device, await deps.loadSource(MEDIA_MODULE));
    layouts = {
      media: device.createBindGroupLayout({
        label: 'Media params layout',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform', minBindingSize: MEDIA_PARAMS_LAYOUT.size },
          },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ],
      }),
      backdrop: device.createBindGroupLayout({
        label: 'Media backdrop textures',
        entries: [textureEntry('plateTex', 'float'), textureEntry('prevPlateTex', 'float')],
      }),
      videoDown: externalTexture
        ? device.createBindGroupLayout({
          label: 'Media instructor frame',
          entries: [{ binding: mediaBindingIndex('videoTex'), visibility: GPUShaderStage.FRAGMENT, externalTexture: {} }],
        })
        : null,
      video: device.createBindGroupLayout({ label: 'Media underlay texture', entries: [textureEntry('videoSmallTex', 'float')] }),
      composite: device.createBindGroupLayout({ label: 'Media scene texture', entries: [textureEntry('sceneTex', 'unfilterable-float')] }),
    };
    const pipelineLayout = (label: string, textures: GPUBindGroupLayout) =>
      device.createPipelineLayout({ label, bindGroupLayouts: [uniformsLayout, layouts.media, textures] });
    const describe = (
      label: string,
      textures: GPUBindGroupLayout,
      entryPoint: string,
      format: GPUTextureFormat,
      blend?: GPUBlendState,
    ): GPURenderPipelineDescriptor => ({
      label,
      layout: pipelineLayout(`${label} layout`, textures),
      vertex: { module: shaderModule, entryPoint: MEDIA_ENTRY_POINTS.vertex },
      fragment: { module: shaderModule, entryPoint, targets: [{ format, ...(blend ? { blend } : {}) }] },
      primitive: { topology: 'triangle-list' },
    });
    // Error scopes are a per-device stack: create one at a time.
    const backdrop = await renderPipeline(device, describe('Media backdrop pipeline', layouts.backdrop, MEDIA_ENTRY_POINTS.fragment.backdrop, swapFormat));
    const video = await renderPipeline(device, describe('Media underlay pipeline', layouts.video, MEDIA_ENTRY_POINTS.fragment.video, swapFormat, PREMULTIPLIED_OVER_BLEND));
    const composite = await renderPipeline(device, describe('Media composite pipeline', layouts.composite, MEDIA_ENTRY_POINTS.fragment.composite, swapFormat, SCREEN_BLEND));
    const videoDown = layouts.videoDown
      ? await renderPipeline(device, describe('Media instructor downsample pipeline', layouts.videoDown, MEDIA_ENTRY_POINTS.fragment.videoDown, MEDIA_VIDEO_FORMAT))
      : null;
    pipelines = { backdrop, video, composite, videoDown };
  } catch (error) {
    destroyAll();
    throw new MediaCompositorUnavailableError(error instanceof Error ? error.message : String(error));
  }

  const paramsBuffer = track(device.createBuffer({
    label: 'Media params',
    size: MEDIA_PARAMS_LAYOUT.size,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  }));
  const sampler = device.createSampler({
    label: 'Media sampler',
    minFilter: 'linear',
    magFilter: 'linear',
    mipmapFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
  });
  const mediaGroup = device.createBindGroup({
    label: 'Media params group',
    layout: layouts.media,
    entries: [
      { binding: 0, resource: { buffer: paramsBuffer } },
      { binding: 1, resource: sampler },
    ],
  });
  // Stand-in for an absent plate: both plate bindings are always bound.
  const blank = track(device.createTexture({
    label: 'Media blank plate',
    size: { width: 1, height: 1 },
    format: MEDIA_PLATE_FORMAT,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  }));
  device.queue.writeTexture({ texture: blank }, new Uint8Array([5, 1, 10, 255]), { bytesPerRow: 4 }, { width: 1, height: 1 });
  const blankView = blank.createView();
  const executor = deps.executor;

  // --- state -------------------------------------------------------------
  let destroyed = false;
  let current: ShownPlate | null = null;
  let previous: ShownPlate | null = null;
  let loading: { id: string; generation: number } | null = null;
  let ingestGeneration = 0;
  let failed: { id: string; reason: string } | null = null;
  let lastLook: MediaPlateRequest | null = null;
  let plateOpacity = 0;
  let snapOpacity = false;
  let lastVideo: MediaVideoRequest | null = null;
  let videoVisibility = 0;
  /** The page asked for the underlay last frame (shed or not). */
  let videoWanted = false;
  let videoShed = false;
  let hasVideoFrame = false;
  let videoFrameNow = false;
  let wantsVideoFrame = false;
  let videoElement: HTMLVideoElement | null = null;
  /** The frame last downsampled: a paused clip isn't re-imported every vsync. */
  let sampled: { element: HTMLVideoElement; time: number } | null = null;
  let videoDims: [number, number] = [16, 9];
  let active = false;
  let frameLayout: MediaFrameLayout | null = null;
  let sceneTarget: Target | null = null;
  let videoSmall: Target | null = null;
  let backdropGroup: { group: GPUBindGroup; current: GPUTextureView; previous: GPUTextureView } | null = null;
  let videoGroup: { group: GPUBindGroup; view: GPUTextureView } | null = null;
  let compositeGroup: { group: GPUBindGroup; view: GPUTextureView } | null = null;
  let frameVideoGroup: GPUBindGroup | null = null;

  const ensureTarget = (
    target: Target | null,
    width: number,
    height: number,
    format: GPUTextureFormat,
    label: string,
  ): Target => {
    if (target && target.width === width && target.height === height) return target;
    try { target?.texture.destroy(); } catch { /* already gone */ }
    const texture = device.createTexture({
      label,
      size: { width, height },
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    return { texture, view: texture.createView(), width, height };
  };

  const startIngest = (request: MediaPlateRequest, aspect: number, gpuComputeEnabled: boolean) => {
    const generation = ++ingestGeneration;
    loading = { id: request.id, generation };
    const isCurrent = () => !destroyed && generation === ingestGeneration;
    ingestPlate(request, aspect, {
      device,
      executor,
      gpuComputeDisabled: isGpuComputeDisabled(gpuComputeEnabled),
      resolveUrl: deps.resolveUrl,
      isCurrent,
      fetchImpl: deps.fetchImpl,
    }).then(
      (plate) => {
        if (!isCurrent()) {
          plate.destroy();
          return;
        }
        loading = null;
        failed = null;
        const now = monotonicNow();
        // Nothing on screen yet (first plate, or handing over from the CSS
        // plate): appear at once, like the <img> does. Otherwise cross-fade.
        const instant = current === null && previous === null;
        if (current) retire(current, now);
        current = { plate, since: instant ? now - PLATE_CROSSFADE_MS : now, from: 1 };
        snapOpacity = instant;
        deps.onChange?.();
      },
      (error: unknown) => {
        if (error instanceof PlateIngestCancelled || !isCurrent()) return;
        loading = null;
        const reason = error instanceof Error ? error.message : String(error);
        console.warn(`[media] plate ${request.id} unavailable on the GPU:`, reason);
        failed = { id: request.id, reason };
        deps.onChange?.();
      },
    );
  };

  /** Move a shown plate to the fade-out slot at whatever visibility it has now. */
  const retire = (shown: ShownPlate, now: number) => {
    const visibility = shown === current ? easeInOut(Math.min(1, (now - shown.since) / PLATE_CROSSFADE_MS)) : 0;
    if (previous) previous.plate.destroy();
    previous = { plate: shown.plate, since: now, from: visibility };
  };

  const fadeIn = (shown: ShownPlate | null, now: number) =>
    shown ? easeInOut(Math.min(1, Math.max(0, (now - shown.since) / PLATE_CROSSFADE_MS))) : 0;

  const fadeOut = (shown: ShownPlate | null, now: number) =>
    shown ? shown.from * (1 - easeInOut(Math.min(1, Math.max(0, (now - shown.since) / PLATE_CROSSFADE_MS)))) : 0;

  const passFor = (
    label: string,
    enabled: () => boolean,
    encode: (encoder: GPUCommandEncoder, frame: PassFrame) => void,
  ): FramePass => ({ label, enabled: () => !destroyed && active && enabled(), encode });

  const drawFullscreen = (
    pass: GPURenderPassEncoder,
    pipeline: GPURenderPipeline,
    frame: PassFrame,
    textures: GPUBindGroup,
  ) => {
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, frame.uniforms);
    pass.setBindGroup(MEDIA_GROUP_INDEX, mediaGroup);
    pass.setBindGroup(MEDIA_TEXTURES_GROUP_INDEX, textures);
    pass.draw(3);
    pass.end();
  };

  const backdropPass = passFor(MEDIA_PASS_LABELS.backdrop, () => backdropGroup !== null, (encoder, frame) => {
    const timestampWrites = frame.timestampWrites(MEDIA_PASS_LABELS.backdrop);
    const pass = encoder.beginRenderPass({
      label: 'Media backdrop pass',
      colorAttachments: [{ view: frame.presentView, clearValue: MEDIA_BASE_COLOR, loadOp: 'clear', storeOp: 'store' }],
      ...(timestampWrites ? { timestampWrites } : {}),
    });
    drawFullscreen(pass, pipelines.backdrop, frame, backdropGroup!.group);
  });

  const videoDownPass = passFor(
    MEDIA_PASS_LABELS.video,
    () => videoFrameNow && frameVideoGroup !== null && videoSmall !== null && pipelines.videoDown !== null,
    (encoder, frame) => {
      const timestampWrites = frame.timestampWrites(MEDIA_PASS_LABELS.video);
      const pass = encoder.beginRenderPass({
        label: 'Media instructor downsample pass',
        colorAttachments: [{ view: videoSmall!.view, clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' }],
        ...(timestampWrites ? { timestampWrites } : {}),
      });
      drawFullscreen(pass, pipelines.videoDown!, frame, frameVideoGroup!);
      hasVideoFrame = true;
    },
  );

  const videoPass = passFor(
    MEDIA_PASS_LABELS.video,
    () => videoVisibility > VISIBLE_EPSILON && videoGroup !== null && (videoFrameNow || hasVideoFrame),
    (encoder, frame) => {
      const timestampWrites = frame.timestampWrites(MEDIA_PASS_LABELS.video);
      const pass = encoder.beginRenderPass({
        label: 'Media underlay pass',
        colorAttachments: [{ view: frame.presentView, loadOp: 'load', storeOp: 'store' }],
        ...(timestampWrites ? { timestampWrites } : {}),
      });
      drawFullscreen(pass, pipelines.video, frame, videoGroup!.group);
    },
  );

  const compositePass = passFor(MEDIA_PASS_LABELS.composite, () => compositeGroup !== null, (encoder, frame) => {
    const timestampWrites = frame.timestampWrites(MEDIA_PASS_LABELS.composite);
    const pass = encoder.beginRenderPass({
      label: 'Media composite pass',
      colorAttachments: [{ view: frame.presentView, loadOp: 'load', storeOp: 'store' }],
      ...(timestampWrites ? { timestampWrites } : {}),
    });
    drawFullscreen(pass, pipelines.composite, frame, compositeGroup!.group);
  });

  /** Nothing behind the scene: hand the offscreen targets' memory back. */
  const releaseTargets = () => {
    for (const target of [sceneTarget, videoSmall]) {
      try { target?.texture.destroy(); } catch { /* already gone */ }
    }
    sceneTarget = null;
    videoSmall = null;
    compositeGroup = null;
    videoGroup = null;
    hasVideoFrame = false;
    sampled = null;
  };

  const destroyTextures = () => {
    releaseTargets();
    current?.plate.destroy();
    previous?.plate.destroy();
    current = null;
    previous = null;
  };

  return {
    externalTexture,
    passes: [backdropPass, videoDownPass, videoPass, compositePass],

    prepare(input) {
      if (destroyed) return false;
      const now = input.nowMs;
      const request = input.request;
      const plateRequest = request?.plate ?? null;
      const wantedId = plateRequest?.id ?? null;

      // --- plate state machine ---------------------------------------------
      if (wantedId === null) {
        if (current) {
          retire(current, now);
          current = null;
        }
        if (loading) {
          ingestGeneration += 1;
          loading = null;
        }
      } else if (current?.plate.id === wantedId) {
        if (loading) {
          // Picked a plate, then went back before it loaded.
          ingestGeneration += 1;
          loading = null;
        }
      } else if (loading?.id !== wantedId && failed?.id !== wantedId) {
        startIngest(plateRequest!, input.width / Math.max(1, input.height), request!.gpuComputeEnabled);
      }
      if (plateRequest) lastLook = plateRequest;
      if (previous && now - previous.since >= PLATE_CROSSFADE_MS) {
        previous.plate.destroy();
        previous = null;
      }
      const opacityTarget = plateRequest?.opacity ?? plateOpacity;
      plateOpacity = snapOpacity ? opacityTarget : smoothToward(plateOpacity, opacityTarget, input.dtSec, OPACITY_SMOOTHING_SEC);
      snapOpacity = false;
      const currentVisibility = fadeIn(current, now);
      const previousVisibility = fadeOut(previous, now);
      const presence = Math.min(1, currentVisibility + previousVisibility);

      // --- instructor underlay ---------------------------------------------
      const videoRequest = request?.video ?? null;
      if (videoRequest) lastVideo = videoRequest;
      videoShed = videoRequest !== null && !input.videoSampleEnabled;
      const videoTarget = videoRequest && input.videoSampleEnabled && pipelines.videoDown ? 1 : 0;
      // A newly requested underlay appears at full strength with its first
      // frame, as the DOM <video> it takes over from does; only the governor's
      // shed / restore of a running underlay fades.
      videoVisibility = videoTarget === 1 && !videoWanted
        ? 1
        : smoothToward(videoVisibility, videoTarget, input.dtSec, OPACITY_SMOOTHING_SEC);
      videoWanted = videoRequest !== null;
      if (videoTarget === 0 && videoVisibility < VISIBLE_EPSILON) {
        videoVisibility = 0;
        hasVideoFrame = false;
      }
      const video = input.video;
      // HAVE_CURRENT_DATA: there is a frame to import. React keeps decode and sync.
      const ready =
        videoTarget === 1 &&
        video !== null &&
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        video.videoHeight > 0;
      if (ready) videoDims = [video.videoWidth, video.videoHeight];
      const videoOn = videoVisibility > VISIBLE_EPSILON && (hasVideoFrame || ready);

      active = current !== null || previous !== null || videoOn;
      if (!active) {
        frameLayout = null;
        releaseTargets();
        return false;
      }

      const width = Math.max(1, Math.floor(input.width));
      const height = Math.max(1, Math.floor(input.height));
      const levels = current?.plate.levels ?? previous?.plate.levels ?? staticLevelsFor(lastLook?.averageLuminance);
      frameLayout = {
        width,
        height,
        devicePixelRatio: input.devicePixelRatio,
        timeSec: input.timeSec,
        current: current ? { width: current.plate.width, height: current.plate.height, opacity: plateOpacity * currentVisibility } : null,
        previous: previous ? { width: previous.plate.width, height: previous.plate.height, opacity: plateOpacity * previousVisibility } : null,
        presence,
        look: current || previous ? lastLook : null,
        scrimOpacity: levels.scrimOpacity,
        video: videoOn && lastVideo
          ? { ...lastVideo, width: videoDims[0], height: videoDims[1], visibility: videoVisibility }
          : null,
      };
      sceneTarget = ensureTarget(sceneTarget, width, height, swapFormat, 'Media scene target');
      if (videoOn) {
        const before = videoSmall;
        videoSmall = ensureTarget(
          videoSmall,
          Math.ceil(width / MEDIA_VIDEO_DOWNSAMPLE),
          Math.ceil(height / MEDIA_VIDEO_DOWNSAMPLE),
          MEDIA_VIDEO_FORMAT,
          'Media instructor frame (downsampled)',
        );
        if (videoSmall !== before) {
          hasVideoFrame = false;
          sampled = null;
        }
      }
      // Session paused: the downsampled frame is still the right one, don't re-import it every vsync.
      const unchanged =
        hasVideoFrame && video !== null && video.paused &&
        sampled?.element === video && sampled.time === video.currentTime;
      wantsVideoFrame = ready && videoOn && !unchanged;
      videoElement = wantsVideoFrame ? video : null;
      return true;
    },

    sceneTargetView() {
      if (!sceneTarget) throw new Error('media compositor: no scene target (prepare() returned false)');
      return sceneTarget.view;
    },

    writeFrame() {
      videoFrameNow = false;
      frameVideoGroup = null;
      if (!active || !frameLayout) return;
      device.queue.writeBuffer(paramsBuffer, 0, buildMediaParams(buildMediaParamsValues(frameLayout)));

      const currentView = current?.plate.view ?? blankView;
      const previousView = previous?.plate.view ?? blankView;
      if (!backdropGroup || backdropGroup.current !== currentView || backdropGroup.previous !== previousView) {
        backdropGroup = {
          current: currentView,
          previous: previousView,
          group: device.createBindGroup({
            label: 'Media backdrop textures',
            layout: layouts.backdrop,
            entries: [
              { binding: mediaBindingIndex('plateTex'), resource: currentView },
              { binding: mediaBindingIndex('prevPlateTex'), resource: previousView },
            ],
          }),
        };
      }
      if (sceneTarget && compositeGroup?.view !== sceneTarget.view) {
        compositeGroup = {
          view: sceneTarget.view,
          group: device.createBindGroup({
            label: 'Media scene texture',
            layout: layouts.composite,
            entries: [{ binding: mediaBindingIndex('sceneTex'), resource: sceneTarget.view }],
          }),
        };
      }
      if (videoSmall && videoGroup?.view !== videoSmall.view) {
        videoGroup = {
          view: videoSmall.view,
          group: device.createBindGroup({
            label: 'Media underlay texture',
            layout: layouts.video,
            entries: [{ binding: mediaBindingIndex('videoSmallTex'), resource: videoSmall.view }],
          }),
        };
      }
      // The external texture expires with this task: import, bind, encode, submit — all this frame.
      if (wantsVideoFrame && videoElement && layouts.videoDown) {
        try {
          const frameTexture = device.importExternalTexture({ label: 'Media instructor frame', source: videoElement });
          frameVideoGroup = device.createBindGroup({
            label: 'Media instructor frame',
            layout: layouts.videoDown,
            entries: [{ binding: mediaBindingIndex('videoTex'), resource: frameTexture }],
          });
          videoFrameNow = true;
          sampled = { element: videoElement, time: videoElement.currentTime };
        } catch (error) {
          // A frame that can't be imported (decoder hiccup, seek) keeps the last one on screen.
          if (!hasVideoFrame) console.warn('[media] instructor frame not importable yet:', error);
        }
      }
    },

    report() {
      const videoRequested = lastVideo !== null && videoVisibility > 0;
      return {
        externalTexture,
        plateId: current?.plate.id ?? null,
        ...(current
          ? {
            grade: {
              backend: current.plate.gradeBackend,
              reason: current.plate.gradeReason,
              lift: current.plate.curve.lift,
              ceiling: current.plate.curve.ceiling,
            },
          }
          : {}),
        ...(failed ? { reason: `plate ${failed.id}: ${failed.reason}` } : {}),
        video: videoShed ? 'shed' : !videoRequested ? 'off' : hasVideoFrame || videoFrameNow ? 'sampling' : 'waiting',
      };
    },

    pending() {
      return loading !== null;
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      ingestGeneration += 1;
      destroyTextures();
      destroyAll();
    },
  };
}

/** For tests: the request shape with nothing to draw. */
export const EMPTY_MEDIA_REQUEST: MediaRequest = { plate: null, video: null, gpuComputeEnabled: true };
