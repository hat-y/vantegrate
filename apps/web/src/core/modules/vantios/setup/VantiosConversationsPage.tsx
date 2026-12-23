'use client';

import React, { useCallback, useRef } from 'react';
import { ConversationDetail } from './ConversationDetail';
import { useUrlParams, writeUrl } from '@/core/setup/useUrlState';
import { ConversationsList } from './ConversationsList';
import { filtersFrom, filtersToUrl, type Filters } from './conversationFilters';

/**
 * Setup › VantiOS › Conversaciones (T29, S27, artboard 05). State 1 is the table of every
 * conversation with its filters; state 2 is one conversation as the chat the person saw next to
 * what happened behind it. The page needs the grant `tool.vantios-conversations:execute`; the
 * server audits every opening.
 */
export function VantiosConversationsPage() {
  // The address bar is the source of truth: the open conversation (`?c=`) and the filters.
  const params = useUrlParams();
  const openId = params.get('c');
  const filters = filtersFrom(params);
  const setFilters = useCallback((next: Filters) => writeUrl(filtersToUrl(next)), []);
  const cameFromList = useRef(false);

  const open = useCallback((id: string) => {
    cameFromList.current = true;
    writeUrl({ c: id }, 'push');
  }, []);

  const close = useCallback(() => {
    if (cameFromList.current) {
      cameFromList.current = false;
      window.history.back();
      return;
    }
    writeUrl({ c: null });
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
