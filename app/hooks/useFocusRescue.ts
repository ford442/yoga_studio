'use client';

import { useEffect, useRef } from 'react';
import { hasOpenDialog } from './useModalFocus';

/**
 * Several controls remove or disable themselves when activated (resume, the
 * welcome panel, technique start buttons), which drops focus to <body> and sends
 * a keyboard user back to the top of the page. After each render of the calling
 * component, move lost focus to the element matching `fallbackSelector`.
 */
export function useFocusRescue(fallbackSelector: string): void {
  const lastFocusedRef = useRef<Element | null>(null);

  useEffect(() => {
    const remember = (event: FocusEvent) => {
      lastFocusedRef.current = event.target as Element;
    };
    document.addEventListener('focusin', remember);
    return () => document.removeEventListener('focusin', remember);
  }, []);

  // Deliberately without dependencies: any render may have removed the control.
  useEffect(() => {
    const last = lastFocusedRef.current;
    if (!last || hasOpenDialog()) return;
    if (last.isConnected && !last.matches(':disabled')) return;
    const active = document.activeElement;
    if (active !== document.body && active !== last) return;
    lastFocusedRef.current = null;
    document.querySelector<HTMLElement>(fallbackSelector)?.focus();
  });
}
