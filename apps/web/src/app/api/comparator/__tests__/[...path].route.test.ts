/**
 * Tests for the `/api/comparator/[...path]` BFF proxy.
 *
 * Focus of this file: the proxy MUST NOT pass an HTML (or otherwise
 * non-JSON) upstream body through to the client as if it were JSON.
 * The browser-side client (`src/custom/components/sellium/comparator/api.ts`)
 * unconditionally runs `JSON.parse(text)` on a 2xx response, so a leaked
 * HTML body crashes with `SyntaxError` and the failure is much harder to
 * diagnose than a clean JSON envelope.
 *
 * Strategy:
 *   - Mock `authorizeComparatorRequest` so the proxy reaches the upstream.
 *   - Mock `global.fetch` so we control what the upstream returns.
 *   - Assert that the proxy returns a JSON envelope `{ error, detail? }`
 *     with a sensible status when the upstream body is non-JSON, and that
 *     the happy JSON pass-through is unchanged.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));

vi.mock('@/core/auth/jwt', () => ({
  verifyToken: vi.fn(),
}));

vi.mock('@/app/api/comparator/_shared', () => ({
  authorizeComparatorRequest: vi.fn(),
}));

import { authorizeComparatorRequest } from '../_shared';

const originalFetch = global.fetch;

describe('/api/comparator/[...path] non-JSON upstream responses', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BACK_URL = 'http://localhost:3001';
    (authorizeComparatorRequest as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      cookieHeader: 'vantegrate_session=valid-token',
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    delete process.env.BACK_URL;
  });

  function makeRequest(method: string, path: string): NextRequest {
    return new NextRequest(`http://localhost:3000/api/comparator/${path}`, { method });
  }

  it('replaces upstream 200 HTML body (Content-Type: text/html) with a JSON 502 envelope', async () => {
    const html = '<!DOCTYPE html><html><body>404 Not Found</body></html>';
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import('../[...path]/route');
    const res = await GET(makeRequest('GET', 'models/candidates'), {
      params: Promise.resolve({ path: ['models', 'candidates'] }),
    });

    expect(res.status).toBe(502);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    const body = (await res.json()) as { error: string; detail?: string };
    expect(body.error).toMatch(/no-JSON/i);
    expect(body.detail).toBeDefined();
    expect(body.detail?.length).toBeLessThanOrEqual(200);
    expect(body.detail).toContain('404');
  });

  it('replaces upstream 200 HTML body with missing Content-Type using a JSON 502 envelope', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('<!doctype html><html><body>oops</body></html>', {
        status: 200,
        headers: {},
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import('../[...path]/route');
    const res = await GET(makeRequest('GET', 'models/candidates'), {
      params: Promise.resolve({ path: ['models', 'candidates'] }),
    });

    expect(res.status).toBe(502);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/no-JSON/i);
  });

  it('preserves upstream 5xx status when the body is HTML (503 → 503 envelope)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('<html><body>Service Unavailable</body></html>', {
        status: 503,
        headers: { 'content-type': 'text/html' },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import('../[...path]/route');
    const res = await GET(makeRequest('GET', 'models/candidates'), {
      params: Promise.resolve({ path: ['models', 'candidates'] }),
    });

    expect(res.status).toBe(503);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    const body = (await res.json()) as { error: string; detail?: string };
    expect(body.error).toMatch(/no-JSON/i);
  });

  it('preserves upstream 4xx status when the body is HTML (404 → 404 envelope)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('<html><body>Not Found</body></html>', {
        status: 404,
        headers: { 'content-type': 'text/html' },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import('../[...path]/route');
    const res = await GET(makeRequest('GET', 'models/candidates'), {
      params: Promise.resolve({ path: ['models', 'candidates'] }),
    });

    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/no-JSON/i);
  });

  it('replaces an HTML body even when Content-Type lies (claims application/json)', async () => {
    // Defense in depth: some CDNs / reverse proxies are misconfigured to
    // serve an auth wall or error page with `Content-Type: application/json`.
    // The body-shape signal must still catch this.
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('<!DOCTYPE html><html><body>Access Denied</body></html>', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import('../[...path]/route');
    const res = await GET(makeRequest('GET', 'models/candidates'), {
      params: Promise.resolve({ path: ['models', 'candidates'] }),
    });

    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string; detail?: string };
    expect(body.error).toMatch(/no-JSON/i);
    expect(body.detail).toContain('Access Denied');
  });

  it('preserves upstream 200 JSON pass-through unchanged', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ models: ['a', 'b'] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import('../[...path]/route');
    const res = await GET(makeRequest('GET', 'models/candidates'), {
      params: Promise.resolve({ path: ['models', 'candidates'] }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    const body = (await res.json()) as { models: string[] };
    expect(body).toEqual({ models: ['a', 'b'] });

    // Stage 7B-2 transport contract: the proxy must forward the raw
    // `Cookie: vantegrate_session=<token>` header from
    // `authorizeComparatorRequest` and MUST NOT set an `Authorization`
    // header (the upstream reads the session off the cookie).
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers.Cookie).toBe('vantegrate_session=valid-token');
    expect(headers.Authorization).toBeUndefined();
  });

  it('preserves upstream 4xx JSON pass-through unchanged', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Forbidden' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import('../[...path]/route');
    const res = await GET(makeRequest('GET', 'models/candidates'), {
      params: Promise.resolve({ path: ['models', 'candidates'] }),
    });

    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: string };
    expect(body).toEqual({ error: 'Forbidden' });
  });

  it('preserves upstream 200 with empty body (no envelope replacement)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('', { status: 200, headers: {} }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import('../[...path]/route');
    const res = await GET(makeRequest('GET', 'models/candidates'), {
      params: Promise.resolve({ path: ['models', 'candidates'] }),
    });

    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toBe('');
  });

  it('logs a warning when the upstream returns HTML', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('<!DOCTYPE html><html></html>', {
        status: 502,
        headers: { 'content-type': 'text/html' },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const { GET } = await import('../[...path]/route');
    await GET(makeRequest('GET', 'models/candidates'), {
      params: Promise.resolve({ path: ['models', 'candidates'] }),
    });

    const warnings = warnSpy.mock.calls.map((args) => args.map(String).join(' '));
    const match = warnings.find((w) => w.includes('[comparator-proxy] upstream returned HTML'));
    expect(match).toBeDefined();
    // Must include the method + url so ops can correlate with logs.
    expect(match).toContain('GET');
    expect(match).toContain('http://localhost:3001/api/comparator/models/candidates');
    expect(match).toContain('502');
    warnSpy.mockRestore();
  });
});
