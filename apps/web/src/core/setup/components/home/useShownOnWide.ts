'use client';

import { useCallback, useState } from 'react';

/**
 * Whether an element that CSS shows only on wide screens (`hidden @[920px]/workspace:block`) is
 * showing: `null` until it is mounted. It follows the width of its parent, so what is never shown
 * on a phone is never mounted there.
 */
export function useShownOnWide(): [(el: HTMLElement | null) => void | (() => void), boolean | null] {
  const [shown, setShown] = useState<boolean | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const read = () => setShown(getComputedStyle(el).display !== 'none');
    read();
    if (typeof ResizeObserver === 'undefined' || !el.parentElement) return;
    const observer = new ResizeObserver(read);
    observer.observe(el.parentElement);
    return () => observer.disconnect();
  }, []);
  return [ref, shown];
}
