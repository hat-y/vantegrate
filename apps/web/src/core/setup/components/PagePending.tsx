'use client';

import React, { useEffect, useState } from 'react';

/** A page that arrives sooner than this shows nothing: a flash would only distract. */
const QUIET_MS = 150;

/** The other Setup page a plain click goes to; a click that opens a tab or stays here is none. */
function destination(e: React.MouseEvent, pathname: string): string | null {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const link = (e.target as Element).closest('a');
  if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return null;
  const url = new URL(link.href, window.location.href);
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/setup')) return null;
  return url.pathname === pathname ? null : url.pathname;
}

/**
 * Says that the page of a clicked link is on its way. Setup has no page fallback (React would
 * keep it at least 300 ms) and only the menu marks its own entries. Any later click or key
 * withdraws it, so a page left waiting by «Tenés cambios sin guardar» does not say it is loading.
 */
export function PagePending({ pathname, children }: { pathname: string; children: React.ReactNode }) {
  const [going, setGoing] = useState<{ from: string } | null>(null);
  const [shown, setShown] = useState(false);
  // Forgotten on arrival, not hidden: going back to the first page must not say it again.
  if (going !== null && going.from !== pathname) setGoing(null);
  const active = going !== null && going.from === pathname;

  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setShown(true), QUIET_MS);
    const withdraw = () => setGoing(null);
    window.addEventListener('pointerdown', withdraw);
    window.addEventListener('keydown', withdraw);
    return () => {
      clearTimeout(timer);
      setShown(false);
      window.removeEventListener('pointerdown', withdraw);
      window.removeEventListener('keydown', withdraw);
    };
  }, [active]);

  return (
    <div onClickCapture={(e) => setGoing(destination(e, pathname) ? { from: pathname } : null)}>
      {active && shown ? (
        <div role="status" aria-label="Cargando" className="fixed inset-x-0 top-14 z-50 h-1 overflow-hidden bg-primary-soft">
          <div className="h-full w-full bg-primary motion-safe:animate-pulse" />
        </div>
      ) : null}
      {children}
    </div>
  );
}
