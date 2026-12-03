'use client';

import React from 'react';
import { useTabs } from '@/core/tabs/useTabs';
import { CapFullModal } from '@/core/tabs/components/CapFullModal';

export function CapFullModalMount() {
  const { state, closeTab, dispatch } = useTabs();
  const pending = state.capModalPending;
  return (
    <CapFullModal
      open={pending !== null}
      openTabs={state.tabs}
      pendingTab={pending}
      onCloseTab={(id) => {
            closeTab(id);
            dispatch({ type: 'CAP_RESOLVED' });
          }}
      onCancel={() => dispatch({ type: 'CAP_RESOLVED' })}
    />
  );
}
