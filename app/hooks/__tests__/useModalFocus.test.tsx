import { fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { hasOpenDialog, useModalFocus } from '../useModalFocus';

function Dialog({ open, onClose, label }: { open: boolean; onClose: () => void; label: string }) {
  const ref = useModalFocus<HTMLDivElement>(open, onClose);
  if (!open) return null;
  return (
    <div ref={ref} role="dialog" aria-label={label}>
      <button>{label} first</button>
      <button disabled>{label} disabled</button>
      <input tabIndex={-1} aria-label={`${label} skipped`} />
      <button>{label} last</button>
    </div>
  );
}

function Harness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  const [ticks, setTicks] = useState(0);
  return (
    <>
      <button onClick={() => setOpen(true)}>opener</button>
      <button onClick={() => setTicks(ticks + 1)}>tick {ticks}</button>
      {/* A new onClose identity on every render, like the practice screen. */}
      <Dialog open={open} label="a" onClose={() => { onClose?.(); setOpen(false); }} />
    </>
  );
}

const openFrom = (name: string) => {
  const opener = screen.getByRole('button', { name });
  opener.focus();
  fireEvent.click(opener);
  return opener;
};
const button = (name: string) => screen.getByRole('button', { name });

describe('useModalFocus', () => {
  it('focuses the first control on open and returns focus to the opener on Escape', () => {
    render(<Harness />);
    const opener = openFrom('opener');
    expect(document.activeElement).toBe(button('a first'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(hasOpenDialog()).toBe(false);
  });

  it('wraps Tab and Shift+Tab inside the dialog, skipping unfocusable controls', () => {
    render(<Harness />);
    openFrom('opener');
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(button('a last'));
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(button('a first'));
  });

  it('pulls focus back in when it has escaped the dialog', () => {
    render(<Harness />);
    openFrom('opener');
    button('opener').focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(button('a first'));
  });

  it('does not move focus when the parent re-renders with a new onClose', () => {
    render(<Harness />);
    openFrom('opener');
    button('a last').focus();
    fireEvent.click(button('tick 0'));
    expect(document.activeElement).toBe(button('a last'));
  });

  it('gives Escape to the most recently opened dialog only', () => {
    const lower = vi.fn();
    const upper = vi.fn();
    function Stack() {
      const [second, setSecond] = useState(false);
      return (
        <>
          <Dialog open label="lower" onClose={lower} />
          <button onClick={() => setSecond(true)}>open second</button>
          <Dialog open={second} label="upper" onClose={() => { upper(); setSecond(false); }} />
        </>
      );
    }
    render(<Stack />);
    fireEvent.click(button('open second'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(upper).toHaveBeenCalledOnce();
    expect(lower).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(lower).toHaveBeenCalledOnce();
  });

  it('honours an explicit initial focus target', () => {
    function WithInitial() {
      const initial = useRef<HTMLButtonElement>(null);
      const ref = useModalFocus<HTMLDivElement>(true, () => {}, initial);
      return (
        <div ref={ref}>
          <button>skip</button>
          <button ref={initial}>next</button>
        </div>
      );
    }
    render(<WithInitial />);
    expect(document.activeElement).toBe(button('next'));
  });
});
