import type { ReactElement, ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderOptions } from '@testing-library/react';
import { makeQueryClient } from './makeQueryClient';

/** Fresh client per call; retries off so failures surface immediately. */
export function createTestQueryClient() {
  return makeQueryClient({ retry: false });
}

export function QueryTestWrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={createTestQueryClient()}>{children}</QueryClientProvider>;
}

export function renderWithQuery(ui: ReactElement, options?: Omit<RenderOptions, 'wrapper'>) {
  return render(ui, { wrapper: QueryTestWrapper, ...options });
}
