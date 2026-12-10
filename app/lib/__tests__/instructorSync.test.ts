import { describe, it, expect } from 'vitest';
import {
  ANTICIPATION_LEAD_SEC,
  END_POSE_MARGIN_SEC,
  HARD_SNAP_SEC,
  RATE_MAX,
  RATE_MIN,
  computePlaybackRate,
  computeStartTime,
  computeTargetTime,
  computeTargetTimeFromElapsed,
} from '../instructorSync';

describe('computeTargetTime', () => {
  it('leads plain phaseProgress * clipDuration by anticipation', () => {
    const phaseDurationSec = 10;
    const clipDuration = 6;
    const phaseProgress = 0.4;

    const target = computeTargetTime(phaseProgress, phaseDurationSec, clipDuration);
    const plain = phaseProgress * clipDuration;
    const expectedLead = (ANTICIPATION_LEAD_SEC / phaseDurationSec) * clipDuration;

    expect(target).toBeCloseTo(plain + expectedLead, 5);
    expect(target).toBeGreaterThan(plain);
  });

  it('clamps to clipDuration at end of phase', () => {
    const target = computeTargetTime(1, 8, 5);
    expect(target).toBe(5);
  });

  it('clamps anticipation so progress never exceeds 1', () => {
    // Near end: lead would push past 1 without clamp
    const target = computeTargetTime(0.99, 1, 4);
    expect(target).toBe(4);
  });
});

describe('computePlaybackRate', () => {
  it('returns idealRate when drift is zero (after anticipation)', () => {
    const phaseDurationSec = 10;
    const clipDuration = 6;
    const phaseProgress = 0.3;
    const target = computeTargetTime(phaseProgress, phaseDurationSec, clipDuration);

    const result = computePlaybackRate({
      phaseElapsedSec: phaseProgress * phaseDurationSec,
      phaseDurationSec,
      clipDuration,
      currentTime: target,
    });

    expect('rate' in result).toBe(true);
    if ('rate' in result) {
      expect(result.rate).toBeCloseTo(clipDuration / phaseDurationSec, 5);
      expect(result.rate).toBeCloseTo(0.6, 5);
    }
  });

  it('raises rate when video is behind (positive drift)', () => {
    const phaseDurationSec = 10;
    const clipDuration = 6;
    const phaseProgress = 0.5;
    const target = computeTargetTime(phaseProgress, phaseDurationSec, clipDuration);
    const idealRate = clipDuration / phaseDurationSec;

    const result = computePlaybackRate({
      phaseElapsedSec: phaseProgress * phaseDurationSec,
      phaseDurationSec,
      clipDuration,
      currentTime: target - 0.2,
    });

    expect('rate' in result).toBe(true);
    if ('rate' in result) {
      expect(result.rate).toBeGreaterThan(idealRate);
    }
  });

  it('lowers rate when video is ahead (negative drift)', () => {
    const phaseDurationSec = 10;
    const clipDuration = 6;
    const phaseProgress = 0.5;
    const target = computeTargetTime(phaseProgress, phaseDurationSec, clipDuration);
    const idealRate = clipDuration / phaseDurationSec;

    const result = computePlaybackRate({
      phaseElapsedSec: phaseProgress * phaseDurationSec,
      phaseDurationSec,
      clipDuration,
      currentTime: target + 0.2,
    });

    expect('rate' in result).toBe(true);
    if ('rate' in result) {
      expect(result.rate).toBeLessThan(idealRate);
    }
  });

  it('clamps rate to [RATE_MIN, RATE_MAX] under extreme drift', () => {
    const phaseDurationSec = 4;
    const clipDuration = 4;
    const phaseProgress = 0.5;
    const target = computeTargetTime(phaseProgress, phaseDurationSec, clipDuration);

    const high = computePlaybackRate({
      phaseElapsedSec: phaseProgress * phaseDurationSec,
      phaseDurationSec,
      clipDuration,
      currentTime: target - 0.4, // large positive drift, under hard-snap
    });
    const low = computePlaybackRate({
      phaseElapsedSec: phaseProgress * phaseDurationSec,
      phaseDurationSec,
      clipDuration,
      currentTime: target + 0.4,
    });

    expect('rate' in high).toBe(true);
    expect('rate' in low).toBe(true);
    if ('rate' in high) {
      expect(high.rate).toBeLessThanOrEqual(RATE_MAX);
      expect(high.rate).toBeGreaterThanOrEqual(RATE_MIN);
    }
    if ('rate' in low) {
      expect(low.rate).toBeLessThanOrEqual(RATE_MAX);
      expect(low.rate).toBeGreaterThanOrEqual(RATE_MIN);
    }
  });

  it('hard-snaps when abs(drift) exceeds HARD_SNAP_SEC', () => {
    const phaseDurationSec = 10;
    const clipDuration = 6;
    const phaseProgress = 0.4;
    const target = computeTargetTime(phaseProgress, phaseDurationSec, clipDuration);

    const behind = computePlaybackRate({
      phaseElapsedSec: phaseProgress * phaseDurationSec,
      phaseDurationSec,
      clipDuration,
      currentTime: target - (HARD_SNAP_SEC + 0.1),
    });
    const ahead = computePlaybackRate({
      phaseElapsedSec: phaseProgress * phaseDurationSec,
      phaseDurationSec,
      clipDuration,
      currentTime: target + (HARD_SNAP_SEC + 0.1),
    });

    expect(behind).toEqual({ seekTo: target });
    expect(ahead).toEqual({ seekTo: target });
  });

  it('does not hard-snap when drift is exactly at the soft boundary', () => {
    const phaseDurationSec = 10;
    const clipDuration = 6;
    const phaseProgress = 0.4;
    const target = computeTargetTime(phaseProgress, phaseDurationSec, clipDuration);

    // Threshold is strict > HARD_SNAP_SEC, so equal drift stays on rate path.
    const result = computePlaybackRate({
      phaseElapsedSec: phaseProgress * phaseDurationSec,
      phaseDurationSec,
      clipDuration,
      currentTime: target - HARD_SNAP_SEC,
    });

    expect('rate' in result).toBe(true);
  });
});

describe('lockstep convergence over a phase', () => {
  /**
   * Replays the guide's rAF control loop against a simulated video element to
   * check the accuracy the phase-accurate instructor sync promises: the clip's
   * currentTime tracks computeTargetTimeFromElapsed within 100ms.
   */
  const runPhase = (opts: {
    phaseDurationSec: number;
    clipDuration: number;
    startCurrentTime: number;
    frameSec?: number;
  }) => {
    const { phaseDurationSec, clipDuration, startCurrentTime, frameSec = 1 / 60 } = opts;
    let currentTime = startCurrentTime;
    let rate = 1;
    const drifts: { elapsed: number; drift: number }[] = [];

    for (let elapsed = 0; elapsed <= phaseDurationSec; elapsed += frameSec) {
      const target = computeTargetTimeFromElapsed(elapsed, phaseDurationSec, clipDuration);
      drifts.push({ elapsed, drift: Math.abs(target - currentTime) });

      const action = computePlaybackRate({
        phaseElapsedSec: elapsed,
        phaseDurationSec,
        clipDuration,
        currentTime,
      });
      if ('seekTo' in action) {
        currentTime = action.seekTo;
      } else {
        rate = action.rate;
      }
      currentTime += rate * frameSec;
    }
    return drifts;
  };

  /**
   * Frames where lockstep is meaningful. The last ANTICIPATION_LEAD_SEC of a
   * phase is deliberately clamped to the clip's final frame, so the target
   * stops advancing there by design.
   */
  const settledFrames = (drifts: { elapsed: number; drift: number }[], phaseDurationSec: number) =>
    drifts.filter((d) => d.elapsed > 0.25 && d.elapsed <= phaseDurationSec - ANTICIPATION_LEAD_SEC);

  it('holds a 4s phase within 100ms of the target after settling', () => {
    const drifts = runPhase({ phaseDurationSec: 4, clipDuration: 3, startCurrentTime: 0 });
    // Allow a few frames to settle, then require the 100ms accuracy bound.
    const settled = settledFrames(drifts, 4);

    expect(settled.length).toBeGreaterThan(100);
    for (const { elapsed, drift } of settled) {
      expect(drift, `drift ${drift.toFixed(4)}s at t=${elapsed.toFixed(3)}s`).toBeLessThanOrEqual(0.1);
    }
  });

  it('recovers to within 100ms after a stall throws the clip far off', () => {
    // Backgrounded tab: the clip is a full second behind when the loop resumes.
    const drifts = runPhase({
      phaseDurationSec: 4,
      clipDuration: 3,
      startCurrentTime: -1,
    });

    expect(drifts[0].drift).toBeGreaterThan(0.5);
    // The hard snap fires on the first frame, so recovery is immediate.
    expect(drifts[1].drift).toBeLessThanOrEqual(0.1);
    for (const { drift } of settledFrames(drifts, 4)) {
      expect(drift).toBeLessThanOrEqual(0.1);
    }
  });

  it('keeps a 1s test-slider phase inside the same bound', () => {
    const drifts = runPhase({ phaseDurationSec: 1, clipDuration: 3, startCurrentTime: 0 });
    const settled = settledFrames(drifts, 1);

    expect(settled.length).toBeGreaterThan(20);
    for (const { drift } of settled) {
      expect(drift).toBeLessThanOrEqual(0.1);
    }
  });
});

describe('short motion phases (fast-forward to end pose)', () => {
  const clipDuration = 6.042; // every shipped clip

  it('1s inhale seeks to the end pose once, then parks without further seeks', () => {
    const phaseDurationSec = 1;
    let currentTime = 0;
    let seeks = 0;
    let frozenFrames = 0;

    for (let elapsed = 0; elapsed <= phaseDurationSec; elapsed += 1 / 60) {
      const action = computePlaybackRate({
        phaseElapsedSec: elapsed,
        phaseDurationSec,
        clipDuration,
        currentTime,
        kind: 'motion',
      });
      if ('seekTo' in action) {
        seeks += 1;
        currentTime = action.seekTo;
      } else {
        expect(action.freeze).toBe(true);
        frozenFrames += 1;
        // A parked (or ended) clip does not advance past its last frame.
        currentTime = Math.min(clipDuration, currentTime);
      }
    }

    expect(seeks).toBe(1);
    expect(frozenFrames).toBeGreaterThan(50);
    expect(currentTime).toBeCloseTo(clipDuration - END_POSE_MARGIN_SEC, 5);
  });

  it('also settles when the clip ended on its own (currentTime == duration)', () => {
    const action = computePlaybackRate({
      phaseElapsedSec: 0.5,
      phaseDurationSec: 1,
      clipDuration,
      currentTime: clipDuration,
    });
    expect(action).toEqual({ rate: 1, freeze: true });
  });

  it('mounts a short-phase clip directly on the end pose', () => {
    expect(computeStartTime(0, 1, clipDuration)).toBeCloseTo(clipDuration - END_POSE_MARGIN_SEC, 5);
  });

  it('stays timer-locked right at the RATE_MAX boundary', () => {
    const phaseDurationSec = clipDuration / RATE_MAX;
    const result = computePlaybackRate({
      phaseElapsedSec: 0.5,
      phaseDurationSec: phaseDurationSec + 0.01,
      clipDuration,
      currentTime: computeTargetTimeFromElapsed(0.5, phaseDurationSec + 0.01, clipDuration),
    });
    expect('rate' in result && !result.freeze).toBe(true);
  });
});

describe('hold clips', () => {
  const clipDuration = 6.042;

  it('15s hold loops at natural speed (1x), never time-stretched', () => {
    for (const elapsed of [0, 3, 7.5, 14.9]) {
      const result = computePlaybackRate({
        phaseElapsedSec: elapsed,
        phaseDurationSec: 15,
        clipDuration,
        currentTime: (elapsed % clipDuration) + 0.3, // any drift is ignored
        kind: 'hold',
      });
      expect(result).toEqual({ rate: 1, loop: true });
    }
  });

  it('1s hold is also 1x (no 6x stretch, no seeks)', () => {
    const result = computePlaybackRate({
      phaseElapsedSec: 0.4,
      phaseDurationSec: 1,
      clipDuration,
      currentTime: 0.4,
      kind: 'hold',
    });
    expect(result).toEqual({ rate: 1, loop: true });
  });

  it('starts at the loop position implied by elapsed time', () => {
    expect(computeStartTime(0, 15, clipDuration, 'hold')).toBe(0);
    expect(computeStartTime(7, 15, clipDuration, 'hold')).toBeCloseTo(7 - clipDuration, 5);
  });
});

describe('normal motion phase is unchanged', () => {
  it('4s inhale on a 6.042s clip stays on the rate path at clip/phase', () => {
    const clipDuration = 6.042;
    const phaseDurationSec = 4;
    const elapsed = 1.5;
    const target = computeTargetTimeFromElapsed(elapsed, phaseDurationSec, clipDuration);

    const result = computePlaybackRate({
      phaseElapsedSec: elapsed,
      phaseDurationSec,
      clipDuration,
      currentTime: target,
      kind: 'motion',
    });

    expect(result).toEqual({ rate: clipDuration / phaseDurationSec });
    expect(computeStartTime(elapsed, phaseDurationSec, clipDuration)).toBe(target);
  });
});
