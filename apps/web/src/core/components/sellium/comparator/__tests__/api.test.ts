// @vitest-environment jsdom
/**
 * Tests for the browser-side comparator client
 * (`src/custom/components/sellium/comparator/api.ts`).
 *
 * The client wraps `/api/comparator/*` calls. The hard contract it must
 * keep:
 *
 *   1. A 2xx response with valid JSON → return the parsed value.
 *   2. A 2xx response with an empty body → return `{}` (the comparator
 *      backend's `StoreStatus` endpoints may return empty 2xx bodies).
 *   3. A 2xx response with non-JSON body (e.g. an HTML error page leaked
 *      through the proxy) → throw `ComparatorApiError` carrying the
 *      response status. Without this, `JSON.parse` throws a SyntaxError
 *      that bubbles up unhandled into the React effect.
 *   4. A non-2xx response → throw `ComparatorApiError` with the status.
 *
 * We mock `globalThis.fetch` and assert behaviour via
 * `comparatorApi.listCandidates()` (a GET with no body).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComparatorApiError, comparatorApi } from '../api';

const originalFetch = globalThis.fetch;

function makeResponse(body: string, init?: { status?: number; contentType?: string }): Response {
  const status = init?.status ?? 200;
  const headers = new Headers();
  if (init?.contentType) headers.set('Content-Type', init.contentType);
  return new Response(body, { status, headers });
}

describe('comparator client api', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('returns parsed JSON for a 2xx JSON response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(JSON.stringify({ models: ['a', 'b'] }), {
        status: 200,
        contentType: 'application/json',
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await comparatorApi.listCandidates();
    expect(res).toEqual({ models: ['a', 'b'] });
  });

  it('returns {} for a 2xx response with an empty body', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse('', { status: 200, contentType: 'application/json' }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await comparatorApi.listCandidates();
    expect(res).toEqual({});
  });

  it('throws ComparatorApiError with the status when a 2xx body is not valid JSON', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse('<!DOCTYPE html><html><body>oops</body></html>', {
        status: 200,
        contentType: 'application/json',
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    let caught: unknown;
    try {
      await comparatorApi.listCandidates();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ComparatorApiError);
    expect((caught as ComparatorApiError).status).toBe(200);
    expect((caught as ComparatorApiError).message).toMatch(/no-JSON/i);
  });

  it('throws ComparatorApiError when a 2xx body is non-empty plain text', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse('Internal Server Error', {
        status: 200,
        contentType: 'text/plain',
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(comparatorApi.listCandidates()).rejects.toMatchObject({
      name: 'ComparatorApiError',
      status: 200,
      message: expect.stringMatching(/no-JSON/i),
    });
  });

  it('throws ComparatorApiError for a non-2xx response (existing behaviour preserved)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(JSON.stringify({ error: 'Forbidden' }), {
        status: 403,
        contentType: 'application/json',
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(comparatorApi.listCandidates()).rejects.toMatchObject({
      name: 'ComparatorApiError',
      status: 403,
    });
  });

  it('encodes the path segments into the catch-all URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeResponse(JSON.stringify({ models: [] }), {
        status: 200,
        contentType: 'application/json',
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await comparatorApi.listCandidates();
    const url = fetchMock.mock.calls[0]?.[0] as string;
    expect(url).toContain('/api/comparator/models/candidates');
  });
});
