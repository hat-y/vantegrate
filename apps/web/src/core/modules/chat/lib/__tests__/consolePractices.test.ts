/**
 * How to prove each console practice.
 *
 * Automated (this file and the inbox tests):
 * - URL: ChatConsoleInbox.test "selecting a view" expects `replace` with `view=mine`.
 * - Stale list: the same file, "keeps the rows on screen while the next view is still loading".
 * - Prefetch: "prefetches a conversation when the pointer reaches its row".
 * - Abort and poll dedup: the two tests below.
 *
 * In Bravik, after this branch is deployed, with the admin session:
 * - Open /sellium/chat-console. The list must not jump down behind a "Cargando" row.
 * - Click Mías. The address becomes `?view=mine` and the rows stay until the new page arrives.
 * - Asignar, Tomar, Enviar, Cerrar and Refrescar must not reload the document
 *   (the tab stays, the thread does not flash blank).
 * - Hover a row, then open it: the thread should be waiting, not a fresh spinner.
 * - With a long list, scrolling keeps a bounded number of row nodes.
 * - Asignar is a dialog: Tab stays inside it, Escape closes it, focus returns to the button.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { listConversations } from '@/core/modules/chat/lib/chatApi';
import { shouldPoll } from '@/core/modules/chat/lib/chatConsoleQueries';

describe('console practices', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('skips the poll while a list request is already in flight or the tab is hidden', () => {
    expect(shouldPoll('fetching', false)).toBe(false);
    expect(shouldPoll('idle', true)).toBe(false);
    expect(shouldPoll('idle', false)).toBe(true);
  });

  it('forwards the abort signal so a view change cancels the previous list', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ conversations: [], nextCursor: null }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    await listConversations({ view: 'mine', signal: controller.signal });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBe(controller.signal);
  });
});
