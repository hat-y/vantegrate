// @vitest-environment node
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));
vi.mock('@/core/auth/jwt', () => ({
  verifyToken: vi.fn(),
}));

const { mockResolvePermissionsFromUpstream, mockAuthorize } = vi.hoisted(() => ({
  mockResolvePermissionsFromUpstream: vi.fn(),
  mockAuthorize: vi.fn(),
}));

vi.mock('@/app/api/permissions/_shared', () => ({
  resolvePermissionsFromUpstream: mockResolvePermissionsFromUpstream,
  authorizePermissionsRequest: mockAuthorize,
}));

import * as routeModule from '@/app/api/permissions/[profile]/route';
type RouteHandler = (
  req: Request,
  ctx: { params: Promise<Record<string, string>> },
) => Promise<Response>;
const GET = routeModule.GET as unknown as RouteHandler;
const POST = routeModule.POST as unknown as RouteHandler;
const PUT = routeModule.PUT as unknown as RouteHandler;
const PATCH = routeModule.PATCH as unknown as RouteHandler;
const DELETE = routeModule.DELETE as unknown as RouteHandler;

const originalFetch = global.fetch;

describe('/api/permissions/[profile] route handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BACK_URL = 'http://bravik-back:3000';
    mockAuthorize.mockResolvedValue({
      ok: true,
      token: 'mock-token',
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    delete process.env.BACK_URL;
  });

  it('GET on admin returns the upstream capability map with Cache-Control', async () => {
    mockResolvePermissionsFromUpstream.mockResolvedValue({
      Customer: new Set(['read', 'create', 'edit', 'delete']),
    });

    const req = new Request('http://localhost/api/permissions/admin');
    const res = await GET(req as never, { params: Promise.resolve({ profile: 'admin' }) });

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=30');
  });

  it('GET returns 404 when the upstream returns 404', async () => {
    mockResolvePermissionsFromUpstream.mockRejectedValue(
      Object.assign(new Error('not found'), { status: 404 }),
    );

    const req = new Request('http://localhost/api/permissions/ghost');
    const res = await GET(req as never, { params: Promise.resolve({ profile: 'ghost' }) });

    expect(res.status).toBe(404);
  });

  it('GET returns 401 when the session is missing', async () => {
    mockAuthorize.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: 'No autorizado.' }), { status: 401 }),
    });

    const req = new Request('http://localhost/api/permissions/admin');
    const res = await GET(req as never, { params: Promise.resolve({ profile: 'admin' }) });

    expect(res.status).toBe(401);
  });

  it('POST returns 405', async () => {
    const req = new Request('http://localhost/api/permissions/admin', { method: 'POST' });
    const res = await POST(req as never, { params: Promise.resolve({ profile: 'admin' }) });
    expect(res.status).toBe(405);
  });

  it('PATCH returns 405', async () => {
    const req = new Request('http://localhost/api/permissions/admin', { method: 'PATCH' });
    const res = await PATCH(req as never, { params: Promise.resolve({ profile: 'admin' }) });
    expect(res.status).toBe(405);
  });

  it('PUT returns 405', async () => {
    const req = new Request('http://localhost/api/permissions/admin', { method: 'PUT' });
    const res = await PUT(req as never, { params: Promise.resolve({ profile: 'admin' }) });
    expect(res.status).toBe(405);
  });

  it('DELETE returns 405', async () => {
    const req = new Request('http://localhost/api/permissions/admin', { method: 'DELETE' });
    const res = await DELETE(req as never, { params: Promise.resolve({ profile: 'admin' }) });
    expect(res.status).toBe(405);
  });
});
