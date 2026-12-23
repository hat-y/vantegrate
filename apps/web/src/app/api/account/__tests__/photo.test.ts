// Uploading and removing a photo: one's own and, for administrators, another person's.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const jar = vi.hoisted(() => ({ session: 'tok' as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined) }),
  headers: async () => new Headers(),
}));
vi.mock('@/core/auth/jwt', () => ({ verifyToken: () => ({ sub: 'u' }) }));
const fetchMe = vi.fn();
vi.mock('@/core/auth/me', () => ({
  fetchMe: () => fetchMe(),
  canManageSetup: (me: { user: { permissions: string[] } }) => me.user.permissions.includes('setup:manage'),
}));

import * as own from '../photo/route';
import * as other from '../../setup/users/[id]/photo/route';

const fetchMock = vi.fn();
const asAdmin = (permissions: string[]) => fetchMe.mockResolvedValue({ kind: 'ok', user: { permissions } });
beforeEach(() => {
  jar.session = 'tok';
  asAdmin(['setup:manage']);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockImplementation(async () =>
    new Response(JSON.stringify({ photoUrl: '/api/v1/users/u/photo?v=1' }), { headers: { 'content-type': 'application/json' } }),
  );
});
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

const TYPE = 'multipart/form-data; boundary=x';
const BODY = new Uint8Array([45, 45, 120, 0, 255]);
const put = (body: Uint8Array = BODY) =>
  new NextRequest('http://localhost/api/account/photo', { method: 'PUT', body: body as BodyInit, headers: { 'content-type': TYPE } });
const ctx = { params: Promise.resolve({ id: 'a b' }) };

describe.each([
  ['own', (r: NextRequest) => own.PUT(r), () => own.DELETE(new NextRequest('http://localhost/api/account/photo', { method: 'DELETE' })), '/api/v1/me/photo'],
  [
    'another person',
    (r: NextRequest) => other.PUT(r, ctx),
    () => other.DELETE(new NextRequest('http://localhost/x', { method: 'DELETE' }), ctx),
    '/api/v1/admin/users/a%20b/photo',
  ],
])('photo of %s', (_who, upload, remove, path) => {
  it('stops reading a body that does not say its length once it is too big', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    const req = new NextRequest('http://localhost/api/account/photo', {
      method: 'PUT',
      body: endless,
      headers: { 'content-type': TYPE },
      duplex: 'half',
    } as ConstructorParameters<typeof NextRequest>[1]);
    expect((await upload(req)).status).toBe(413);
    expect(sent).toBeLessThan(10);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('relays the form byte for byte', async () => {
    const res = await upload(put());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ photoUrl: '/api/v1/users/u/photo?v=1' });
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url.endsWith(path)).toBe(true);
    expect(init.method).toBe('PUT');
    expect(init.headers).toMatchObject({ 'Content-Type': TYPE, Cookie: 'vantegrate_session=tok' });
    expect([...(init.body as Uint8Array)]).toEqual([...BODY]);
  });

  it('removes it', async () => {
    expect((await remove()).status).toBe(200);
    expect((fetchMock.mock.calls[0]![1] as RequestInit).method).toBe('DELETE');
  });

  it('refuses a form that is too large without sending it', async () => {
    const res = await upload(put(new Uint8Array(5 * 1024 * 1024 + 64 * 1024 + 1)));
    expect(res.status).toBe(413);
    expect((await res.json()).code).toBe('PAYLOAD_TOO_LARGE');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('needs a session', async () => {
    jar.session = undefined;
    expect((await upload(put())).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

it('the route for another person needs «Administrar Configuración»', async () => {
  asAdmin([]);
  expect((await other.PUT(put(), ctx)).status).toBe(403);
  expect(fetchMock).not.toHaveBeenCalled();
});
