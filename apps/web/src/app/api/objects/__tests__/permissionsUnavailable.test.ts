// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

const fetchEffectiveGrants = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('@/core/lib/permissions/fetchEffectiveGrants', () => ({ fetchEffectiveGrants }));
vi.mock('@/core/lib/permissions/requireCapability', () => ({
  requireCapability: async () => {
    throw Object.assign(new Error('forbidden'), { statusCode: 403, code: 'FORBIDDEN' });
  },
}));
vi.mock('@/app/api/objects/_shared', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/app/api/objects/_shared')),
  authorizeObjectsRequest: async () => ({ ok: true, cookieHeader: 'vantegrate_session=t' }),
}));

import { POST } from '../[...path]/route';

const create = () =>
  POST(new Request('http://localhost/api/objects/Customer/records', { method: 'POST' }) as never, {
    params: Promise.resolve({ path: ['Customer', 'records'] }),
  });

describe('objects proxy when the permissions cannot be read', () => {
  it('denies with 503, not «sin permisos»', async () => {
    fetchEffectiveGrants.mockRejectedValue(Object.assign(new Error('upstream /me returned 500'), { status: 500 }));
    const res = await create();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.code).toBe('PERMISSIONS_UNAVAILABLE');
    expect(JSON.stringify(body)).not.toMatch(/\/me|permisos para|Forbidden/);
  });

  it('a readable permission list keeps the 403', async () => {
    fetchEffectiveGrants.mockResolvedValue([]);
    expect((await create()).status).toBe(403);
  });
});
