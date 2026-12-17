import { describe, expect, it } from 'vitest';
import { HISTOGRAM_BINS, meanLumaFromBins, type HistogramResult } from '../gpuChores';
import {
  applyGradeCurve,
  buildGradeLut,
  derivePlateGrade,
  IDENTITY_GRADE,
  isIdentityLut,
  MAX_HOLD,
  MAX_LIFT,
} from '../plateGrade';

/** A histogram whose pixels are spread evenly over [lo, hi] (0..1 luma). */
function spreadHistogram(lo: number, hi: number, total = 10_000): HistogramResult {
  const bins = new Uint32Array(HISTOGRAM_BINS);
  const first = Math.round(lo * 255);
  const last = Math.round(hi * 255);
  const span = last - first + 1;
  for (let bin = first; bin <= last; bin += 1) bins[bin] = Math.floor(total / span);
  const counted = bins.reduce((sum, count) => sum + count, 0);
  return { bins, total: counted, meanLuma: meanLumaFromBins(bins, counted) };
}

describe('derivePlateGrade', () => {
  it('leaves a full-range mid plate alone', () => {
    // Mean 0.25: the mixer was tuned on plates like this one ungraded.
    const curve = derivePlateGrade(spreadHistogram(0, 0.5));
    expect(curve).toEqual(IDENTITY_GRADE);
    expect(isIdentityLut(buildGradeLut(curve))).toBe(true);
  });

  it('lifts the shadows of a bright, low-contrast plate (Linen Veil)', () => {
    const curve = derivePlateGrade(spreadHistogram(0.62, 0.98));
    expect(curve.lift).toBeCloseTo(MAX_LIFT, 3);
    expect(curve.ceiling).toBe(1);
    const lut = buildGradeLut(curve);
    expect(lut[0]).toBe(Math.round(MAX_LIFT * 255));
    expect(lut[255]).toBe(255);
    // The plate's own range brightens a little, never darkens.
    for (let i = 158; i < 256; i += 1) expect(lut[i]).toBeGreaterThanOrEqual(i);
  });

  it('holds the highlights of a near-black plate under the neon (Near-Black Void)', () => {
    const curve = derivePlateGrade(spreadHistogram(0, 0.09));
    expect(curve.lift).toBe(0);
    expect(curve.ceiling).toBeCloseTo(1 - MAX_HOLD, 3);
    const lut = buildGradeLut(curve);
    expect(lut[255]).toBe(Math.round((1 - MAX_HOLD) * 255));
    // Below the knee the void is untouched: no brightening of a dark plate.
    for (let i = 0; i < 80; i += 1) expect(lut[i]).toBe(i);
  });

  it('never pulls a hazy mid plate toward black', () => {
    // A grey floor at 0.04 and mean ≈0.27: untouched.
    const curve = derivePlateGrade(spreadHistogram(0.04, 0.5));
    expect(applyGradeCurve(curve, 0.04)).toBeCloseTo(0.04, 6);
    expect(isIdentityLut(buildGradeLut(curve))).toBe(true);
  });

  it('returns identity for an empty histogram', () => {
    expect(derivePlateGrade({ bins: new Uint32Array(HISTOGRAM_BINS), total: 0, meanLuma: 0 })).toEqual(IDENTITY_GRADE);
  });
});

describe('buildGradeLut', () => {
  it('is monotonic for every shipped-plate shape', () => {
    for (const [lo, hi] of [[0, 0.09], [0, 0.3], [0.04, 0.5], [0.3, 0.9], [0.62, 0.98]] as const) {
      const lut = buildGradeLut(derivePlateGrade(spreadHistogram(lo, hi)));
      expect(lut).toHaveLength(256);
      for (let i = 1; i < 256; i += 1) expect(lut[i]).toBeGreaterThanOrEqual(lut[i - 1]!);
    }
  });

  it('has no kink at the shoulder knee', () => {
    const curve = { lift: 0, knee: 0.35, ceiling: 0.6 };
    const below = applyGradeCurve(curve, 0.349) - applyGradeCurve(curve, 0.348);
    const above = applyGradeCurve(curve, 0.352) - applyGradeCurve(curve, 0.351);
    expect(above / below).toBeGreaterThan(0.97);
  });
});
