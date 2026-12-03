// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { installJwt401Interceptor } from '../useLogoutCleanup';

interface MockFetchCall {
  input: RequestInfo | URL;
  init?: RequestInit;
}

function makeResponse(status: number, body: unknown = { ok: status < 400 }): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createMockFetch(
  responder: (call: MockFetchCall) => Response | Promise<Response>,
): { fetch: typeof fetch; calls: MockFetchCall[] } {
  const calls: MockFetchCall[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ input, init });
    return Promise.resolve(responder({ input, init }));
  }) as unknown as typeof fetch;
  return { fetch: fetchMock, calls };
}

function extractUrl(input: RequestInfo | URL): string {
  return typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.toString()
      : input.url;
}

describe('installJwt401Interceptor — transparent session refresh', () => {
  let onSessionExpired: ReturnType<typeof vi.fn>;
  let mockLocation: { href: string };
  let originalLocation: Location;
  let originalGlobalFetch: typeof fetch;

  beforeEach(() => {
    onSessionExpired = vi.fn();
    // Capture the genuine fetch BEFORE the interceptor patches it. We
    // restore this in afterEach so a test that forgot to detach() does
    // not leak the patched fetch into the next test.
    originalGlobalFetch = globalThis.fetch;
    // Stub window.location so we can assert on the redirect target
    // without actually navigating away mid-test (jsdom would otherwise
    // try to follow the assignment and confuse the test runner).
    mockLocation = { href: '' };
    originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      get: () => mockLocation,
      set: () => {
        // ignore — we never assign to window.location in tests
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
      writable: true,
    });
    // Defensive: even if a test failed before reaching detach(),
    // restore the genuine fetch so subsequent tests start clean.
    globalThis.fetch = originalGlobalFetch;
  });

  it('(a) 401 on /api/auth/login → NO refresh, no cleanup, return 401 unchanged', async () => {
    const { fetch: originalFetch, calls } = createMockFetch(() => makeResponse(401));
    const detach = installJwt401Interceptor(onSessionExpired, originalFetch);

    const res = await globalThis.fetch('/api/auth/login', { method: 'POST' });

    expect(res.status).toBe(401);
    expect(onSessionExpired).not.toHaveBeenCalled();
    expect(mockLocation.href).toBe('');
    // Only the original request — no refresh, no retry.
    expect(calls).toHaveLength(1);
    detach();
  });

  it('(b) 401 on /api/foo → refresh OK, retry returns 200, return 200', async () => {
    let fooCalls = 0;
    const { fetch: originalFetch, calls } = createMockFetch(({ input }) => {
      const url = extractUrl(input);
      if (url.startsWith('/api/auth/refresh')) {
        return makeResponse(200);
      }
      fooCalls += 1;
      // First call: 401. Retry: 200.
      return fooCalls === 1 ? makeResponse(401) : makeResponse(200);
    });
    const detach = installJwt401Interceptor(onSessionExpired, originalFetch);

    const res = await globalThis.fetch('/api/foo');

    expect(res.status).toBe(200);
    expect(onSessionExpired).not.toHaveBeenCalled();
    expect(mockLocation.href).toBe('');
    // 1 original + 1 refresh + 1 retry = 3 calls total.
    expect(calls).toHaveLength(3);
    expect(extractUrl(calls[0].input)).toBe('/api/foo');
    expect(extractUrl(calls[1].input)).toBe('/api/auth/refresh');
    expect(calls[1].init?.method).toBe('POST');
    expect(extractUrl(calls[2].input)).toBe('/api/foo');
    detach();
  });

  it('(c) 401 on /api/foo → refresh OK but retry ALSO 401 → return retry 401', async () => {
    let fooCalls = 0;
    const { fetch: originalFetch, calls } = createMockFetch(({ input }) => {
      const url = extractUrl(input);
      if (url.startsWith('/api/auth/refresh')) return makeResponse(200);
      fooCalls += 1;
      // Both original and retry return 401.
      return makeResponse(401);
    });
    const detach = installJwt401Interceptor(onSessionExpired, originalFetch);

    const res = await globalThis.fetch('/api/foo');

    expect(res.status).toBe(401);
    // Retry happens exactly once (not infinitely).
    expect(fooCalls).toBe(2);
    expect(calls.filter((c) => extractUrl(c.input) === '/api/foo')).toHaveLength(2);
    expect(calls.filter((c) => extractUrl(c.input) === '/api/auth/refresh')).toHaveLength(1);
    expect(onSessionExpired).not.toHaveBeenCalled();
    detach();
  });

  it('(d) 401 on /api/foo → refresh itself 401 → onSessionExpired + redirect to /login', async () => {
    const { fetch: originalFetch, calls } = createMockFetch(({ input }) => {
      const url = extractUrl(input);
      if (url.startsWith('/api/auth/refresh')) return makeResponse(401);
      return makeResponse(401);
    });
    const detach = installJwt401Interceptor(onSessionExpired, originalFetch);

    const res = await globalThis.fetch('/api/foo');

    expect(res.status).toBe(401);
    expect(onSessionExpired).toHaveBeenCalledTimes(1);
    expect(mockLocation.href).toBe('/login');
    // No retry when refresh fails — only the original + the refresh.
    expect(calls).toHaveLength(2);
    detach();
  });

  it('(e) 401 on /api/foo → refresh 5xx → onSessionExpired + redirect to /login', async () => {
    const { fetch: originalFetch } = createMockFetch(({ input }) => {
      const url = extractUrl(input);
      if (url.startsWith('/api/auth/refresh')) return makeResponse(503);
      return makeResponse(401);
    });
    const detach = installJwt401Interceptor(onSessionExpired, originalFetch);

    const res = await globalThis.fetch('/api/foo');

    expect(res.status).toBe(401);
    expect(onSessionExpired).toHaveBeenCalledTimes(1);
    expect(mockLocation.href).toBe('/login');
    detach();
  });

  it('(f) 3 concurrent 401s → ONE refresh call, all 3 retry', async () => {
    let refreshCount = 0;
    const { fetch: originalFetch, calls } = createMockFetch(({ input }) => {
      const url = extractUrl(input);
      if (url.startsWith('/api/auth/refresh')) {
        refreshCount += 1;
        return makeResponse(200);
      }
      // All /api/* (non-auth) calls return 401.
      return makeResponse(401);
    });
    const detach = installJwt401Interceptor(onSessionExpired, originalFetch);

    const [a, b, c] = await Promise.all([
      globalThis.fetch('/api/foo'),
      globalThis.fetch('/api/bar'),
      globalThis.fetch('/api/baz'),
    ]);

    // Each retry still returns 401 in this fixture (the mock responds
    // 401 to every non-auth url), so all three final responses are 401.
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(c.status).toBe(401);
    // Single-flight: exactly one refresh call regardless of concurrency.
    expect(refreshCount).toBe(1);
    // 3 originals + 1 refresh + 3 retries = 7 calls total.
    expect(calls).toHaveLength(7);
    expect(calls.filter((c) => extractUrl(c.input) === '/api/auth/refresh')).toHaveLength(1);
    expect(onSessionExpired).not.toHaveBeenCalled();
    detach();
  });

  it('(g) 401 on non-/api/* path (cross-origin healthcheck) → NO refresh, return 401', async () => {
    const { fetch: originalFetch, calls } = createMockFetch(() => makeResponse(401));
    const detach = installJwt401Interceptor(onSessionExpired, originalFetch);

    const res = await globalThis.fetch('https://example.com/health');

    expect(res.status).toBe(401);
    expect(onSessionExpired).not.toHaveBeenCalled();
    expect(mockLocation.href).toBe('');
    expect(calls).toHaveLength(1);
    detach();
  });

  it('(h) 200 on /api/foo → no refresh, return 200 as-is', async () => {
    const { fetch: originalFetch, calls } = createMockFetch(() => makeResponse(200));
    const detach = installJwt401Interceptor(onSessionExpired, originalFetch);

    const res = await globalThis.fetch('/api/foo');

    expect(res.status).toBe(200);
    expect(onSessionExpired).not.toHaveBeenCalled();
    expect(mockLocation.href).toBe('');
    expect(calls).toHaveLength(1);
    detach();
  });

  it('(i) POST with body → refresh OK, retry replays the same body verbatim', async () => {
    const seenBodies: Array<BodyInit | null | undefined> = [];
    let itemsCalls = 0;
    const { fetch: originalFetch, calls } = createMockFetch(({ input, init }) => {
      const url = extractUrl(input);
      if (url.startsWith('/api/auth/refresh')) return makeResponse(200);
      itemsCalls += 1;
      seenBodies.push(init?.body);
      // First hit: 401 (triggers refresh). Retry: 200.
      return itemsCalls === 1 ? makeResponse(401) : makeResponse(200);
    });
    const detach = installJwt401Interceptor(onSessionExpired, originalFetch);

    const body = JSON.stringify({ name: 'widget' });
    const res = await globalThis.fetch('/api/items', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
    });

    expect(res.status).toBe(200);
    // We captured two POST /api/items calls (original + retry) with the
    // same body string. The interceptor must NOT mutate or strip the body.
    expect(seenBodies).toEqual([body, body]);
    // 1 original POST + 1 refresh POST + 1 retry POST = 3 calls.
    expect(calls.filter((c) => extractUrl(c.input) === '/api/items')).toHaveLength(2);
    expect(calls.filter((c) => extractUrl(c.input) === '/api/auth/refresh')).toHaveLength(1);
    detach();
  });

  it('(j) detach() restores the genuine globalThis.fetch', () => {
    const genuine = globalThis.fetch;
    const { fetch: originalFetch } = createMockFetch(() => makeResponse(200));
    const detach = installJwt401Interceptor(onSessionExpired, originalFetch);

    expect(globalThis.fetch).not.toBe(genuine);

    detach();

    expect(globalThis.fetch).toBe(genuine);
  });
});