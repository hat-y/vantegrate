import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));

vi.mock('@/core/auth/jwt', () => ({
  verifyToken: vi.fn(),
}));

vi.mock('@/app/api/core/_shared', () => ({
  authorizeCoreRequest: vi.fn(),
}));

vi.mock('@/core/auth/requireAppAccess', () => ({
  requireAppAccess: vi.fn().mockResolvedValue(undefined),
  appNameForCorePath: (segments: string[]) => {
    const head = segments[0]?.toLowerCase() ?? '';
    if (head === 'orders' || head === 'objects') return 'sellium';
    if (head === 'arconte') return 'arconte';
    return null;
  },
}));

import { cookies } from 'next/headers';
import { verifyToken } from '@/core/auth/jwt';
import { authorizeCoreRequest } from '../_shared';

const originalFetch = global.fetch;

describe('/api/core/[...path] BFF proxy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BACK_URL = 'http://localhost:3002';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    delete process.env.BACK_URL;
  });

  function mockAuthOk() {
    (cookies as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: 'valid-token' }),
    });
    (verifyToken as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      username: 'admin',
      role: 'admin',
      displayName: 'Admin',
      profile: 'admin',
    });
    (authorizeCoreRequest as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      cookieHeader: 'vantegrate_session=valid-token',
    });
  }

  function mockAuthFail(status = 401) {
    (authorizeCoreRequest as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: 'No autorizado.' }), { status }),
    });
  }

  function makeRequest(method: string, path = 'leads') {
    const url = `http://localhost:3000/api/core/${path}`;
    return new Request(url, { method });
  }

  it('returns 401 from BFF when auth fails', async () => {
    mockAuthFail(401);
    const { GET } = await import('../[...path]/route');
    const res = await GET(makeRequest('GET') as never, {
      params: Promise.resolve({ path: ['leads'] }),
    });
    expect(res.status).toBe(401);
  });

  it('forwards GET to upstream and returns 200 with body', async () => {
    mockAuthOk();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: [], total: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import('../[...path]/route');
    const res = await GET(makeRequest('GET') as never, {
      params: Promise.resolve({ path: ['leads'] }),
    });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = fetchMock.mock.calls[0]?.[0] as string;
    expect(calledUrl).toBe('http://localhost:3002/api/leads');
    const calledInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(calledInit.method).toBe('GET');
    const headers = calledInit.headers as Record<string, string>;
    // Stage 7B-2: Cookie header replaces Authorization Bearer.
    expect(headers.Cookie).toBe('vantegrate_session=valid-token');
    expect(headers.Authorization).toBeUndefined();
  });

  it('rejects PUT with 405', async () => {
    mockAuthOk();
    const { PUT } = await import('../[...path]/route');
    const res = await PUT();
    expect(res.status).toBe(405);
  });

  it('rejects DELETE with 405', async () => {
    mockAuthOk();
    const { DELETE } = await import('../[...path]/route');
    const res = await DELETE();
    expect(res.status).toBe(405);
  });

  it('forwards POST body and Cookie header', async () => {
    mockAuthOk();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'abc', name: 'Test' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const { POST } = await import('../[...path]/route');
    const req = new Request('http://localhost:3000/api/core/leads', {
      method: 'POST',
      body: JSON.stringify({ name: 'Test' }),
      headers: { 'content-type': 'application/json' },
    });
    const res = await POST(req as never, {
      params: Promise.resolve({ path: ['leads'] }),
    });

    expect(res.status).toBe(201);
    const calledInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(calledInit.method).toBe('POST');
    expect(calledInit.body).toBe('{"name":"Test"}');
    const headers = calledInit.headers as Record<string, string>;
    expect(headers.Cookie).toBe('vantegrate_session=valid-token');
    expect(headers.Authorization).toBeUndefined();
  });
});

