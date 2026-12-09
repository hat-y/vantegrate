// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// ---------------------------------------------------------------------------
// Mocks — shared with objects-bff test.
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

// ---------------------------------------------------------------------------
// System under test
// ---------------------------------------------------------------------------

import { GET } from '@/app/api/admin/custom-objects/[...path]/route';

function extractJsonBody(response: Response): Promise<Record<string, unknown>> {
  return response.clone().json();
}

// ---------------------------------------------------------------------------
// Tests — 3 minimal forwarding smoke cases
// ---------------------------------------------------------------------------

describe('/api/admin/custom-objects/[...path] BFF proxy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Case 1: valid session + GET → upstream invoked
  it('forwards valid GET to upstream /api/admin/custom-objects', async () => {
    mockCookieGet.mockReturnValue({ value: 'valid-token' });

    let capturedUrl = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        capturedUrl = url;
        return new Response(JSON.stringify({ items: [], total: 0, page: 1, pageSize: 20 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    const req = new NextRequest('http://localhost:3000/api/admin/custom-objects/objects');
    const res = await GET(req, { params: Promise.resolve({ path: ['objects'] }) });

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(capturedUrl).toContain('/api/v1/admin/custom-objects/objects');
  });

  // Case 2: missing cookie → 401
  it('rejects with 401 when vantegrate_session cookie is missing', async () => {
    mockCookieGet.mockReturnValue(undefined);

    const req = new NextRequest('http://localhost:3000/api/admin/custom-objects/objects');
    const res = await GET(req, { params: Promise.resolve({ path: ['objects'] }) });

    expect(res.status).toBe(401);
    const body = await extractJsonBody(res);
    expect(body.error).toBe('No autorizado.');
  });

  // Case 3: upstream 403 is forwarded (non-admin reaching admin routes)
  it('forwards upstream 403 envelope verbatim', async () => {
    mockCookieGet.mockReturnValue({ value: 'valid-token' });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(
          JSON.stringify({ statusCode: 403, error: 'Forbidden', message: 'Admin required', code: 'FORBIDDEN' }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const req = new NextRequest('http://localhost:3000/api/admin/custom-objects/objects');
    const res = await GET(req, { params: Promise.resolve({ path: ['objects'] }) });

    expect(res.status).toBe(403);
    const body = await extractJsonBody(res);
    expect(body.code).toBe('FORBIDDEN');
  });
});
