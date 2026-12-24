'use client';

/** The person's saved view of the list on screen, for the controls inside it. */

import { createContext, useContext, type ReactNode } from 'react';
import type { ViewPreferenceDTO } from '@/core/types/viewPreferences';

const SavedView = createContext<ViewPreferenceDTO | null>(null);

export function SavedViewProvider({ view, children }: { view: ViewPreferenceDTO | null; children: ReactNode }) {
  return <SavedView.Provider value={view}>{children}</SavedView.Provider>;
}

export const useSavedView = () => useContext(SavedView);
