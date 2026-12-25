// The states of the uploads: the API answers 500 ids at most, so a longer queue is asked in parts.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { arconteDocuments } from '../client';

afterEach(() => vi.unstubAllGlobals());

describe('arconteDocuments.states', () => {
  it('asks in parts of 500 and joins the answers', async () => {
    const sent: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const { ids } = JSON.parse(init.body as string) as { ids: string[] };
        sent.push(ids.length);
        return new Response(JSON.stringify({ documents: ids.map((id) => ({ id, status: 'review' })) }));
      }),
    );
    const ids = Array.from({ length: 1201 }, (_, i) => `d${i}`);
    const out = await arconteDocuments.states(ids);
    expect(sent).toEqual([500, 500, 201]);
    expect(out.map((d) => d.id)).toEqual(ids);
  });
});
