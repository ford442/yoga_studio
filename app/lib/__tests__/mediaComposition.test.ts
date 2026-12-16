import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENVIRONMENT_BY_ID } from '../../data/environments';
import type { Environment } from '../../types/environment';
import { MEDIA_REPORT_OFF, type MediaCompositorReport } from '../../types/media';
import {
  CHAKRA_TINTS,
  THEME_TINTS,
  UNDERLAY_BLUR_CSS_PX,
  UNDERLAY_SATURATION,
  buildMediaRequest,
  buildUnderlayRequest,
  chakraTint,
  engineSupportsExternalTexture,
  plateKind,
  plateTints,
  resolveMediaOwnership,
  themeTint,
  tintCss,
  type MediaOwnershipInput,
} from '../mediaComposition';
import type { VisualMix } from '../visualComposition';

describe('tint tables', () => {
  it('render the exact rgba() strings EnvironmentBackground always drew', () => {
    expect(Object.values(THEME_TINTS).map(tintCss)).toEqual([
      'rgba(120, 90, 220, 0.22)',
      'rgba(220, 160, 60, 0.20)',
      'rgba(40, 140, 200, 0.22)',
      'rgba(72, 202, 228, 0.20)',
    ]);
    expect(Object.values(CHAKRA_TINTS).map(tintCss)).toEqual([
      'rgba(34, 211, 238, 0.18)',
      'rgba(168, 85, 247, 0.18)',
      'rgba(251, 146, 60, 0.18)',
      'rgba(139, 92, 246, 0.18)',
    ]);
  });

  it('fall back to the first entry for unknown indices', () => {
    expect(themeTint(9)).toBe(THEME_TINTS[0]);
    expect(chakraTint(-1)).toBe(CHAKRA_TINTS[0]);
  });
});

describe('plateTints', () => {
  it('splits a theme + chakra plate into two 160deg washes meeting at 55%', () => {
    const [theme, chakra] = plateTints({ tintByTheme: true, tintByChakra: true }, 2, 1);
    expect(theme.shape).toEqual({ kind: 'linear', angleDeg: 160, from: 0, to: 0.55 });
    expect(chakra.shape).toEqual({ kind: 'linear', angleDeg: 160, from: 1, to: 0.55 });
    expect(theme.rgb.map((c) => Math.round(c * 255))).toEqual([40, 140, 200]);
    expect(theme.alpha).toBe(0.22);
    expect(chakra.rgb.map((c) => Math.round(c * 255))).toEqual([168, 85, 247]);
  });

  it('turns the single-tint radial gradients into farthest-corner ellipses', () => {
    const [theme] = plateTints({ tintByTheme: true }, 0, 0);
    expect(theme.shape).toEqual({
      kind: 'radial',
      cx: 0.5,
      cy: 0.3,
      rx: expect.closeTo(0.5 * Math.SQRT2 * 0.7, 9),
      ry: expect.closeTo(0.7 * Math.SQRT2 * 0.7, 9),
    });
    const [chakra] = plateTints({ tintByChakra: true }, 0, 3);
    expect(chakra.shape).toMatchObject({ kind: 'radial', cx: 0.5, cy: 0.6 });
    expect(chakra.alpha).toBe(0.18);
    expect(plateTints({}, 0, 0)).toEqual([]);
  });
});

describe('plateKind', () => {
  it('classifies the active environment', () => {
    expect(plateKind(undefined, 1)).toBe('none');
    expect(plateKind(ENVIRONMENT_BY_ID.none, 1)).toBe('none');
    expect(plateKind(ENVIRONMENT_BY_ID['temple-dawn'], 0.5)).toBe('image');
    expect(plateKind(ENVIRONMENT_BY_ID['temple-dawn'], 0)).toBe('none');
    expect(plateKind({ id: 'linen-veil', gradientCss: 'linear-gradient(red, blue)' }, 0.5)).toBe('css-only');
  });
});

describe('resolveMediaOwnership', () => {
  const ready = (over: Partial<MediaCompositorReport> = {}): MediaCompositorReport => ({
    status: 'ready',
    externalTexture: true,
    plateId: 'temple-dawn',
    video: 'sampling',
    ...over,
  });
  const input = (over: Partial<MediaOwnershipInput> = {}): MediaOwnershipInput => ({
    rendererMode: 'webgpu',
    report: ready(),
    plate: 'image',
    underlayWanted: true,
    ...over,
  });
  const allDom = { request: { plate: false, video: false }, ownership: { plate: 'css', video: 'dom' }, sceneBlend: null };

  it('keeps everything in the DOM off WebGPU or without a working compositor', () => {
    expect(resolveMediaOwnership(input({ rendererMode: 'webgl2' }))).toEqual(allDom);
    expect(resolveMediaOwnership(input({ rendererMode: null }))).toEqual(allDom);
    expect(resolveMediaOwnership(input({ report: null }))).toEqual(allDom);
    expect(resolveMediaOwnership(input({ report: ready({ status: 'unavailable' }) }))).toEqual(allDom);
  });

  it('asks for nothing when there is nothing behind the scene', () => {
    expect(resolveMediaOwnership(input({ plate: 'none', underlayWanted: false }))).toEqual(allDom);
  });

  it('leaves the whole backdrop to the DOM when any layer cannot go to the GPU', () => {
    // A gradient-only plate is CSS; the underlay must stay with it.
    expect(resolveMediaOwnership(input({ plate: 'css-only' }))).toEqual(allDom);
    // No importExternalTexture: other engines keep the DOM underlay (and the plate with it).
    expect(resolveMediaOwnership(input({ report: ready({ externalTexture: false }) }))).toEqual(allDom);
  });

  it('requests the layers while building, but the DOM keeps drawing them', () => {
    const result = resolveMediaOwnership(input({ report: { ...MEDIA_REPORT_OFF, status: 'building', externalTexture: true } }));
    expect(result.request).toEqual({ plate: true, video: true });
    expect(result.ownership).toEqual({ plate: 'css', video: 'dom' });
    expect(result.sceneBlend).toBeNull();
  });

  it('hands each layer over once the GPU reports it on screen', () => {
    const platePending = resolveMediaOwnership(input({ report: ready({ plateId: null }) }));
    expect(platePending.ownership).toEqual({ plate: 'css', video: 'gpu' });
    expect(platePending.sceneBlend).toBeNull();

    const videoPending = resolveMediaOwnership(input({ report: ready({ video: 'waiting' }) }));
    expect(videoPending.ownership).toEqual({ plate: 'gpu', video: 'dom' });
    expect(videoPending.sceneBlend).toBeNull();

    const all = resolveMediaOwnership(input());
    expect(all.ownership).toEqual({ plate: 'gpu', video: 'gpu' });
    expect(all.sceneBlend).toBe('normal');
  });

  it('keeps the DOM underlay hidden while the governor has shed the sample pass', () => {
    const shed = resolveMediaOwnership(input({ report: ready({ video: 'shed' }) }));
    expect(shed.ownership.video).toBe('gpu');
    expect(shed.sceneBlend).toBe('normal');
  });

  it('owns a plate alone, or an underlay alone', () => {
    expect(resolveMediaOwnership(input({ underlayWanted: false, report: ready({ externalTexture: false, video: 'off' }) }))).toEqual({
      request: { plate: true, video: false },
      ownership: { plate: 'gpu', video: 'dom' },
      sceneBlend: 'normal',
    });
    expect(resolveMediaOwnership(input({ plate: 'none', report: ready({ plateId: null }) }))).toEqual({
      request: { plate: false, video: true },
      ownership: { plate: 'css', video: 'gpu' },
      sceneBlend: 'normal',
    });
  });
});

describe('buildMediaRequest', () => {
  const mix: Pick<VisualMix, 'plateOpacity' | 'plateGrade' | 'kenBurns' | 'video'> = {
    plateOpacity: 0.42,
    plateGrade: { color: 'rgba(40, 140, 200, 0.12)', alpha: 0.12 },
    kenBurns: true,
    video: { mode: 'underlay', pipSize: 'md', underlayOpacity: 0.22, brightness: 0.97 },
  };
  const env = ENVIRONMENT_BY_ID['temple-dawn'] as Environment;

  it('returns null when nothing is requested', () => {
    expect(buildMediaRequest({ env, mix, theme: 2, chakraPhase: 0, gpuComputeEnabled: true, request: { plate: false, video: false } })).toBeNull();
    expect(buildMediaRequest({ env: ENVIRONMENT_BY_ID.none, mix, theme: 2, chakraPhase: 0, gpuComputeEnabled: true, request: { plate: true, video: false } })).toBeNull();
  });

  it('describes the plate exactly as EnvironmentBackground draws it', () => {
    const request = buildMediaRequest({ env, mix, theme: 2, chakraPhase: 1, gpuComputeEnabled: false, request: { plate: true, video: false } });
    expect(request).not.toBeNull();
    const plate = request!.plate!;
    expect(plate.id).toBe('temple-dawn');
    expect(plate.imageSrc).toBe(env.imageSrc);
    expect(plate.opacity).toBe(0.42);
    expect(plate.blendMode).toBe(env.blendMode);
    expect(plate.kenBurns).toBe(Boolean(env.kenBurns));
    expect(plate.tints).toEqual(plateTints(env, 2, 1));
    expect(plate.grade.alpha).toBe(0.12);
    expect(plate.grade.rgb.map((c) => Math.round(c * 255))).toEqual([40, 140, 200]);
    expect(plate.averageLuminance).toBe(env.averageLuminance);
    expect(request!.video).toBeNull();
    expect(request!.gpuComputeEnabled).toBe(false);
  });

  it('turns Ken Burns off with the mix (reduced motion / lighter visuals)', () => {
    const request = buildMediaRequest({ env, mix: { ...mix, kenBurns: false }, theme: 0, chakraPhase: 0, gpuComputeEnabled: true, request: { plate: true, video: false } });
    expect(request!.plate!.kenBurns).toBe(false);
  });

  it('carries the underlay with the DOM filter values', () => {
    expect(buildUnderlayRequest(mix)).toEqual({
      opacity: 0.22,
      brightness: 0.97,
      saturation: UNDERLAY_SATURATION,
      blurCssPx: UNDERLAY_BLUR_CSS_PX,
      shade: 1,
    });
    const request = buildMediaRequest({ env, mix, theme: 0, chakraPhase: 0, gpuComputeEnabled: true, request: { plate: false, video: true } });
    expect(request).toEqual({ plate: null, video: buildUnderlayRequest(mix), gpuComputeEnabled: true });
  });
});

describe('engineSupportsExternalTexture', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is false without WebGPU', () => {
    vi.stubGlobal('GPUDevice', undefined);
    expect(engineSupportsExternalTexture()).toBe(false);
  });

  it('feature-detects importExternalTexture on the prototype', () => {
    class WithImport { importExternalTexture() { return null; } }
    vi.stubGlobal('GPUDevice', WithImport);
    expect(engineSupportsExternalTexture()).toBe(true);
    class WithoutImport {}
    vi.stubGlobal('GPUDevice', WithoutImport);
    expect(engineSupportsExternalTexture()).toBe(false);
  });
});
