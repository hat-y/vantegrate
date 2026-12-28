import { useQueries, useQuery } from '@tanstack/react-query';
import { channelSitesQueryKey, fetchChannelSites } from '@/core/setup/channels/client';

const options = (id: string) => ({
  queryKey: channelSitesQueryKey(id),
  queryFn: () => fetchChannelSites(id),
  retry: false,
});

/** The sites of one web chat. */
export const useChannelSites = (id: string, enabled: boolean) => useQuery({ ...options(id), enabled });

/** The sites of each web chat of the list, by line id; a line not read yet has no entry. */
export function useSitesByLine(ids: string[]) {
  const queries = useQueries({ queries: ids.map(options) });
  return new Map(
    ids.map((id, i) => [id, { sites: queries[i]!.data?.sites, failed: queries[i]!.isError }] as const),
  );
}
