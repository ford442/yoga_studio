import { describe, expect, it } from 'vitest';
import {
  COOLDOWN_MS,
  GPU_DOWN_P75_MS,
  SAMPLE_WINDOW_MS,
  UP_HOLD_MS,
  createFrameGovernor,
  parseGovernorTier,
  type FrameGovernor,
  type GovernorSnapshot,
  type GovernorTierInput,
} from '../frameGovernor';

/** WebGPU with the media compositor sampling the instructor underlay (no breath field). */
const mediaBase: GovernorTierInput = {
  resolutionScale: 1,
  qualityPreset: 1,
  overlayEnabled: true,
  videoSampleEnabled: true,
};

type Knobs = Pick<GovernorSnapshot, 'resolutionScale' | 'qualityPreset' | 'overlayEnabled' | 'videoSampleEnabled' | 'hdrEnabled' | 'bloomLevels' | 'particleLevel'>;
const knobs = (snap: GovernorSnapshot): Knobs => ({
  resolutionScale: snap.resolutionScale,
  qualityPreset: snap.qualityPreset,
  overlayEnabled: snap.overlayEnabled,
  videoSampleEnabled: snap.videoSampleEnabled,
  hdrEnabled: snap.hdrEnabled,
  bloomLevels: snap.bloomLevels,
  particleLevel: snap.particleLevel,
});

function stepDownUnderGpuLoad(g: FrameGovernor, clock: { now: number }): Knobs | null {
  for (let i = 0; i < 400; i += 1) {
    clock.now += 16;
    g.noteGpuPass(clock.now, GPU_DOWN_P75_MS + 6);
    if (g.noteFrame(clock.now, 16).changed) return knobs(g.getSnapshot());
  }
  return null;
}

function stepUpWhenIdle(g: FrameGovernor, clock: { now: number }): Knobs | null {
  const target = clock.now + UP_HOLD_MS + SAMPLE_WINDOW_MS + COOLDOWN_MS;
  while (clock.now < target) {
    clock.now += 8;
    g.noteGpuPass(clock.now, 2);
    if (g.noteFrame(clock.now, 8).changed) return knobs(g.getSnapshot());
  }
  return null;
}

describe('frameGovernor media knob (video sample pass)', () => {
  it('is off unless the base opens it', () => {
    const g = createFrameGovernor({ base: { resolutionScale: 1, qualityPreset: 1, overlayEnabled: true } });
    expect(g.getSnapshot().videoSampleEnabled).toBe(false);
    expect(createFrameGovernor({ base: mediaBase }).getSnapshot().videoSampleEnabled).toBe(true);
  });

  it('sheds the video sample pass first under GPU load, before any resolution, quality or overlay', () => {
    const g = createFrameGovernor({ base: mediaBase });
    const clock = { now: COOLDOWN_MS + 100 };
    const first = stepDownUnderGpuLoad(g, clock);
    expect(first).toMatchObject({ videoSampleEnabled: false, resolutionScale: 1, qualityPreset: 1, overlayEnabled: true });
    const second = stepDownUnderGpuLoad(g, clock);
    expect(second).toMatchObject({ videoSampleEnabled: false, resolutionScale: 0.85 });
  });

  it('sheds it after the breath-field layers', () => {
    const g = createFrameGovernor({
      base: { ...mediaBase, particleLevel: 1, hdrEnabled: true, bloomLevels: 0 },
    });
    const clock = { now: COOLDOWN_MS + 100 };
    const steps = [stepDownUnderGpuLoad(g, clock), stepDownUnderGpuLoad(g, clock), stepDownUnderGpuLoad(g, clock)];
    expect(steps.map((s) => [s?.hdrEnabled, s?.videoSampleEnabled, s?.resolutionScale])).toEqual([
      [false, true, 1],
      [false, false, 1],
      [false, false, 0.85],
    ]);
  });

  it('never spends a step on it when no underlay is sampled', () => {
    const g = createFrameGovernor({ base: { resolutionScale: 1, qualityPreset: 1, overlayEnabled: true } });
    const clock = { now: COOLDOWN_MS + 100 };
    expect(stepDownUnderGpuLoad(g, clock)).toMatchObject({ resolutionScale: 0.85, videoSampleEnabled: false });
  });

  it('brings it back after resolution and before the field layers', () => {
    const g = createFrameGovernor({
      base: { ...mediaBase, particleLevel: 1, hdrEnabled: true },
      initial: { resolutionScale: 0.85, videoSampleEnabled: false, hdrEnabled: false },
    });
    const clock = { now: 0 };
    const ups = [stepUpWhenIdle(g, clock), stepUpWhenIdle(g, clock), stepUpWhenIdle(g, clock)];
    expect(ups.map((s) => [s?.resolutionScale, s?.videoSampleEnabled, s?.hdrEnabled])).toEqual([
      [1, false, false],
      [1, true, false],
      [1, true, true],
    ]);
  });

  it('opens straight to sampling when the GPU takes the underlay, and clamps off when it lets go', () => {
    const g = createFrameGovernor({ base: { resolutionScale: 1, qualityPreset: 1, overlayEnabled: true } });
    g.setBase(mediaBase);
    expect(g.getSnapshot().videoSampleEnabled).toBe(true);
    g.setBase({ resolutionScale: 1, qualityPreset: 1, overlayEnabled: true });
    expect(g.getSnapshot().videoSampleEnabled).toBe(false);
  });

  it('keeps a shed pass shed across an unrelated base change', () => {
    const g = createFrameGovernor({ base: mediaBase });
    const clock = { now: COOLDOWN_MS + 100 };
    stepDownUnderGpuLoad(g, clock);
    g.setBase({ ...mediaBase, qualityPreset: 0 });
    expect(g.getSnapshot().videoSampleEnabled).toBe(false);
  });

  it('persists and validates the knob', () => {
    expect(parseGovernorTier({ videoSampleEnabled: false })).toEqual({ videoSampleEnabled: false });
    expect(parseGovernorTier({ videoSampleEnabled: 'no' })).toBeUndefined();
    const g = createFrameGovernor({ base: mediaBase, initial: { videoSampleEnabled: false } });
    expect(g.getSnapshot().videoSampleEnabled).toBe(false);
  });
});
