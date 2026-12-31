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
import * as single from '../conversations/[id]/route';
import * as operators from '../operators/route';
import * as folders from '../folders/route';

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

describe('GET /api/chat/conversations: the folder of the list (S11)', () => {
  it('forwards folder with the rest of the query', async () => {
    const query = `?limit=100&scope=arconte&view=review&folder=${ID}&cursor=abc`;
    await list.GET(incoming('GET', `/api/chat/conversations${query}`));
    expect(stub.requests.at(-1)!.url).toBe(`/api/chat/conversations${query}`);
  });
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
    const body = (await res.json()) as { message: string; error: string };
    expect(body).toMatchObject({ statusCode: status, code });
    expect(body.error).toBe(body.message);
    expect(body).not.toHaveProperty('traceId');
    expect(body.message).not.toContain(code);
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
    expect(await res.json()).toMatchObject({ code: 'USER_INACTIVE', message: 'La persona está desactivada.' });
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

describe('single conversation and operators (D63)', () => {
  it('GET conversations/[id] relays the conversation with Host and cookie, id encoded', async () => {
    backendReply = { body: JSON.stringify({ id: ID, isUnread: false }) };
    const res = await single.GET(incoming('GET', `/api/chat/conversations/${ID}`), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: ID, isUnread: false });
    expect(stub.requests[0].method).toBe('GET');
    expect(stub.requests[0].url).toBe(`/api/chat/conversations/${ID}`);
    expect(stub.requests[0].headers.host).toBe('sapsa.localhost:3000');
    expect(stub.requests[0].headers.cookie).toBe('vantegrate_session=tok');

    await single.GET(incoming('GET', '/api/chat/conversations/x'), ctx('../../v1/users'));
    expect(stub.requests[1].url).toBe('/api/chat/conversations/..%2F..%2Fv1%2Fusers');
  });

  it('GET conversations/[id] relays a 404 problem', async () => {
    backendReply = {
      status: 404,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ title: 'Not Found', status: 404, detail: 'conversation not found', code: 'CONVERSATION_NOT_FOUND' }),
    };
    const res = await single.GET(incoming('GET', `/api/chat/conversations/${ID}`), ctx());
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'CONVERSATION_NOT_FOUND' });
  });

  it('GET operators relays {operators, currentUserId}', async () => {
    const body = { operators: [{ id: ID, name: 'Ana Molina', email: 'ana@acme.test' }], currentUserId: ID };
    backendReply = { body: JSON.stringify(body) };
    const res = await operators.GET(incoming('GET', '/api/chat/operators'));
    expect(await res.json()).toEqual(body);
    expect(stub.requests[0].url).toBe('/api/chat/operators');
    expect(stub.requests[0].headers.host).toBe('sapsa.localhost:3000');
    expect(stub.requests[0].headers.cookie).toBe('vantegrate_session=tok');
  });

  it('GET operators relays a 403 problem keeping status and code', async () => {
    backendReply = {
      status: 403,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ title: 'Forbidden', status: 403, detail: 'missing tool', code: 'FORBIDDEN' }),
    };
    const res = await operators.GET(incoming('GET', '/api/chat/operators'));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('GET /api/chat/folders (chatProxy)', () => {
  it('relays {folders, unfiledCount} with Host and cookie', async () => {
    const body = { folders: [{ id: ID, key: 'reclamos', label: 'Reclamos', sortOrder: 10, conversationCount: 2 }], unfiledCount: 7 };
    backendReply = { body: JSON.stringify(body) };
    const res = await folders.GET(incoming('GET', '/api/chat/folders'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(body);
    expect(stub.requests[0].method).toBe('GET');
    expect(stub.requests[0].url).toBe('/api/chat/folders');
    expect(stub.requests[0].headers.host).toBe('sapsa.localhost:3000');
    expect(stub.requests[0].headers.cookie).toBe('vantegrate_session=tok');
  });

  it('forwards the list filters as they come', async () => {
    const query = '?scope=arconte&view=mine&search=ana%20p&assigned_to=me';
    await folders.GET(incoming('GET', `/api/chat/folders${query}`));
    expect(stub.requests[0].url).toBe(`/api/chat/folders${query}`);
  });

  it('relays a 403 problem keeping status and code', async () => {
    backendReply = {
      status: 403,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ title: 'Forbidden', status: 403, detail: 'missing tool', code: 'FORBIDDEN' }),
    };
    const res = await folders.GET(incoming('GET', '/api/chat/folders'));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'FORBIDDEN', message: 'No tenés permisos para realizar esta acción.' });
  });
});

describe('session check first: 401 and no backend call', () => {
  beforeEach(() => {
    authorize.mockResolvedValue({ ok: false, response: NextResponse.json({ error: 'No autorizado.' }, { status: 401 }) });
  });

  it.each([
    ['assign', () => assign.POST(incoming('POST', `/api/chat/conversations/${ID}/assign`, { body: '{"userId":null}' }), ctx())],
    ['read', () => read.POST(incoming('POST', `/api/chat/conversations/${ID}/read`, { body: '{"upTo":"2026-01-01T10:00:00Z"}' }), ctx())],
    ['list', () => list.GET(incoming('GET', '/api/chat/conversations?limit=100'))],
    ['counts', () => counts.GET(incoming('GET', '/api/chat/views/counts'))],
    ['single', () => single.GET(incoming('GET', `/api/chat/conversations/${ID}`), ctx())],
    ['operators', () => operators.GET(incoming('GET', '/api/chat/operators'))],
    ['folders', () => folders.GET(incoming('GET', '/api/chat/folders'))],
  ])('%s', async (_name, call) => {
    const res = await call();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'No autorizado.' });
    expect(stub.requests).toHaveLength(0);
  });
});

describe('methods the routes do not export', () => {
  it.each([
    ['assign', assign],
    ['read', read],
    ['summarize', summarize],
  ])('%s is POST-only: no GET handler (Next answers 405)', (_name, mod) => {
    expect((mod as Record<string, unknown>).GET).toBeUndefined();
    expect(typeof (mod as Record<string, unknown>).POST).toBe('function');
  });

  it.each([
    ['list', list],
    ['counts', counts],
    ['single', single],
    ['operators', operators],
    ['folders', folders],
  ])('%s is GET-only: no POST handler', (_name, mod) => {
    expect((mod as Record<string, unknown>).POST).toBeUndefined();
    expect(typeof (mod as Record<string, unknown>).GET).toBe('function');
  });
});
