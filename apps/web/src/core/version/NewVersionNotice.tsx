'use client';

/**
 * «Hay una versión nueva»: after a deploy, the next navigation of an open tab loads the whole page
 * (Next does not mix two builds). This says it first, so the person chooses when. It never reloads
 * by itself.
 */

import React, { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { X } from 'lucide-react';

export const CHECK_EVERY_MS = 5 * 60_000;

/** A chat open in either app: `/sellium/chat-console/<id>` or `/arconte/consola/<id>`. */
const OPEN_CHAT = /^\/(?:sellium\/chat-console|arconte\/consola)\/[^/]/;

/** On a phone, above the bottom bar. */
const ABOVE_BOTTOM_BAR =
  'max-md:bottom-[calc(6rem+env(safe-area-inset-bottom))] max-md:right-4';

/**
 * On a phone with a chat open the bottom holds the reply box, and the top of the chat the way back:
 * the only free band is the app header (56 px, z-50), so the notice sits over it, no taller. It steps
 * aside while the full screen panel of details (a side panel with tabs) closes from that band.
 */
const OVER_APP_HEADER = [
  'max-md:bottom-auto max-md:top-[env(safe-area-inset-top)] max-md:left-2 max-md:right-2 max-md:z-50',
  'max-md:gap-2 max-md:py-0 max-md:pl-3',
  'max-md:[body:has(aside_[role=tablist])_&]:hidden',
].join(' ');

/** The build that is serving; `null` when it could not be known (restarting, no network, no session). */
async function servedBuild(): Promise<string | null> {
  try {
    const res = await fetch('/api/version', { cache: 'no-store' });
    if (!res.ok) return null;
    const body = (await res.json()) as { id?: unknown };
    return typeof body.id === 'string' ? body.id : null;
  } catch {
    return null;
  }
}

export function NewVersionNotice({
  buildId,
  reload = () => window.location.reload(),
}: {
  /** The build that rendered this page. */
  buildId: string | null;
  reload?: () => void;
}) {
  const [own] = useState(buildId);
  const [served, setServed] = useState<string | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  const chatOpen = OPEN_CHAT.test(usePathname() ?? '');

  useEffect(() => {
    if (own === null) return;
    let gone = false;
    const look = async () => {
      if (document.visibilityState !== 'visible') return;
      const id = await servedBuild();
      if (!gone && id !== null) setServed(id);
    };
    const timer = window.setInterval(() => void look(), CHECK_EVERY_MS);
    const onVisible = () => void look();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      gone = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [own]);

  const behind = own !== null && served !== null && served !== own && served !== closed;
  return (
    <>
      {/* Always mounted: a live region that arrives with its text is not read. */}
      <p role="status" className="sr-only">
        {behind ? 'Hay una versión nueva. Guardá lo que estés escribiendo y actualizá.' : ''}
      </p>
      {behind ? (
        <section
          aria-label="Versión nueva"
          // Below, away from the search, the filters and «Nuevo»; a phone has its own places.
          className={`fixed bottom-4 left-4 z-40 flex max-w-sm items-center gap-3 rounded-xl border border-border-subtle bg-surface py-2 pl-4 pr-1 shadow-card max-md:max-w-none ${
            chatOpen ? OVER_APP_HEADER : ABOVE_BOTTOM_BAR
          }`}
        >
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-text-main">Hay una versión nueva</p>
            {/* On the narrowest phones it does not fit in the header; the live region still says it. */}
            <p className={`text-xs text-text-muted ${chatOpen ? 'max-[359px]:hidden' : ''}`}>Guardá lo que estés escribiendo.</p>
          </div>
          <button
            type="button"
            onClick={reload}
            className="inline-flex min-h-11 shrink-0 items-center rounded-lg border border-primary bg-primary px-4 text-sm font-semibold text-surface hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:min-h-9"
          >
            Actualizar
          </button>
          <button
            type="button"
            aria-label="Cerrar aviso"
            onClick={() => setClosed(served)}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-text-muted hover:text-text-main focus-visible:outline-2 focus-visible:outline-primary sm:size-9"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </section>
      ) : null}
    </>
  );
}
