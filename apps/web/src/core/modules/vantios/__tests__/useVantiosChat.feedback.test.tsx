// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useVantiosChat } from '../useVantiosChat';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const THREAD = {
  id: 't1',
  title: 'Facturas',
  appSlug: null,
  createdAt: '2026-12-10T19:42:00Z',
  updatedAt: '2026-12-10T19:42:00Z',
  messages: [
    { id: 'm1', role: 'user', content: 'hola', toolTrace: [], createdAt: '2026-12-10T19:42:00Z' },
    {
      id: 'm2',
      role: 'assistant',
      content: 'Buenas',
      toolTrace: [],
      createdAt: '2026-12-10T19:42:03Z',
      feedback: { messageId: 'm2', rating: 'down', reason: 'wrong_data', comment: 'mal', updatedAt: '2026-12-10T19:43:00Z' },
    },
    { id: 'm3', role: 'user', content: 'otra', toolTrace: [], createdAt: '2026-12-10T19:44:00Z' },
    { id: 'm4', role: 'assistant', content: 'Dale', toolTrace: [], createdAt: '2026-12-10T19:44:03Z' },
  ],
};

type Call = { url: string; method: string; body?: string };
let calls: Call[];
let putStatus: number;

beforeEach(() => {
  calls = [];
  putStatus = 200;
  window.sessionStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url === '/api/ai/threads/t1') {
        return new Response(JSON.stringify(THREAD), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      calls.push({ url, method, body: init?.body as string | undefined });
      return new Response(null, { status: method === 'DELETE' ? 204 : putStatus });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function loaded() {
  const hook = renderHook(() => useVantiosChat(() => null));
  await act(async () => {
    expect(await hook.result.current.loadThread('t1')).toBe(true);
  });
  return hook;
}

describe('the person\'s 👍/👎 in the chat (S28)', () => {
  it('shows the mark the server stored for each answer of a loaded conversation', async () => {
    const { result } = await loaded();
    const [, answer, , other] = result.current.messages;
    expect(answer).toMatchObject({
      serverId: 'm2',
      feedback: { rating: 'down', reason: 'wrong_data', comment: 'mal' },
    });
    expect(other.feedback).toBeNull();
  });

  it('PUTs the mark on the server id of the answer and shows it at once', async () => {
    const { result } = await loaded();
    let saved = false;
    await act(async () => {
      saved = await result.current.rate('m4', { rating: 'down', reason: 'too_slow', comment: 'tardó' });
    });
    expect(saved).toBe(true);
    expect(calls).toEqual([
      {
        url: '/api/ai/messages/m4/feedback',
        method: 'PUT',
        body: JSON.stringify({ rating: 'down', reason: 'too_slow', comment: 'tardó' }),
      },
    ]);
    expect(result.current.messages[3].feedback).toEqual({ rating: 'down', reason: 'too_slow', comment: 'tardó' });
  });

  it('withdraws a mark with DELETE', async () => {
    const { result } = await loaded();
    await act(async () => {
      expect(await result.current.rate('m2', null)).toBe(true);
    });
    expect(calls).toEqual([{ url: '/api/ai/messages/m2/feedback', method: 'DELETE', body: undefined }]);
    expect(result.current.messages[1].feedback).toBeNull();
  });

  it('goes back to the previous mark when the server refuses', async () => {
    const { result } = await loaded();
    putStatus = 500;
    await act(async () => {
      expect(await result.current.rate('m2', { rating: 'up', reason: null, comment: null })).toBe(false);
    });
    await waitFor(() => expect(result.current.messages[1].feedback).toMatchObject({ rating: 'down', reason: 'wrong_data' }));
  });

  it('does nothing for a message the server never gave an id to', async () => {
    const { result } = await loaded();
    await act(async () => {
      expect(await result.current.rate('a-9', { rating: 'up', reason: null, comment: null })).toBe(false);
    });
    expect(calls).toEqual([]);
  });
});
