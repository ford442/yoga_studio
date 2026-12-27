'use client';

import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]';

/** Open modal dialogs, oldest first. Only the last one answers Escape and Tab. */
const openDialogs: symbol[] = [];

export const hasOpenDialog = (): boolean => openDialogs.length > 0;

const focusableIn = (container: HTMLElement): HTMLElement[] =>
  Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => element.tabIndex >= 0 && !element.matches(':disabled, [type="hidden"]'),
  );

/**
 * Keyboard behaviour for a modal dialog: focus moves inside on open, Tab is
 * trapped, Escape closes, and focus returns to the opener on close.
 *
 * Attach the returned ref to the dialog element. `onClose` may change on every
 * render (the practice screen re-renders each frame); only `open` re-runs the effect.
 */
export function useModalFocus<T extends HTMLElement>(
  open: boolean,
  onClose: () => void,
  initialFocusRef?: RefObject<HTMLElement | null>,
): RefObject<T | null> {
  const containerRef = useRef<T>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const container = containerRef.current;
    if (!open || !container) return;

    const id = Symbol('dialog');
    openDialogs.push(id);
    const isTopmost = () => openDialogs[openDialogs.length - 1] === id;
    const opener = document.activeElement as HTMLElement | null;
    (initialFocusRef?.current ?? focusableIn(container)[0])?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopmost()) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const items = focusableIn(container);
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const outside = !container.contains(active);
      if (event.shiftKey && (outside || active === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (outside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      const wasTopmost = isTopmost();
      openDialogs.splice(openDialogs.indexOf(id), 1);
      if (wasTopmost && opener?.isConnected) opener.focus();
    };
  }, [open, initialFocusRef]);

  return containerRef;
}
