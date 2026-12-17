'use client';

import React, { useContext, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientContext, QueryClientProvider } from '@tanstack/react-query';

/**
 * Ensures React Query hooks inside VantiOS components work both inside the app shell
 * (reusing the global QueryClientProvider) and in standalone tests without boilerplate.
 */
export function VantiosQueryBoundary({ children }: { children: ReactNode }) {
  const existing = useContext(QueryClientContext);
  const [fallbackClient] = useState<QueryClient | null>(() =>
    existing
      ? null
      : new QueryClient({
          defaultOptions: {
            queries: { retry: false, gcTime: 0 },
            mutations: { retry: false },
          },
        }),
  );

  if (existing || !fallbackClient) {
    return <>{children}</>;
  }
  return <QueryClientProvider client={fallbackClient}>{children}</QueryClientProvider>;
}
