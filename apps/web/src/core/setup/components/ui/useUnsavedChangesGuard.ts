'use client';

import { useCallback, useLayoutEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

const LEAVE = 'setup:leave';

/**
 * For a way out that is not a link (an item of «···»): `false` when a page has unsaved changes, and
 * then that page asks and goes to `href` itself.
 */
export function mayLeave(href: string): boolean {
  return window.dispatchEvent(new CustomEvent<string>(LEAVE, { detail: href, cancelable: true }));
}

/**
 * Warns before leaving a page with unsaved changes. Closing or reloading the tab gets the browser
 * prompt; a click on an in-app link is held back and `pendingHref` is set, so the page can ask with
 * a ConfirmDialog (`leave()` goes on, `stay()` cancels). Does nothing while `dirty` is false.
 */
export function useUnsavedChangesGuard(dirty: boolean): {
  pendingHref: string | null;
  stay: () => void;
  leave: () => void;
} {
  const router = useRouter();
  const [pendingHref, setPendingHref] = useState<string | null>(null);

  // Not a passive effect: it would still warn, or not yet, once the screen shows the change.
  useLayoutEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (ev: BeforeUnloadEvent) => {
      ev.preventDefault();
      ev.returnValue = '';
    };
    const onClick = (ev: MouseEvent) => {
      if (ev.defaultPrevented || ev.button !== 0) return;
      if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      const anchor = ev.target instanceof Element ? ev.target.closest('a[href]') : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target && anchor.target !== '_self') return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      ev.preventDefault();
      ev.stopPropagation();
      setPendingHref(`${url.pathname}${url.search}${url.hash}`);
    };
    const onLeave = (ev: Event) => {
      ev.preventDefault();
      setPendingHref((ev as CustomEvent<string>).detail);
    };
    window.addEventListener(LEAVE, onLeave);
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener(LEAVE, onLeave);
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty]);

  const stay = useCallback(() => setPendingHref(null), []);
  const leave = useCallback(() => {
    if (pendingHref) router.push(pendingHref);
    setPendingHref(null);
  }, [pendingHref, router]);

  return { pendingHref, stay, leave };
}
