// @vitest-environment node
//
// /api/orders/:id/actions/:action BFF: session first, capability (orders:edit, rollback also
// orders:modify_all), exact Rust path and body, Spanish messages for the problem codes. A real
// local HTTP server plays the Rust backend with typeshare-shaped payloads.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: vi.fn() }));

const { authorize, requireAppAccess, grantsFor } = vi.hoisted(() => ({
  authorize: vi.fn(),
  requireAppAccess: vi.fn(),
  grantsFor: vi.fn(),
}));
vi.mock('@/core/auth/requireAppAccess', () => ({ requireAppAccess }));
vi.mock('@/core/lib/permissions/fetchEffectiveGrants', () => ({
  fetchEffectiveGrants: grantsFor,
}));
vi.mock('@/app/api/objects/_shared', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/app/api/objects/_shared');
  return { ...actual, authorizeObjectsRequest: authorize };
});

import { POST as actionPost } from '../[id]/actions/[action]/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
let reply: { status?: number; body: unknown; ct?: string };

const ID = '0192f0aa-0000-7000-8000-000000000001';
const PRODUCT = '0192f0aa-0000-7000-8000-0000000000a1';
const ORDER_OK = {
  id: ID,
  objectId: 'o',
  data: { status: 'confirmado' },
  createdAt: '',
  updatedAt: '',
  items: [],
  totalCents: 0,
};

const req = (body?: unknown) =>
  new Request('http://localhost:3000/api/orders/x', {
    method: 'POST',
    headers: { host: 'acme.localhost:3000', 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }) as never;
const ctx = (action: string, id = ID) => ({ params: Promise.resolve({ id, action }) });

beforeEach(async () => {
  reply = { body: ORDER_OK };
  stub = await startStubBackend(() => ({
    status: reply.status ?? 200,
    headers: { 'content-type': reply.ct ?? 'application/json' },
    body: JSON.stringify(reply.body),
  }));
  process.env.BACK_URL = `${stub.url}/api`;
  authorize.mockResolvedValue({ ok: true, cookieHeader: 'vantegrate_session=tok' });
  requireAppAccess.mockResolvedValue(undefined);
  grantsFor.mockResolvedValue(['orders:edit', 'orders:modify_all']);
});
afterEach(async () => {
  delete process.env.BACK_URL;
  vi.clearAllMocks();
  await stub.close();
});

describe('POST /api/orders/:id/actions/:action', () => {
  it('forwards the cancellation reason to the cancel action only', async () => {
    await actionPost(req({ cancelReason: 'Otro' }), ctx('cancel'));
    await actionPost(req({ cancelReason: 'Otro' }), ctx('confirm'));
    expect(stub.requests.map((r) => r.body)).toEqual([JSON.stringify({ cancelReason: 'Otro' }), '']);
  });

  it.each(['confirm', 'ship', 'deliver', 'cancel', 'rollback'])(
    '%s hits the exact Rust path with no body, cookie and public host',
    async (action) => {
      const res = await actionPost(req(), ctx(action));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id: ID });
      expect(stub.requests).toHaveLength(1);
      const seen = stub.requests[0];
      expect(seen.method).toBe('POST');
      expect(seen.url).toBe(`/api/v1/objects/Order/records/${ID}/actions/${action}`);
      expect(seen.body).toBe('');
      expect(seen.headers.cookie).toBe('vantegrate_session=tok');
      expect(seen.headers.host).toBe('acme.localhost:3000');
    },
  );

  it('add-item forwards {productId, qty} verbatim', async () => {
    await actionPost(req({ productId: PRODUCT, qty: 3 }), ctx('add-item'));
    expect(stub.requests[0].url).toBe(`/api/v1/objects/Order/records/${ID}/actions/add-item`);
    expect(JSON.parse(stub.requests[0].body)).toEqual({ productId: PRODUCT, qty: 3 });
  });

  it('remove-item forwards {itemId} verbatim', async () => {
    await actionPost(req({ itemId: 'l1' }), ctx('remove-item'));
    expect(stub.requests[0].url).toBe(`/api/v1/objects/Order/records/${ID}/actions/remove-item`);
    expect(JSON.parse(stub.requests[0].body)).toEqual({ itemId: 'l1' });
  });

  it('encodes the order id', async () => {
    await actionPost(req(), ctx('confirm', 'a/b?c'));
    expect(stub.requests[0].url).toBe('/api/v1/objects/Order/records/a%2Fb%3Fc/actions/confirm');
  });

  it('answers 401 without a session and never reaches the backend', async () => {
    authorize.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: 'No autorizado.' }), { status: 401 }),
    });
    const res = await actionPost(req(), ctx('confirm'));
    expect(res.status).toBe(401);
    expect(stub.requests).toHaveLength(0);
    expect(grantsFor).not.toHaveBeenCalled();
  });

  it('answers 404 ACTION_NOT_FOUND for an unknown action', async () => {
    const res = await actionPost(req(), ctx('delete'));
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'ACTION_NOT_FOUND' });
    expect(stub.requests).toHaveLength(0);
  });

  it('answers 403 without orders:edit (modify_all alone is not enough)', async () => {
    grantsFor.mockResolvedValue(['orders:read', 'orders:modify_all']);
    const res = await actionPost(req(), ctx('confirm'));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'FORBIDDEN' });
    expect(stub.requests).toHaveLength(0);
  });

  it('rollback needs orders:modify_all, other actions only orders:edit', async () => {
    grantsFor.mockResolvedValue(['orders:edit']);
    const denied = await actionPost(req(), ctx('rollback'));
    expect(denied.status).toBe(403);
    expect(stub.requests).toHaveLength(0);
    const allowed = await actionPost(req(), ctx('cancel'));
    expect(allowed.status).toBe(200);
    expect(stub.requests).toHaveLength(1);
  });

  it('fails closed (503) when the permissions cannot be loaded', async () => {
    grantsFor.mockRejectedValue(Object.assign(new Error('boom'), { status: 502 }));
    const res = await actionPost(req(), ctx('confirm'));
    expect(res.status).toBe(503);
    expect(stub.requests).toHaveLength(0);
  });

  it('does not depend on app visibility: order grants decide (S29)', async () => {
    requireAppAccess.mockRejectedValue(
      Object.assign(new Error('No tenés acceso a esta aplicación.'), {
        statusCode: 403,
        code: 'APP_DENIED',
      }),
    );
    const res = await actionPost(req(), ctx('confirm'));
    expect(res.status).toBe(200);
    expect(requireAppAccess).not.toHaveBeenCalled();
    expect(stub.requests).toHaveLength(1);
  });

  it('STOCK_INSUFFICIENT shows Spanish copy and keeps the code and errors[]', async () => {
    reply = {
      status: 409,
      ct: 'application/problem+json',
      body: {
        type: 'about:blank',
        title: 'Conflict',
        status: 409,
        detail: 'Not enough stock',
        instance: '/x',
        traceId: 't',
        code: 'STOCK_INSUFFICIENT',
        errors: [{ pointer: `/products/${PRODUCT}`, detail: 'short by 2' }],
      },
    };
    const res = await actionPost(req(), ctx('confirm'));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe('STOCK_INSUFFICIENT');
    expect(body.message).toBe('No hay stock suficiente para confirmar el pedido.');
    expect(body.errors).toEqual([
      { pointer: `/products/${PRODUCT}`, detail: 'revisá el valor ingresado' },
    ]);
  });

  it('INVALID_STATE_TRANSITION shows Spanish copy', async () => {
    reply = {
      status: 409,
      ct: 'application/problem+json',
      body: {
        type: 'about:blank',
        title: 'Conflict',
        status: 409,
        detail: "The order in state 'enviado' cannot be changed by 'confirm'",
        instance: '/x',
        traceId: 't',
        code: 'INVALID_STATE_TRANSITION',
        errors: [],
      },
    };
    const res = await actionPost(req(), ctx('confirm'));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe('INVALID_STATE_TRANSITION');
    expect(body.message).toBe('Ese cambio de estado no es válido para este pedido.');
    expect(body.error).toBe(body.message);
  });
});
