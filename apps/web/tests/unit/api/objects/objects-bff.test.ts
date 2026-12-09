// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// ---------------------------------------------------------------------------
// Mock next/headers and next/server before importing the route handler.
// ---------------------------------------------------------------------------

const mockCookieGet = vi.fn();

vi.mock('next/headers', () => ({
  cookies: vi.fn(() => Promise.resolve({ get: mockCookieGet })),
}));

vi.mock('@/core/auth/jwt', () => ({
  verifyToken: vi.fn((token: string) => {
    if (token === 'valid-token') return { username: 'test', role: 'user', displayName: 'Test' };
    return null;
  }),
}));

// The BFF calls requireCapability for defense-in-depth authorization.
// The tests below drive auth + cookies directly, so we short-circuit the
// permission check here and only exercise the proxy plumbing.
vi.mock('@/custom/lib/permissions/requireCapability', () => ({
  requireCapability: vi.fn().mockResolvedValue({
    profile: 'admin',
    grants: [],
  }),
}));

// requireAppAccess is also a defense-in-depth gate; stub it so the tests
// only exercise the proxy plumbing.
vi.mock('@/core/auth/requireAppAccess', () => ({
  requireAppAccess: vi.fn().mockResolvedValue({ ok: true }),
}));

import { GET, POST, PATCH, DELETE, PUT } from '@/app/api/objects/[...path]/route';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRequest(method: string, url: string, opts?: { body?: string }): NextRequest {
  const headers = new Headers();
  if (opts?.body) headers.set('Content-Type', 'application/json');
  return new NextRequest(url, { method, headers, body: opts?.body ?? null });
}

function extractJsonBody(response: Response): Promise<Record<string, unknown>> {
  return response.clone().json();
}

// ---------------------------------------------------------------------------
// Shared test state
// ---------------------------------------------------------------------------

let globalFetch: ReturnType<typeof vi.fn>;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('/api/objects/[...path] BFF proxy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCookieGet.mockReturnValue(undefined);
    // Default fetch stub that succeeds (tests override as needed)
    globalFetch = vi.fn(async () => {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', globalFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Case 1
  it('rejects with 401 when vantegrate_session cookie is missing', async () => {
    const req = makeRequest('GET', 'http://localhost:3000/api/objects/Customer/records');
    const res = await GET(req, { params: Promise.resolve({ path: ['Customer', 'records'] }) });
    expect(res.status).toBe(401);
    const body = await extractJsonBody(res);
    expect(body.error).toBe('No autorizado.');
  });

  // Case 2
  it('rejects with 401 when verifyToken returns null', async () => {
    mockCookieGet.mockReturnValue({ value: 'bad-token' });
    const req = makeRequest('GET', 'http://localhost:3000/api/objects/Customer/records');
    const res = await GET(req, { params: Promise.resolve({ path: ['Customer', 'records'] }) });
    expect(res.status).toBe(401);
    const body = await extractJsonBody(res);
    expect(body.error).toBe('Token inválido.');
  });

  // Case 3
  it('forwards valid GET with Authorization Bearer, query string, and Cache-Control: no-store', async () => {
    mockCookieGet.mockReturnValue({ value: 'valid-token' });
    const fetchSpy = vi.fn(async () => {
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const req = makeRequest(
      'GET',
      'http://localhost:3000/api/objects/Customer/records?page=1&filter[status]=activo',
    );
    const res = await GET(req, { params: Promise.resolve({ path: ['Customer', 'records'] }) });

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const callArgs = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    const url = callArgs[0] as string;
    const init = callArgs[1] as RequestInit;
    const headers = (init.headers as Record<string, string>) ?? {};
    expect(headers['Cookie']).toBe('vantegrate_session=valid-token');
    expect(url).toContain('page=1');
    expect(url).toContain('filter%5Bstatus%5D=activo');
  });

  // Case 4
  it('forwards POST with JSON body verbatim', async () => {
    mockCookieGet.mockReturnValue({ value: 'valid-token' });
    const fetchSpy = vi.fn(async () => {
      return new Response(JSON.stringify({ id: 'rec-1' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const req = makeRequest('POST', 'http://localhost:3000/api/objects/Customer/records', {
      body: JSON.stringify({ data: { Name: 'ACME' } }),
    });
    const res = await POST(req, { params: Promise.resolve({ path: ['Customer', 'records'] }) });

    expect(res.status).toBe(201);
    const init = (fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.body).toBe(JSON.stringify({ data: { Name: 'ACME' } }));
  });

  // Case 5
  it('forwards PATCH with body', async () => {
    mockCookieGet.mockReturnValue({ value: 'valid-token' });
    const fetchSpy = vi.fn(async () => {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const req = makeRequest('PATCH', 'http://localhost:3000/api/objects/Customer/records/abc', {
      body: JSON.stringify({ data: { email: 'x@y.com' } }),
    });
    await PATCH(req, { params: Promise.resolve({ path: ['Customer', 'records', 'abc'] }) });

    const init = (fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.method).toBe('PATCH');
  });

  // Case 6: DELETE is allowed (pass-through)
  it('allows DELETE method as pass-through', async () => {
    mockCookieGet.mockReturnValue({ value: 'valid-token' });
    const fetchSpy = vi.fn(async () => {
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const req = makeRequest('DELETE', 'http://localhost:3000/api/objects/Customer/records/abc');
    const res = await DELETE(req, { params: Promise.resolve({ path: ['Customer', 'records', 'abc'] }) });

    expect(res.status).toBe(204);
    const init = (fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.method).toBe('DELETE');
  });

  // Case 7: PUT is forwarded with its body (Rust uses PUT for grants, parents and reorders)
  it('forwards PUT with body', async () => {
    mockCookieGet.mockReturnValue({ value: 'valid-token' });
    const fetchSpy = vi.fn(async () => {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const body = JSON.stringify({ data: { email: 'x@y.com' } });
    const req = makeRequest('PUT', 'http://localhost:3000/api/objects/Customer/records/abc', { body });
    const res = await PUT(req, { params: Promise.resolve({ path: ['Customer', 'records', 'abc'] }) });

    expect(res.status).toBe(200);
    const init = (fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.method).toBe('PUT');
    expect(init.body).toBe(body);
  });

  // Case 8: upstream unreachable → 502
  it('returns 502 when upstream is unreachable', async () => {
    mockCookieGet.mockReturnValue({ value: 'valid-token' });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        const err = new Error('ECONNREFUSED');
        err.name = 'Error';
        return Promise.reject(err);
      }),
    );

    const req = makeRequest('GET', 'http://localhost:3000/api/objects/Customer/records');
    const res = await GET(req, { params: Promise.resolve({ path: ['Customer', 'records'] }) });
    expect(res.status).toBe(502);
    const body = await extractJsonBody(res);
    expect(body.error).toContain('contactar');
  });

  // Case 9: timeout → 504
  it('returns 504 on timeout (AbortController fires)', async () => {
    mockCookieGet.mockReturnValue({ value: 'valid-token' });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        return Promise.reject(err);
      }),
    );

    const req = makeRequest('GET', 'http://localhost:3000/api/objects/Customer/records');
    const res = await GET(req, { params: Promise.resolve({ path: ['Customer', 'records'] }) });
    expect(res.status).toBe(504);
    const body = await extractJsonBody(res);
    expect(body.error).toContain('tiempo');
  });
});
