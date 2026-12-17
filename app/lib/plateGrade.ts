/**
 * Histogram-driven tone curve for the environment plates (issue #110).
 *
 * The plate sits behind a screen-blended neon scene: it sets the room's mood,
 * it must not compete with the mandala. The shipped plates span 0.04–0.81 mean
 * luma, and `composeVisualMix` already scales each one's *opacity* by its
 * brightness. This curve shapes *tone*, per plate, from its measured
 * histogram, as a lift / shoulder grade:
 *
 * - **Lift** — bright, low-contrast plates (Linen Veil) get their shadows
 *   opened, so at the low opacity the mixer gives them they read as an even
 *   veil rather than grey blotches.
 * - **Shoulder** — dark plates (Near-Black Void, Candle Altar) have their
 *   highlights rolled off under a ceiling, so a stray bright speck never reads
 *   as part of the neon. The curve is identity below the knee.
 *
 * Mid-luminance plates (≈0.16–0.35 mean) get the identity: the mixer's
 * opacity / scrim / focus maths was tuned on the ungraded plates, so the
 * grade only touches the two ends of the range. (A black-point stretch was
 * tried and dropped: it pulled the mean luma of mid plates down by 20–30 %.)
 *
 * The 256-entry table goes through gpu-chores' `lut_u8_map` once per plate
 * (WebGPU → WASM → JS) before upload; nothing grades per frame.
 */

import { HISTOGRAM_BINS, type HistogramResult } from './gpuChores';

export interface PlateGradeCurve {
  /** Output value an input of 0 lands on (0..1). */
  lift: number;
  /** Where the highlight shoulder starts (output, 0..1). */
  knee: number;
  /** Output value an input of 1.0 lands on (0..1). */
  ceiling: number;
}

/** No change: the curve every plate gets when it needs nothing. */
export const IDENTITY_GRADE: PlateGradeCurve = { lift: 0, knee: 1, ceiling: 1 };

/** Shadow lift at full strength (bright plates). */
export const MAX_LIFT = 0.1;
/** Highlight ceiling drop at full strength (dark plates): white lands on 1 − this. */
export const MAX_HOLD = 0.4;
export const SHOULDER_KNEE = 0.35;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const smoothstep = (lo: number, hi: number, value: number) => {
  const t = clamp01((value - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
};

/** Curve parameters for one plate's measured histogram. */
export function derivePlateGrade(histogram: HistogramResult): PlateGradeCurve {
  if (histogram.total <= 0) return IDENTITY_GRADE;
  const mean = histogram.meanLuma;
  const lift = MAX_LIFT * smoothstep(0.35, 0.75, mean);
  const hold = 1 - smoothstep(0.06, 0.16, mean);
  const ceiling = 1 - MAX_HOLD * hold;
  return { lift, knee: ceiling < 1 ? SHOULDER_KNEE : 1, ceiling };
}

/** The curve at one input value (0..1 → 0..1). Monotonic non-decreasing. */
export function applyGradeCurve(curve: PlateGradeCurve, x: number): number {
  let y = curve.lift + (1 - curve.lift) * clamp01(x);
  if (y > curve.knee && curve.ceiling < 1) {
    // Reinhard-style shoulder: slope 1 at the knee (no kink), 1.0 → ceiling.
    const span = 1 - curve.knee;
    const out = Math.max(1e-6, curve.ceiling - curve.knee);
    const k = span / out - 1;
    const s = (y - curve.knee) / span;
    y = curve.knee + span * (s / (1 + k * s));
  }
  return clamp01(y);
}

/** 256-entry u8 table for `runLutU8Map` (R, G and B share it; alpha passes through). */
export function buildGradeLut(curve: PlateGradeCurve): Uint8Array {
  const lut = new Uint8Array(HISTOGRAM_BINS);
  for (let i = 0; i < HISTOGRAM_BINS; i += 1) {
    lut[i] = Math.round(applyGradeCurve(curve, i / (HISTOGRAM_BINS - 1)) * 255);
  }
  return lut;
}

/** True when the table changes nothing (the grade can be skipped). */
export function isIdentityLut(lut: Uint8Array): boolean {
  for (let i = 0; i < lut.length; i += 1) if (lut[i] !== i) return false;
  return true;
}
