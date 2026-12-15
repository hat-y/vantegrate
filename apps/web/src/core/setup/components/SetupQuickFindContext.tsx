'use client';

import React, { createContext, useContext } from 'react';
import type { SetupQuickFindMatch } from '../quickFind';

export type SetupQuickFindContextValue = {
  query: string;
  setQuery: (next: string) => void;
  searchActive: boolean;
  match: SetupQuickFindMatch;
  /** Opens the first real result (Enter). */
  openFirstHit: () => void;
};

const SetupQuickFindContext =
  createContext<SetupQuickFindContextValue | null>(null);

export function SetupQuickFindProvider({
  value,
  children,
}: {
  value: SetupQuickFindContextValue;
  children: React.ReactNode;
}) {
  return (
    <SetupQuickFindContext.Provider value={value}>
      {children}
    </SetupQuickFindContext.Provider>
  );
}

/**
 * Workspace Quick Find filter. Safe outside the provider: returns a
 * no-op idle match so item pages that never mount Home still compile.
 */
export function useSetupQuickFind(): SetupQuickFindContextValue {
  const ctx = useContext(SetupQuickFindContext);
  if (ctx) return ctx;
  return {
    query: '',
    setQuery: () => undefined,
    openFirstHit: () => undefined,
    searchActive: false,
    match: {
      matchedSectionIds: new Set(),
      matchedGroupKeys: new Set(),
      matchedItemKeys: new Set(),
      hits: [],
    },
  };
}
