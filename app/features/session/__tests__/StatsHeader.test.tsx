import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import StatsHeader from '../StatsHeader';

const props = { todayMinutes: 12, todayBreaths: 34, currentStreak: 5, onOpenTrends: vi.fn() };

describe('StatsHeader', () => {
  it('shows the stats once history has loaded', () => {
    render(<StatsHeader {...props} />);
    const trends = screen.getByRole('button', { name: /Open practice trends/ });
    expect(trends.textContent).toContain('12');
    expect(trends.textContent).toContain('34');
    expect(trends.textContent).toContain('5🔥');
    expect(trends.getAttribute('aria-busy')).toBe('false');
    // The visible numbers are part of the accessible name, not hidden behind it.
    expect(screen.getByRole('button', { name: /12.*34.*5.*Open practice trends/ })).toBe(trends);
  });

  it('holds the numbers back while stored history is still loading, instead of flashing zeros', () => {
    render(<StatsHeader {...props} todayMinutes={0} todayBreaths={0} currentStreak={0} loaded={false} />);
    const trends = screen.getByRole('button', { name: /Open practice trends/ });
    expect(trends.textContent).toContain('–');
    expect(trends.textContent).not.toMatch(/\d/);
    expect(trends.getAttribute('aria-busy')).toBe('true');
  });
});
