// sellium-records S14: the BFF of the product pictures keeps the bytes as they are, both ways.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'vantegrate_session' ? { value: 'tok' } : undefined) }),
  headers: async () => new Headers(),
}));
vi.mock('@/core/auth/jwt', () => ({ verifyToken: () => ({ sub: 'u' }) }));

import * as ofProduct from '../../products/[id]/pictures/route';
import * as one from '../[id]/route';
import * as main from '../[id]/main/route';

const BYTES = new Uint8Array([137, 80, 0, 255, 1]);
const TYPE = 'multipart/form-data; boundary=x';
const ctx = { params: Promise.resolve({ id: 'a b' }) };
const request = (method: string, body?: Uint8Array) =>
  new NextRequest('http://localhost/api/x', {
    method,
    ...(body ? { body: body as BodyInit, headers: { 'content-type': TYPE } } : {}),
  });

const fetchMock = vi.fn();
beforeEach(() => vi.stubGlobal('fetch', fetchMock));
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});
const sent = () => {
  const [url, init] = fetchMock.mock.calls[0];
  return { path: new URL(String(url)).pathname, method: init.method as string, init };
};

describe('BFF of the product pictures', () => {
  it('relays an upload byte for byte', async () => {
    fetchMock.mockResolvedValue(Response.json({ id: 'm' }, { status: 201 }));
    const res = await ofProduct.POST(request('POST', BYTES), ctx);
    expect(res.status).toBe(201);
    expect(sent()).toMatchObject({ path: '/api/admin/products/a%20b/media', method: 'POST' });
    expect(new Uint8Array(sent().init.body)).toEqual(BYTES);
    expect(sent().init.headers['Content-Type']).toBe(TYPE);
  });

  it('refuses a body over the limit without sending it', async () => {
    const res = await ofProduct.POST(request('POST', new Uint8Array(5 * 1024 * 1024 + 70 * 1024)), ctx);
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists, removes and chooses the main one', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    for (const [call, path, method] of [
      [() => ofProduct.GET(request('GET'), ctx), '/api/admin/products/a%20b/media', 'GET'],
      [() => one.DELETE(request('DELETE'), ctx), '/api/core/media/a%20b', 'DELETE'],
      [() => main.POST(request('POST'), ctx), '/api/core/media/a%20b/main', 'POST'],
    ] as const) {
      fetchMock.mockClear();
      await call();
      expect(sent()).toMatchObject({ path, method });
    }
  });

  it('answers the picture as the file it is, kept by this browser only', async () => {
    fetchMock.mockResolvedValue(new Response(BYTES, { headers: { 'content-type': 'image/png' } }));
    const res = await one.GET(request('GET'), ctx);
    expect(sent().path).toBe('/api/core/media/a%20b');
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe('private, max-age=300');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(BYTES);
  });
});
