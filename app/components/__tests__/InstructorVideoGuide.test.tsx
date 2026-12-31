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

  it('keeps the same <video> mounted and decoding when the GPU compositor takes the underlay over', () => {
    const registerVideo = vi.fn();
    const { container, rerender } = render(
      <InstructorVideoGuide {...props} layout="underlay" underlayOpacity={0.2} registerVideo={registerVideo} />,
    );
    const video = container.querySelector('video');
    expect(registerVideo).toHaveBeenCalledWith('front', video);
    const underlay = screen.getByTestId('instructor-underlay');
    expect(underlay.dataset.gpuSampled).toBe('false');

    rerender(<InstructorVideoGuide {...props} layout="underlay" underlayOpacity={0.2} gpuSampled registerVideo={registerVideo} />);
    // Same element: no remount, so decode and phase sync carry on for the GPU to sample.
    expect(container.querySelector('video')).toBe(video);
    expect(underlay.dataset.gpuSampled).toBe('true');
    expect(underlay.style.opacity).toBe('0');
    // The GPU applies blur / saturation / brightness and the dark radial itself.
    expect(container.querySelector('.blur-md')).toBeNull();
    expect(container.querySelector('[style*="radial-gradient"]')).toBeNull();
    expect(container.querySelector<HTMLElement>('video')!.parentElement!.style.filter).toBe('');
    expect(underlay.getAttribute('aria-hidden')).toBe('true');
  });

  it('unregisters the clip when it unmounts', () => {
    const registerVideo = vi.fn();
    const { unmount } = render(<InstructorVideoGuide {...props} layout="underlay" registerVideo={registerVideo} />);
    unmount();
    expect(registerVideo).toHaveBeenLastCalledWith('front', null);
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

    it('starts a paused clip that has to seek to catch up', () => {
      const { container } = render(
        <InstructorVideoGuide
          {...props}
          isRunning
          getPhaseSnapshot={() => ({ phaseElapsedSec: 2, phaseDurationSec: 4 }) as never}
        />,
      );
      const video = container.querySelector('video') as HTMLVideoElement;
      mockPlayable(video, true); // never started
      video.currentTime = 0; // far enough behind to need a seek
      vi.mocked(HTMLMediaElement.prototype.play).mockClear();

      rafCallbacks.splice(0).forEach((cb) => cb(0));

      expect(video.currentTime).toBeGreaterThan(0);
      expect(vi.mocked(HTMLMediaElement.prototype.play).mock.contexts).toContain(video);
    });
  });
});
