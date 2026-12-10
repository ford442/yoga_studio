import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import InstructorVideoGuide from '../InstructorVideoGuide';

const props = {
  enabled: true,
  layout: 'pip' as const,
  pipSize: 'md' as const,
  pipCorner: 'top-left' as const,
  pipDragOffset: { x: 0, y: 0 },
  audioEnabled: false,
  voiceGuidanceEnabled: false,
  figurePose: 0,
  isRunning: false,
  currentPhase: 'inhale' as const,
  getPhaseSnapshot: () => ({ phaseElapsedSec: 0, phaseDurationSec: 4 }) as never,
  intensity: 0.5,
  onDragOffset: () => {},
};

describe('InstructorVideoGuide', () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('collapsing the PiP unmounts the video so it stops decoding', () => {
    const { container } = render(<InstructorVideoGuide {...props} />);
    expect(container.querySelectorAll('video')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Hide instructor guide' }));
    expect(container.querySelectorAll('video')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Show instructor guide' }));
    expect(container.querySelectorAll('video')).toHaveLength(1);
  });

  it('frames the PiP at the clips\' 16:9 so raised arms are not cropped', () => {
    const { container } = render(<InstructorVideoGuide {...props} />);
    const box = container.querySelector('video')?.closest('.overflow-hidden');
    expect(box?.className).toContain('aspect-video');
    expect(box?.className).not.toContain('aspect-[3/4]');
  });

  it('applies the composition mix opacity to the underlay', () => {
    const { container } = render(<InstructorVideoGuide {...props} layout="underlay" underlayOpacity={0.11} />);
    const faded = container.querySelector<HTMLElement>('.blur-md');
    expect(faded?.style.opacity).toBe('0.11');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
