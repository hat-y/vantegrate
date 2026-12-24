'use client';

/**
 * A control that goes away under its own press (the last page, a chip taken away) leaves the
 * focus nowhere. This sends it where `pick` says once the control is gone.
 */

import { useCallback, useLayoutEffect, useRef } from 'react';

export function useKeptFocus<T extends HTMLElement>() {
  const root = useRef<T | null>(null);
  const pending = useRef<{ pressed: Element; pick: (root: T) => Element | null | undefined } | null>(null);

  // After every render: what takes the control away may arrive in a later one.
  useLayoutEffect(() => {
    const waiting = pending.current;
    if (!waiting || waiting.pressed.isConnected) return;
    pending.current = null;
    const active = document.activeElement;
    // The person is already somewhere else.
    if (active && active !== document.body) return;
    if (root.current) (waiting.pick(root.current) as HTMLElement | null | undefined)?.focus();
  });

  const keep = useCallback((pressed: Element, pick: (root: T) => Element | null | undefined) => {
    pending.current = { pressed, pick };
  }, []);

  return [root, keep] as const;
}

/** The chip that took the place of the one at `index`, else the last one, else `fallback`. */
export const chipAt = (index: number, fallback: string) => (root: Element) => {
  const chips = root.querySelectorAll('[data-chip]');
  return chips[Math.min(index, chips.length - 1)] ?? root.querySelector(fallback);
};
