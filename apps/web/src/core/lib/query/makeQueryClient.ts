import { QueryClient } from '@tanstack/react-query';

/**
 * Defaults keep the behavior of the fetch effects this layer replaced: a
 * failed load surfaces at once (no retries) and every mount loads fresh data.
 */
export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 0,
        retry: false,
        refetchOnWindowFocus: false,
      },
    },
  });
}
