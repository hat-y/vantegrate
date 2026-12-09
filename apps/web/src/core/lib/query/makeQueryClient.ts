import { QueryClient } from '@tanstack/react-query';

export function makeQueryClient(overrides?: { retry?: boolean | number }): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        ...(overrides?.retry !== undefined ? { retry: overrides.retry } : {}),
      },
    },
  });
}
