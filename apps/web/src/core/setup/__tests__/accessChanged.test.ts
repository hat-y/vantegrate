// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryObserver } from '@tanstack/react-query';
import { createTestQueryClient } from '@/core/lib/query/testUtils';
import { PERMISSION_SETS_KEY, USERS_QUERY_KEY, accessChanged } from '../queryKeys';

afterEach(() => vi.unstubAllGlobals());

describe('accessChanged', () => {
  it('does not keep the answer that left before the change in a read made of several', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"apps":[]}', { status: 200 })));
    const client = createTestQueryClient();
    const answers: Array<(value: string) => void> = [];
    const part = {
      queryKey: PERMISSION_SETS_KEY,
      queryFn: () => new Promise<string>((resolve) => answers.push(resolve)),
      retry: false as const,
    };
    const observer = new QueryObserver(client, {
      queryKey: [...USERS_QUERY_KEY, 'access'],
      queryFn: () => client.fetchQuery(part),
      retry: false,
    });
    const seen: unknown[] = [];
    const stop = observer.subscribe((result) => seen.push(result.data));
    await vi.waitFor(() => expect(answers).toHaveLength(1));

    accessChanged(client);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!('after');
    answers[0]!('before');
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe('after'));
    expect(seen).not.toContain('before');
    stop();
  });
});
