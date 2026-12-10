/** Anticipation lead so movement feels slightly ahead of the numeric countdown. */
export const ANTICIPATION_LEAD_SEC = 0.2;
/** Velocity-control gain: rate = idealRate + GAIN * drift. */
export const RATE_GAIN = 4;
/** Soft rate envelope — slow enough to fill a long phase, capped for short phases. */
export const RATE_MIN = 0.1;
export const RATE_MAX = 3.0;
/** Only hard-seek when drift exceeds this (stall / tab backgrounded). */
export const HARD_SNAP_SEC = 0.5;
/** Minimum phase duration (seconds) before lockstep sync engages. */
export const SYNC_MIN_PHASE_SEC = 0.05;

/** Seconds before the clip's last frame that counts as "the end pose". */
export const END_POSE_MARGIN_SEC = 0.05;
/** How close to the end pose the clip must be before it is considered settled. */
const END_POSE_TOLERANCE_SEC = 0.02;

export type InstructorClipKind = 'motion' | 'hold';

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export interface PlaybackRateInput {
  /** Seconds elapsed in the current phase, straight from the breath schedule. */
  phaseElapsedSec: number;
  phaseDurationSec: number;
  clipDuration: number;
  currentTime: number;
  /** Defaults to `'motion'` (timer-locked). `'hold'` loops at 1×. */
  kind?: InstructorClipKind;
}

/**
 * - `seekTo`: jump the clip to this time (once; the next frame will not repeat it).
 * - `rate`: set playbackRate (and `loop` when given).
 * - `rate` + `freeze`: the clip is parked on its end pose — pause it, don't restart it.
 */
export type PlaybackRateResult =
  | { seekTo: number }
  | { rate: number; loop?: boolean; freeze?: boolean };

/** Shortest phase (seconds) a motion clip can be played through at RATE_MAX. */
export function minPlayablePhaseSec(clipDuration: number): number {
  return clipDuration / RATE_MAX;
}

/** True when a motion clip can't keep up with the phase even at RATE_MAX. */
export function needsFastForward(phaseDurationSec: number, clipDuration: number): boolean {
  return phaseDurationSec < minPlayablePhaseSec(clipDuration);
}

/** Media time of a clip's end pose (last frame, minus a small margin). */
export function endPoseTime(clipDuration: number): number {
  return Math.max(0, clipDuration - END_POSE_MARGIN_SEC);
}

/**
 * Where a freshly mounted clip should start for the given phase position.
 * Motion clips are timer-locked, short phases jump to the end pose, and hold
 * clips start at the loop position implied by elapsed time at 1×.
 */
export function computeStartTime(
  phaseElapsedSec: number,
  phaseDurationSec: number,
  clipDuration: number,
  kind: InstructorClipKind = 'motion',
): number {
  if (kind === 'hold') {
    return clipDuration > 0 ? Math.max(0, phaseElapsedSec) % clipDuration : 0;
  }
  if (needsFastForward(phaseDurationSec, clipDuration)) return endPoseTime(clipDuration);
  return computeTargetTimeFromElapsed(phaseElapsedSec, phaseDurationSec, clipDuration);
}

/**
 * Anticipated media time for a phase position expressed in seconds elapsed.
 * This is the canonical entry point: the breath engine resolves elapsed seconds
 * from its monotonic schedule, so no React-interpolated progress is involved.
 * Leads the countdown by ANTICIPATION_LEAD_SEC so the clip feels human.
 */
export function computeTargetTimeFromElapsed(
  phaseElapsedSec: number,
  phaseDurationSec: number,
  clipDuration: number,
): number {
  if (phaseDurationSec <= 0) return 0;
  const led = phaseElapsedSec + ANTICIPATION_LEAD_SEC;
  const tp = clamp(led / phaseDurationSec, 0, 1);
  return tp * clipDuration;
}

/** Progress-based convenience wrapper over {@link computeTargetTimeFromElapsed}. */
export function computeTargetTime(
  phaseProgress: number,
  phaseDurationSec: number,
  clipDuration: number,
): number {
  return computeTargetTimeFromElapsed(
    phaseProgress * phaseDurationSec,
    phaseDurationSec,
    clipDuration,
  );
}

/**
 * Velocity-control decision for locking a clip to the breath countdown.
 * Returns a hard seek when drift is large; otherwise a clamped playback rate.
 */
export function computePlaybackRate(input: PlaybackRateInput): PlaybackRateResult {
  const { phaseElapsedSec, phaseDurationSec, clipDuration, currentTime, kind = 'motion' } = input;

  // Hold clips are a still pose: loop at natural speed, no drift correction.
  if (kind === 'hold') return { rate: 1, loop: true };

  // Phase too short for the clip even at RATE_MAX: drift-correcting would seek
  // back over and over. Jump to the end pose once and park there.
  if (needsFastForward(phaseDurationSec, clipDuration)) {
    const end = endPoseTime(clipDuration);
    if (currentTime < end - END_POSE_TOLERANCE_SEC) return { seekTo: end };
    return { rate: 1, freeze: true };
  }

  const target = computeTargetTimeFromElapsed(phaseElapsedSec, phaseDurationSec, clipDuration);
  const drift = target - currentTime;

  if (Math.abs(drift) > HARD_SNAP_SEC) {
    return { seekTo: target };
  }

  const idealRate = clipDuration / phaseDurationSec;
  const rate = clamp(idealRate + RATE_GAIN * drift, RATE_MIN, RATE_MAX);
  return { rate };
}
