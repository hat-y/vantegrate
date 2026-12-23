// The photo of a person, served by the BFF with the session so that a plain <img> works.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const jar = vi.hoisted(() => ({ session: 'tok' as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined) }),
  headers: async () => new Headers(),
}));
vi.mock('@/core/auth/jwt', () => ({ verifyToken: () => ({ sub: 'u' }) }));

import { GET } from '../[id]/photo/route';

const ID = '0190f3c2-0000-7000-8000-000000000001';
const fetchMock = vi.fn();
beforeEach(() => {
  jar.session = 'tok';
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

const get = (id = ID, search = '?v=abc', headers: Record<string, string> = {}) =>
  GET(new NextRequest(`http://localhost/api/users/${id}/photo${search}`, { headers }), {
    params: Promise.resolve({ id }),
  });

describe('GET /api/users/{id}/photo', () => {
  it('relays the bytes with their type, cache, ETag and nosniff', async () => {
    fetchMock.mockResolvedValue(
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { 'content-type': 'image/jpeg', etag: '"abc"', 'cache-control': 'private, max-age=31536000, immutable' },
      }),
    );
    const res = await get(ID, '?v=abc&other=1');
    expect(res.status).toBe(200);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1, 2, 3]);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('etag')).toBe('"abc"');
    expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toMatch(new RegExp(`/api/v1/users/${ID}/photo\\?v=abc$`));
    expect((init as RequestInit).headers).toMatchObject({ Cookie: 'vantegrate_session=tok' });
  });

  it('answers 304 when the browser already has it', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 304, headers: { etag: '"abc"' } }));
    const res = await get(ID, '?v=abc', { 'if-none-match': '"abc"' });
    expect(res.status).toBe(304);
    expect(res.headers.get('etag')).toBe('"abc"');
    expect((fetchMock.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ 'If-None-Match': '"abc"' });
  });

  it('needs a session and asks nothing without it', async () => {
    jar.session = undefined;
    expect((await get()).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses an id that is not a person id', async () => {
    expect((await get('..')).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [404, 404],
    [401, 401],
    [500, 502],
  ])('answers %i as %i, never cached', async (up, out) => {
    fetchMock.mockResolvedValue(new Response('{}', { status: up }));
    const res = await get();
    expect(res.status).toBe(out);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
