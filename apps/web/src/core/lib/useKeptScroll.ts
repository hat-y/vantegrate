'use client';

/**
 * Keeps the place of a page in its history entry, so coming back to it returns there once what it
 * shows has arrived again. A new visit is a new entry: it starts at the top.
 */

import { useEffect } from 'react';

const MEMBER = 'recordScroll';
const PATIENCE_MS = 3000;
const STEP_MS = 50;

export default function useKeptScroll(): void {
  useEffect(() => {
    // Written as the person leaves by a link or a button, before the next page is pushed.
    const keep = () => {
      window.history.replaceState({ ...window.history.state, [MEMBER]: window.scrollY }, '');
    };
    const target = (window.history.state as Record<string, unknown> | null)?.[MEMBER];
    let waiting: ReturnType<typeof setTimeout> | undefined;
    // Whoever scrolls first decides where to be.
    const stop = () => clearTimeout(waiting);
    if (typeof target === 'number' && target > 0) {
      const until = Date.now() + PATIENCE_MS;
      const go = () => {
        const reachable = document.documentElement.scrollHeight - window.innerHeight;
        if (reachable >= target || Date.now() >= until) window.scrollTo(0, target);
        else waiting = setTimeout(go, STEP_MS);
      };
      waiting = setTimeout(go, STEP_MS);
    }
    document.addEventListener('click', keep, true);
    window.addEventListener('wheel', stop, { passive: true });
    window.addEventListener('touchstart', stop, { passive: true });
    return () => {
      stop();
      document.removeEventListener('click', keep, true);
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchstart', stop);
    };
  }, []);
}
