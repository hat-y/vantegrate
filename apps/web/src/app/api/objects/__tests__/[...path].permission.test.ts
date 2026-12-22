// @vitest-environment node
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));
vi.mock('@/core/auth/jwt', () => ({
  verifyToken: vi.fn(),
}));

const { mockRequireCapability, mockAuthorizeObjectsRequest, mockRequireAppAccess } =
  vi.hoisted(() => ({
    mockRequireCapability: vi.fn(),
    mockAuthorizeObjectsRequest: vi.fn(),
    mockRequireAppAccess: vi.fn(),
  }));

vi.mock('@/core/lib/permissions/requireCapability', () => ({
  requireCapability: mockRequireCapability,
}));

vi.mock('@/core/lib/permissions/fetchEffectiveGrants', () => ({
  fetchEffectiveGrants: async () => [],
}));
vi.mock('@/core/auth/requireAppAccess', () => ({
  requireAppAccess: mockRequireAppAccess,
}));

vi.mock('@/app/api/objects/_shared', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/app/api/objects/_shared');
  return {
    ...actual,
    authorizeObjectsRequest: mockAuthorizeObjectsRequest,
  };
});

import * as routeModule from '@/app/api/objects/[...path]/route';
const { GET, POST, PATCH, DELETE } = routeModule;

const originalFetch = global.fetch;

describe('/api/objects/[...path] permission enforcement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BACK_URL = 'http://bravik-back:3000';
    mockAuthorizeObjectsRequest.mockResolvedValue({
      ok: true,
      token: 'mock-token',
    });
    mockRequireAppAccess.mockResolvedValue(undefined);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    delete process.env.BACK_URL;
  });

  it('GET on a readable table forwards to the upstream', async () => {
    mockRequireCapability.mockResolvedValue({ profile: 'admin' });

    const upstreamBody = JSON.stringify({ items: [], total: 0, page: 1, pageSize: 20 });
    global.fetch = vi.fn().mockResolvedValue(
      new Response(upstreamBody, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const req = new Request('http://localhost/api/objects/Customer/records');
    const res = await GET(req as never, {
      params: Promise.resolve({ path: ['Customer', 'records'] }),
    });

    expect(res.status).toBe(200);
    expect(mockRequireCapability).toHaveBeenCalledWith({
      apiName: 'Customer',
      capability: 'read',
    });
  });

  it('GET does not depend on app visibility: object grants decide (S29)', async () => {
    mockRequireCapability.mockResolvedValue({ profile: 'admin' });
    // Would deny if the route still consulted the app gate.
    mockRequireAppAccess.mockRejectedValue(
      Object.assign(new Error('denied'), { statusCode: 403, code: 'APP_DENIED' }),
    );
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const req = new Request('http://localhost/api/objects/Customer/records');
    const res = await GET(req as never, {
      params: Promise.resolve({ path: ['Customer', 'records'] }),
    });

    expect(res.status).toBe(200);
    expect(mockRequireAppAccess).not.toHaveBeenCalled();
    expect(mockRequireCapability).toHaveBeenCalledWith({
      apiName: 'Customer',
      capability: 'read',
    });
  });

  it('GET on an unreadable table returns 404 and does NOT call upstream', async () => {
    mockRequireCapability.mockRejectedValue(
      Object.assign(new Error('forbidden'), {
        statusCode: 404,
        code: 'OBJECT_NOT_FOUND',
      }),
    );

    const fetchSpy = vi.fn();
    global.fetch = fetchSpy;

    const req = new Request('http://localhost/api/objects/HiddenTable/records');
    const res = await GET(req as never, {
      params: Promise.resolve({ path: ['HiddenTable', 'records'] }),
    });

    expect(res.status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('POST without create capability returns 403', async () => {
    mockRequireCapability.mockRejectedValue(
      Object.assign(new Error('forbidden'), {
        statusCode: 403,
        code: 'FORBIDDEN',
      }),
    );

    const req = new Request('http://localhost/api/objects/Customer/records', {
      method: 'POST',
    });
    const res = await POST(req as never, {
      params: Promise.resolve({ path: ['Customer', 'records'] }),
    });

    expect(res.status).toBe(403);
  });

  it('PATCH without edit capability returns 403', async () => {
    mockRequireCapability.mockRejectedValue(
      Object.assign(new Error('forbidden'), {
        statusCode: 403,
        code: 'FORBIDDEN',
      }),
    );

    const req = new Request('http://localhost/api/objects/Customer/records/rec-1', {
      method: 'PATCH',
    });
    const res = await PATCH(req as never, {
      params: Promise.resolve({ path: ['Customer', 'records', 'rec-1'] }),
    });

    expect(res.status).toBe(403);
  });

  it('DELETE without delete capability returns 403', async () => {
    mockRequireCapability.mockRejectedValue(
      Object.assign(new Error('forbidden'), {
        statusCode: 403,
        code: 'FORBIDDEN',
      }),
    );

    const req = new Request('http://localhost/api/objects/Customer/records/rec-1', {
      method: 'DELETE',
    });
    const res = await DELETE(req as never, {
      params: Promise.resolve({ path: ['Customer', 'records', 'rec-1'] }),
    });

    expect(res.status).toBe(403);
  });

  it('GET on a record-level path maps OBJECT_NOT_FOUND to RECORD_NOT_FOUND', async () => {
    mockRequireCapability.mockRejectedValue(
      Object.assign(new Error('forbidden'), {
        statusCode: 404,
        code: 'OBJECT_NOT_FOUND',
      }),
    );

    const req = new Request('http://localhost/api/objects/Customer/records/rec-1');
    const res = await GET(req as never, {
      params: Promise.resolve({ path: ['Customer', 'records', 'rec-1'] }),
    });

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.code).toBe('RECORD_NOT_FOUND');
  });
});
