'use client';

import React, { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { ConversationDetail } from './ConversationDetail';
import { ConversationsList, INITIAL, type Filters } from './ConversationsList';

const NAV_EVENT = 'vantios-conversations-nav';

/** The conversation open in the address bar (`?c=<id>`), so Back and a shared link both work. */
function idFromLocation(): string | null {
  return new URLSearchParams(window.location.search).get('c');
}

function subscribeToLocation(notify: () => void): () => void {
  window.addEventListener('popstate', notify);
  window.addEventListener(NAV_EVENT, notify);
  return () => {
    window.removeEventListener('popstate', notify);
    window.removeEventListener(NAV_EVENT, notify);
  };
}

/**
 * Setup › VantiOS › Conversaciones (T29, S27, artboard 05). State 1 is the table of every
 * conversation with its filters; state 2 is one conversation as the chat the person saw next to
 * what happened behind it. The page needs the grant `tool.vantios-conversations:execute`; the
 * server audits every opening.
 */
export function VantiosConversationsPage() {
  // The address bar is the source of truth for the open conversation (null on the server).
  const openId = useSyncExternalStore(subscribeToLocation, idFromLocation, () => null);
  const [filters, setFilters] = useState<Filters>(INITIAL);
  const cameFromList = useRef(false);

  const open = useCallback((id: string) => {
    cameFromList.current = true;
    window.history.pushState({}, '', `${window.location.pathname}?c=${encodeURIComponent(id)}`);
    window.dispatchEvent(new Event(NAV_EVENT));
  }, []);

  const close = useCallback(() => {
    if (cameFromList.current) {
      cameFromList.current = false;
      window.history.back();
      return;
    }
    window.history.replaceState({}, '', window.location.pathname);
    window.dispatchEvent(new Event(NAV_EVENT));
  }, []);

  return (
    <>
      <div hidden={openId !== null}>
        <ConversationsList filters={filters} onFilters={setFilters} onOpen={open} lastOpened={openId} />
      </div>
      {openId ? <ConversationDetail key={openId} id={openId} onBack={close} /> : null}
    </>
  );
}
