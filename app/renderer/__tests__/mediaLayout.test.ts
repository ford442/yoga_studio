import { describe, expect, it } from 'vitest';
import { MEDIA_PARAMS_LAYOUT, buildMediaParams } from '../../lib/shaderContract';
import {
  BLEND_MODE_INDEX,
  KEN_BURNS_PERIOD_SEC,
  KEN_BURNS_STILL,
  VIDEO_UNDERLAY_ZOOM,
  buildMediaParamsValues,
  chooseCrop,
  coverScale,
  cubicBezier,
  kenBurnsAt,
  plateSources,
  plateUvTransform,
  smoothToward,
  tintShapeVec,
  videoUvTransform,
  type MediaFrameLayout,
} from '../compositor/mediaLayout';

describe('chooseCrop / plateSources', () => {
  it('follows the <picture> art direction', () => {
    expect(chooseCrop(9 / 16)).toBe('9x16');
    expect(chooseCrop(3 / 4)).toBe('9x16');
    expect(chooseCrop(1)).toBe('1x1');
    expect(chooseCrop(5 / 4)).toBe('1x1');
    expect(chooseCrop(16 / 9)).toBe('16x9');
  });

  it('tries avif, webp, then jpg, and falls back to the landscape master for other crops', () => {
    expect(plateSources('/backgrounds/temple-dawn-16x9.jpg', '16x9')).toEqual([
      '/backgrounds/temple-dawn-16x9.avif',
      '/backgrounds/temple-dawn-16x9.webp',
      '/backgrounds/temple-dawn-16x9.jpg',
    ]);
    expect(plateSources('/backgrounds/temple-dawn-16x9.jpg', '9x16')).toEqual([
      '/backgrounds/temple-dawn-9x16.avif',
      '/backgrounds/temple-dawn-9x16.webp',
      '/backgrounds/temple-dawn-9x16.jpg',
      '/backgrounds/temple-dawn-16x9.jpg',
    ]);
  });

  it('uses a non-conventional source as-is', () => {
    expect(plateSources('/backgrounds/custom.png', '1x1')).toEqual(['/backgrounds/custom.png']);
  });
});

describe('coverScale / plateUvTransform', () => {
  it('crops the axis that overflows, like object-cover', () => {
    // Wide box, square image: the image's height is cropped.
    expect(coverScale(2, 1)).toEqual([1, 0.5]);
    // Tall box, square image: the width is cropped.
    expect(coverScale(0.5, 1)).toEqual([0.5, 1]);
    expect(coverScale(0, 1)).toEqual([1, 1]);
  });

  it('centres the visible window and maps screen corners onto it', () => {
    const [sx, sy, ox, oy] = plateUvTransform(1600, 900, 1600, 900, { scale: 1, tx: 0, ty: 0 });
    expect([sx, sy, ox, oy]).toEqual([1, 1, 0, 0]);
    const wide = plateUvTransform(2000, 500, 1000, 1000, { scale: 1, tx: 0, ty: 0 });
    // Only the middle quarter of the square image's height is on screen.
    expect(wide[1]).toBeCloseTo(0.25);
    expect(wide[3]).toBeCloseTo(0.375);
    expect(wide[3] + wide[1]).toBeCloseTo(0.625);
  });

  it('matches CSS scale() translate() about the centre', () => {
    const frame = { scale: 1.1, tx: -0.02, ty: 0.01 };
    const [sx, sy, ox, oy] = plateUvTransform(1000, 1000, 1000, 1000, frame);
    // Screen point c (box units, centred) = s·(p + t) ⇒ p = c/s − t, uv = p + 0.5.
    for (const [cx, cy] of [[-0.5, -0.5], [0.5, 0.5], [0.1, -0.3]] as const) {
      const u = (cx + 0.5) * sx + ox;
      const v = (cy + 0.5) * sy + oy;
      expect(u).toBeCloseTo(cx / frame.scale - frame.tx + 0.5);
      expect(v).toBeCloseTo(cy / frame.scale - frame.ty + 0.5);
    }
  });

  it('zooms the underlay by scale-105', () => {
    const [sx] = videoUvTransform(1600, 900, 1600, 900);
    expect(sx).toBeCloseTo(1 / VIDEO_UNDERLAY_ZOOM);
  });
});

describe('Ken Burns', () => {
  it('starts at the first keyframe and is still when disabled', () => {
    expect(kenBurnsAt(0, true)).toEqual({ scale: 1.06, tx: 0, ty: 0 });
    expect(kenBurnsAt(37, false)).toBe(KEN_BURNS_STILL);
    expect(kenBurnsAt(Number.NaN, true)).toBe(KEN_BURNS_STILL);
  });

  it('reaches the middle keyframe halfway through and alternates back', () => {
    const middle = kenBurnsAt(KEN_BURNS_PERIOD_SEC / 2, true);
    expect(middle.scale).toBeCloseTo(1.12);
    expect(middle.tx).toBeCloseTo(-0.012);
    expect(kenBurnsAt(KEN_BURNS_PERIOD_SEC, true).scale).toBeCloseTo(1.08);
    // alternate: the second pass runs backwards.
    expect(kenBurnsAt(KEN_BURNS_PERIOD_SEC * 1.5, true).scale).toBeCloseTo(1.12);
    expect(kenBurnsAt(KEN_BURNS_PERIOD_SEC * 2, true).scale).toBeCloseTo(1.06);
  });

  it('eases per segment like CSS ease-in-out', () => {
    const ease = cubicBezier(0.42, 0, 0.58, 1);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(0.5)).toBeCloseTo(0.5);
    expect(ease(0.25)).toBeLessThan(0.25);
    expect(ease(0.75)).toBeGreaterThan(0.75);
  });
});

describe('smoothToward', () => {
  it('approaches the target frame-rate independently', () => {
    const once = smoothToward(0, 1, 0.1, 0.35);
    const twice = smoothToward(smoothToward(0, 1, 0.05, 0.35), 1, 0.05, 0.35);
    expect(once).toBeCloseTo(twice);
    expect(once).toBeCloseTo(1 - Math.exp(-0.1 / 0.35));
  });

  it('snaps without a usable delta', () => {
    expect(smoothToward(0.2, 0.8, 0, 0.35)).toBe(0.8);
    expect(smoothToward(0.2, 0.8, 0.1, 0)).toBe(0.8);
  });
});

describe('tintShapeVec', () => {
  it('passes radial ellipses through', () => {
    expect(tintShapeVec({ kind: 'radial', cx: 0.5, cy: 0.3, rx: 0.4, ry: 0.5 }, 1600, 900)).toEqual([0.5, 0.3, 0.4, 0.5]);
  });

  /** CSS linear-gradient position of a uv point (y down), independent of the implementation. */
  const cssPosition = (angleDeg: number, width: number, height: number, u: number, v: number) => {
    const a = (angleDeg * Math.PI) / 180;
    const length = Math.abs(width * Math.sin(a)) + Math.abs(height * Math.cos(a));
    return 0.5 + ((u - 0.5) * width * Math.sin(a) - (v - 0.5) * height * Math.cos(a)) / length;
  };

  it.each([
    [160, 1600, 900],
    [160, 390, 844],
    [90, 1000, 1000],
    [215, 1280, 720],
  ])('resolves a %ddeg wash for a %dx%d box like the CSS gradient line', (angleDeg, width, height) => {
    const from = 0;
    const to = 0.55;
    const [gx, gy, z, w] = tintShapeVec({ kind: 'linear', angleDeg, from, to }, width, height);
    expect(w).toBe(-1);
    for (const [u, v] of [[0, 0], [1, 1], [0.5, 0.5], [0.2, 0.9], [0.8, 0.1]] as const) {
      const t = cssPosition(angleDeg, width, height, u, v);
      const expected = Math.min(1, Math.max(0, (t - to) / (from - to)));
      expect(Math.min(1, Math.max(0, u * gx + v * gy + z))).toBeCloseTo(expected, 6);
    }
  });

  it('puts the full theme colour at the 160deg start corner and the chakra colour at the end', () => {
    const theme = tintShapeVec({ kind: 'linear', angleDeg: 160, from: 0, to: 0.55 }, 1600, 900);
    const chakra = tintShapeVec({ kind: 'linear', angleDeg: 160, from: 1, to: 0.55 }, 1600, 900);
    const reach = (s: readonly number[], u: number, v: number) => Math.min(1, Math.max(0, u * s[0] + v * s[1] + s[2]));
    expect(reach(theme, 0, 0)).toBeCloseTo(1);
    expect(reach(theme, 1, 1)).toBe(0);
    expect(reach(chakra, 1, 1)).toBeCloseTo(1);
    expect(reach(chakra, 0, 0)).toBe(0);
  });
});

describe('buildMediaParamsValues', () => {
  const look: NonNullable<MediaFrameLayout['look']> = {
    blendMode: 'soft-light',
    kenBurns: false,
    tints: [
      { rgb: [0.5, 0.4, 0.9], alpha: 0.22, shape: { kind: 'radial', cx: 0.5, cy: 0.3, rx: 0.5, ry: 0.69 } },
      { rgb: [0.1, 0.8, 0.9], alpha: 0.18, shape: { kind: 'linear', angleDeg: 160, from: 1, to: 0.55 } },
    ],
    grade: { rgb: [0.4, 0.3, 0.8], alpha: 0.3 },
  };
  const base: MediaFrameLayout = {
    width: 1600,
    height: 900,
    devicePixelRatio: 2,
    timeSec: 0,
    current: { width: 1600, height: 900, opacity: 0.8 },
    previous: null,
    presence: 1,
    look,
    scrimOpacity: 0.3,
    video: null,
  };

  it('packs the plate, tints and grade', () => {
    const values = buildMediaParamsValues(base);
    expect(values.plateUv).toEqual([1 / 1.08, 1 / 1.08, 0.5 - 0.5 / 1.08, 0.5 - 0.5 / 1.08]);
    expect(values.plateOpacity).toBe(0.8);
    expect(values.prevPlateOpacity).toBe(0);
    expect(values.tintA).toEqual([0.5, 0.4, 0.9, 0.22]);
    expect(values.tintAShape).toEqual([0.5, 0.3, 0.5, 0.69]);
    expect(values.tintBShape[3]).toBe(-1);
    expect(values.grade).toEqual([0.4, 0.3, 0.8, 0.3]);
    expect(values.blendMode).toBe(BLEND_MODE_INDEX['soft-light']);
    expect(values.scrimOpacity).toBe(0.3);
    expect(values.frameShade).toBe(1);
    expect(values.videoOpacity).toBe(0);
    expect(buildMediaParams(values).byteLength).toBe(MEDIA_PARAMS_LAYOUT.size);
  });

  it('scales the plate washes by presence while plates fade', () => {
    const values = buildMediaParamsValues({ ...base, presence: 0.5 });
    expect(values.tintA[3]).toBeCloseTo(0.11);
    expect(values.grade[3]).toBeCloseTo(0.15);
    expect(values.scrimOpacity).toBeCloseTo(0.15);
    expect(values.frameShade).toBe(0.5);
  });

  it('fills unused tint slots with nothing', () => {
    const values = buildMediaParamsValues({ ...base, look: { ...look, tints: [] } });
    expect(values.tintA).toEqual([0, 0, 0, 0]);
    expect(values.tintB).toEqual([0, 0, 0, 0]);
  });

  it('packs the underlay with its visibility and DPR-scaled blur', () => {
    const values = buildMediaParamsValues({
      ...base,
      current: null,
      look: null,
      presence: 0,
      video: { opacity: 0.22, brightness: 0.95, saturation: 0.75, blurCssPx: 12, shade: 1, width: 1280, height: 720, visibility: 0.5 },
    });
    expect(values.videoOpacity).toBeCloseTo(0.11);
    expect(values.videoShade).toBeCloseTo(0.5);
    expect(values.videoBlurPx).toBe(24);
    expect(values.videoSaturation).toBe(0.75);
    expect(values.videoBrightness).toBe(0.95);
    expect(values.grade).toEqual([0, 0, 0, 0]);
    expect(values.blendMode).toBe(0);
    expect(values.plateUv).toEqual([1, 1, 0, 0]);
  });
});
