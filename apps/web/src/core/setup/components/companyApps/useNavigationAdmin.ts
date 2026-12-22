'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useToast } from '@/core/components/ui/Toast';
import { userMessage } from '@/core/lib/errors/userError';
import { NAVIGATION_QUERY_KEY, fetchNavigation, write, type Write } from './client';

/** Makes one change and says it was done; returns why it was not, or `null`. */
export type Change = (op: Write, done: string) => Promise<string | null>;

export function useNavigationAdmin() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const query = useQuery({ queryKey: NAVIGATION_QUERY_KEY, queryFn: fetchNavigation, retry: false });
  const mutation = useMutation({
    mutationFn: write,
    onSettled: () => queryClient.invalidateQueries({ queryKey: NAVIGATION_QUERY_KEY }),
  });
  const change: Change = async (op, done) => {
    try {
      await mutation.mutateAsync(op);
      toast({ title: done, type: 'success' });
      return null;
    } catch (err) {
      return userMessage(err, 'No se pudo completar la operación.');
    }
  };
  return { query, change, busy: mutation.isPending };
}
