import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import PhaseAnnouncer from '../PhaseAnnouncer';

const props = {
  isRunning: true,
  currentPhase: 'inhale' as const,
  phaseSeconds: 4,
  useSanskrit: false,
  voiceSpeaking: false,
};
const region = () => screen.getByTestId('phase-announcer');

describe('PhaseAnnouncer', () => {
  it('is a polite, atomic live region that is mounted before it has anything to say', () => {
    render(<PhaseAnnouncer {...props} isRunning={false} />);
    expect(region().getAttribute('aria-live')).toBe('polite');
    expect(region().getAttribute('aria-atomic')).toBe('true');
    expect(region().textContent).toBe('');
  });

  it('announces each phase change with the voice guidance wording', () => {
    const { rerender } = render(<PhaseAnnouncer {...props} />);
    expect(region().textContent).toBe('Inhale deeply through the nose, 4 seconds');
    rerender(<PhaseAnnouncer {...props} currentPhase="hold2" phaseSeconds={1} />);
    expect(region().textContent).toBe('Empty... rest in stillness, 1 second');
  });

  it('keeps the text unchanged between phase changes', () => {
    const { rerender } = render(<PhaseAnnouncer {...props} />);
    rerender(<PhaseAnnouncer {...props} phaseSeconds={9} useSanskrit />);
    expect(region().textContent).toBe('Inhale deeply through the nose, 4 seconds');
  });

  it('uses the Sanskrit cues when selected', () => {
    render(<PhaseAnnouncer {...props} useSanskrit />);
    expect(region().textContent).toBe('Puraka — inhale, 4 seconds');
  });

  it('stays silent while voice guidance narrates, and speaks up again when it is turned off', () => {
    const { rerender } = render(<PhaseAnnouncer {...props} voiceSpeaking />);
    expect(region().textContent).toBe('');
    rerender(<PhaseAnnouncer {...props} />);
    expect(region().textContent).toBe('Inhale deeply through the nose, 4 seconds');
  });

  it('clears on pause so that resuming the same phase is announced again', () => {
    const { rerender } = render(<PhaseAnnouncer {...props} />);
    rerender(<PhaseAnnouncer {...props} isRunning={false} />);
    expect(region().textContent).toBe('');
    rerender(<PhaseAnnouncer {...props} />);
    expect(region().textContent).toBe('Inhale deeply through the nose, 4 seconds');
  });
});
