import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CompletionScreen from '../CompletionScreen';

const confetti = () => document.querySelectorAll('[data-confetti]');

describe('CompletionScreen', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
    // jsdom has no Web Animations API.
    HTMLElement.prototype.animate = vi.fn();
  });

  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('takes focus and closes on Escape', () => {
    const onClose = vi.fn();
    render(<CompletionScreen minutes={5} breaths={20} streak={1} onClose={onClose} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'RETURN TO PRACTICE' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('celebrates with confetti by default', () => {
    render(<CompletionScreen minutes={5} breaths={20} streak={1} onClose={() => {}} />);
    vi.advanceTimersByTime(100);
    expect(confetti().length).toBeGreaterThan(0);
  });

  it('drops no confetti when lighter visuals are on', () => {
    render(<CompletionScreen minutes={5} breaths={20} streak={1} onClose={() => {}} reducedMotion />);
    vi.advanceTimersByTime(3000);
    expect(confetti()).toHaveLength(0);
  });

  it('drops no confetti when the system asks for reduced motion', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    render(<CompletionScreen minutes={5} breaths={20} streak={1} onClose={() => {}} />);
    vi.advanceTimersByTime(3000);
    expect(confetti()).toHaveLength(0);
  });
});
