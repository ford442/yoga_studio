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
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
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

  describe('playback control', () => {
    let pauseSpy: ReturnType<typeof vi.spyOn>;
    let rafCallbacks: FrameRequestCallback[];

    beforeEach(() => {
      pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
      rafCallbacks = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => rafCallbacks.push(cb));
      vi.stubGlobal('cancelAnimationFrame', () => {});
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const mockPlayable = (v: HTMLVideoElement, paused: boolean) => {
      Object.defineProperty(v, 'readyState', { value: 4, configurable: true });
      Object.defineProperty(v, 'paused', { value: paused, configurable: true });
    };

    it('pauses both layers and shows the poster when the governor sheds video', () => {
      const { container, rerender } = render(<InstructorVideoGuide {...props} isRunning />);
      const video = container.querySelector('video') as HTMLVideoElement;
      expect(container.querySelector('[data-testid="instructor-poster"]')).toBeNull();
      pauseSpy.mockClear();

      rerender(<InstructorVideoGuide {...props} isRunning governorAllowsVideo={false} />);
      expect(pauseSpy).toHaveBeenCalled();
      expect(pauseSpy.mock.contexts).toContain(video);
      expect(container.querySelector('[data-testid="instructor-poster"]')).not.toBeNull();

      rerender(<InstructorVideoGuide {...props} isRunning governorAllowsVideo />);
      expect(container.querySelector('[data-testid="instructor-poster"]')).toBeNull();
    });

    it('does not start a freshly mounted clip while the governor sheds video', () => {
      const play = vi.mocked(HTMLMediaElement.prototype.play);
      render(<InstructorVideoGuide {...props} isRunning governorAllowsVideo={false} />);
      expect(play).not.toHaveBeenCalled();
    });

    it('freezes on the current frame instead of looping when the session is paused', () => {
      const { container } = render(<InstructorVideoGuide {...props} isRunning={false} />);
      const video = container.querySelector('video') as HTMLVideoElement;
      mockPlayable(video, false); // currently playing
      video.loop = true;
      pauseSpy.mockClear();

      rafCallbacks.splice(0).forEach((cb) => cb(0));

      expect(pauseSpy.mock.contexts).toContain(video);
      expect(video.loop).toBe(false);
      expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    });

    it('does not restart a frozen clip on later frames while paused', () => {
      const { container } = render(<InstructorVideoGuide {...props} isRunning={false} />);
      const video = container.querySelector('video') as HTMLVideoElement;
      mockPlayable(video, true); // already frozen
      rafCallbacks.splice(0).forEach((cb) => cb(0));
      expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    });
  });
});
