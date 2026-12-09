// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { startStubBackend, type StubReply } from '@/core/lib/backend/__tests__/stubServer';

const authorize = vi.fn();
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('@/app/api/core/_shared', () => ({ authorizeCoreRequest: () => authorize() }));

import * as summarize from '../conversations/[id]/summarize/route';
import * as assign from '../conversations/[id]/assign/route';
import * as read from '../conversations/[id]/read/route';
import * as list from '../conversations/route';
import * as counts from '../views/counts/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
let backendReply: StubReply;

const ID = '0190f3c2-7a11-7c3e-9d41-5b7a2f0e6a01';
const ctx = (id = ID) => ({ params: Promise.resolve({ id }) });
const incoming = (method: string, path: string, init: RequestInit = {}) =>
  new Request(`http://localhost:3000${path}`, {
    method,
    ...init,
    headers: { host: 'sapsa.localhost:3000', ...(init.headers as object) },
  });

beforeEach(async () => {
  backendReply = { body: '{}' };
  authorize.mockReset().mockResolvedValue({ ok: true, cookieHeader: 'vantegrate_session=tok' });
  stub = await startStubBackend(() => backendReply);
  process.env.BACK_URL = stub.url;
});
afterEach(async () => {
  delete process.env.BACK_URL;
  await stub.close();
});

describe('POST /api/chat/conversations/[id]/summarize (T65 Next BFF route)', () => {
  it('forwards Host and the session cookie, relays status and body', async () => {
    backendReply = {
      body: JSON.stringify({ summary: 'Reclama un pedido.', model: 'openai/gpt-4o-mini', usage: { promptTokens: 120, completionTokens: 35 } }),
    };
    const res = await summarize.POST(incoming('POST', `/api/chat/conversations/${ID}/summarize`), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      summary: 'Reclama un pedido.',
      model: 'openai/gpt-4o-mini',
      usage: { promptTokens: 120, completionTokens: 35 },
    });
    expect(res.headers.get('cache-control')).toBe('no-store');
    const seen = stub.requests[0];
    expect(seen.method).toBe('POST');
    expect(seen.url).toBe(`/api/chat/conversations/${ID}/summarize`);
    expect(seen.headers.host).toBe('sapsa.localhost:3000');
    expect(seen.headers.cookie).toBe('vantegrate_session=tok');
  });

  it.each([
    [503, 'UPSTREAM_NOT_CONFIGURED', 'Service Unavailable'],
    [502, 'UPSTREAM_ERROR', 'Bad Gateway'],
    [504, 'UPSTREAM_TIMEOUT', 'Gateway Timeout'],
    [404, 'CONVERSATION_NOT_FOUND', 'Not Found'],
    [403, 'MODULE_NOT_LICENSED', 'Forbidden'],
  ])('relays %i %s problem+json as the legacy shape keeping the status and code', async (status, code, title) => {
    backendReply = {
      status,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ type: 'about:blank', title, status, detail: `detail ${code}`, instance: '/x', traceId: 't1', errors: [], code }),
    };
    const res = await summarize.POST(incoming('POST', `/api/chat/conversations/${ID}/summarize`), ctx());
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ statusCode: status, error: title, message: `detail ${code}`, code, traceId: 't1' });
  });

  it('answers 401 and never reaches the backend without a valid session', async () => {
    authorize.mockResolvedValue({ ok: false, response: NextResponse.json({ error: 'No autorizado.' }, { status: 401 }) });
    const res = await summarize.POST(incoming('POST', `/api/chat/conversations/${ID}/summarize`), ctx());
    expect(res.status).toBe(401);
    expect(stub.requests).toHaveLength(0);
  });

  it('answers 502 when the backend is unreachable', async () => {
    await stub.close();
    process.env.BACK_URL = 'http://127.0.0.1:1';
    const res = await summarize.POST(incoming('POST', `/api/chat/conversations/${ID}/summarize`), ctx());
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'No se pudo contactar al servicio de chat.' });
    stub = await startStubBackend();
  });

  it('keeps the id as one path segment', async () => {
    await summarize.POST(incoming('POST', '/api/chat/conversations/x/summarize'), ctx('../../v1/users'));
    expect(stub.requests[0].url).toBe('/api/chat/conversations/..%2F..%2Fv1%2Fusers/summarize');
  });
});

describe('the other console routes', () => {
  it('assign forwards the body, the cookie and Host', async () => {
    backendReply = { body: JSON.stringify({ id: ID }) };
    const body = JSON.stringify({ userId: '0190f3c2-0000-7000-8000-000000000001' });
    const res = await assign.POST(
      incoming('POST', `/api/chat/conversations/${ID}/assign`, { body, headers: { 'content-type': 'application/json' } }),
      ctx(),
    );
    expect(res.status).toBe(200);
    const seen = stub.requests[0];
    expect(seen.url).toBe(`/api/chat/conversations/${ID}/assign`);
    expect(seen.body).toBe(body);
    expect(seen.headers.host).toBe('sapsa.localhost:3000');
    expect(seen.headers.cookie).toBe('vantegrate_session=tok');
  });

  it('assign relays a 409 USER_INACTIVE problem', async () => {
    backendReply = {
      status: 409,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ title: 'Conflict', status: 409, detail: 'user is inactive', code: 'USER_INACTIVE' }),
    };
    const res = await assign.POST(incoming('POST', `/api/chat/conversations/${ID}/assign`, { body: '{"userId":null}' }), ctx());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'USER_INACTIVE', message: 'user is inactive' });
  });

  it('read forwards upTo', async () => {
    await read.POST(incoming('POST', `/api/chat/conversations/${ID}/read`, { body: '{"upTo":"2026-01-01T10:00:00.000000Z"}' }), ctx());
    expect(stub.requests[0].url).toBe(`/api/chat/conversations/${ID}/read`);
    expect(stub.requests[0].body).toBe('{"upTo":"2026-01-01T10:00:00.000000Z"}');
  });

  it('the list forwards the view filters in the query string', async () => {
    await list.GET(incoming('GET', '/api/chat/conversations?limit=100&assigned_to=me&is_closed=false'));
    expect(stub.requests[0].method).toBe('GET');
    expect(stub.requests[0].url).toBe('/api/chat/conversations?limit=100&assigned_to=me&is_closed=false');
    expect(stub.requests[0].headers.host).toBe('sapsa.localhost:3000');
  });

  it('the counts relay the body', async () => {
    const body = { mine: 2, unassigned: 3, needsHuman: 1, withAgent: 4, unread: 1, open: 5 };
    backendReply = { body: JSON.stringify(body) };
    const res = await counts.GET(incoming('GET', '/api/chat/views/counts'));
    expect(await res.json()).toEqual(body);
    expect(stub.requests[0].url).toBe('/api/chat/views/counts');
  });
});
