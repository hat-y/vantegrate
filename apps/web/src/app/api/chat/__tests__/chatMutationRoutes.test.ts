// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { startStubBackend, type StubReply } from '@/core/lib/backend/__tests__/stubServer';

const authorize = vi.fn();
vi.mock('next/headers', () => ({ cookies: vi.fn() }));
vi.mock('@/app/api/core/_shared', () => ({ authorizeCoreRequest: () => authorize() }));

import * as send from '../messages/[id]/route';
import * as rating from '../rating/[id]/route';
import * as displayName from '../display-name/[id]/route';
import * as folder from '../folder/[id]/route';
import * as hitl from '../hitl/[id]/route';
import * as close from '../conversations/[id]/close/route';
import * as reopen from '../conversations/[id]/reopen/route';
import * as discard from '../conversations/[id]/discard/route';
import * as messages from '../conversations/[id]/messages/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;
let backendReply: StubReply;

const ID = '0190f3c2-7a11-7c3e-9d41-5b7a2f0e6a01';
const FOLDER = '0190f3c2-7a11-7c3e-9d41-5b7a2f0e6a09';
const ctx = (id = ID) => ({ params: Promise.resolve({ id }) });
const incoming = (method: string, path: string, body?: string) =>
  new Request(`http://localhost:3000${path}`, {
    method,
    body,
    headers: { host: 'sapsa.localhost:3000', 'content-type': 'application/json' },
  });

interface Case {
  name: string;
  call: (id?: string) => Promise<Response>;
  method: string;
  backendPath: (id: string) => string;
  body: string | undefined;
  ok: unknown;
}
const SEND = '{"text":"Hola","sentDate":"2026-01-01T10:00:00.000000Z"}';
const cases: Case[] = [
  {
    name: 'send (POST messages/[id])',
    call: (id) => send.POST(incoming('POST', `/api/chat/messages/${ID}`, SEND), ctx(id)),
    method: 'POST',
    backendPath: (id) => `/api/chat/conversations/${id}/messages`,
    body: SEND,
    ok: { id: 'm1', text: 'Hola' },
  },
  {
    name: 'rating',
    call: (id) => rating.POST(incoming('POST', `/api/chat/rating/${ID}`, '{"rating":4,"comment":"ok"}'), ctx(id)),
    method: 'POST',
    backendPath: (id) => `/api/chat/conversations/${id}/rating`,
    body: '{"rating":4,"comment":"ok"}',
    ok: { id: 'r1', conversationId: ID, rating: 4 },
  },
  {
    name: 'display-name',
    call: (id) => displayName.PATCH(incoming('PATCH', `/api/chat/display-name/${ID}`, '{"displayName":"Ana"}'), ctx(id)),
    method: 'PATCH',
    backendPath: (id) => `/api/chat/conversations/${id}/display-name`,
    body: '{"displayName":"Ana"}',
    ok: { id: ID, displayName: 'Ana' },
  },
  {
    name: 'folder',
    call: (id) => folder.PATCH(incoming('PATCH', `/api/chat/folder/${ID}`, `{"folderId":"${FOLDER}"}`), ctx(id)),
    method: 'PATCH',
    backendPath: (id) => `/api/chat/conversations/${id}/folder`,
    body: `{"folderId":"${FOLDER}"}`,
    ok: { id: ID, folderId: FOLDER },
  },
  {
    name: 'hitl',
    call: (id) => hitl.PUT(incoming('PUT', `/api/chat/hitl/${ID}`, '{"isHumanInTheLoop":false,"unassign":true}'), ctx(id)),
    method: 'PUT',
    backendPath: (id) => `/api/chat/conversations/${id}/human-in-the-loop`,
    body: '{"isHumanInTheLoop":false,"unassign":true}',
    ok: { id: ID, isHumanInTheLoop: false },
  },
  {
    name: 'close',
    call: (id) => close.POST(incoming('POST', `/api/chat/conversations/${ID}/close`), ctx(id)),
    method: 'POST',
    backendPath: (id) => `/api/chat/conversations/${id}/close`,
    body: undefined,
    ok: { id: ID, isClosed: true },
  },
  {
    name: 'reopen',
    call: (id) => reopen.POST(incoming('POST', `/api/chat/conversations/${ID}/reopen`), ctx(id)),
    method: 'POST',
    backendPath: (id) => `/api/chat/conversations/${id}/reopen`,
    body: undefined,
    ok: { id: ID, isClosed: true },
  },
  {
    name: 'discard',
    call: (id) => discard.POST(incoming('POST', `/api/chat/conversations/${ID}/discard`), ctx(id)),
    method: 'POST',
    backendPath: (id) => `/api/chat/conversations/${id}/discard`,
    body: undefined,
    ok: { id: ID, isClosed: true },
  },
  {
    name: 'messages GET (thread poll)',
    call: (id) => messages.GET(incoming('GET', `/api/chat/conversations/${ID}/messages?limit=200&since=2026-01-01T10%3A00%3A00Z`), ctx(id)),
    method: 'GET',
    backendPath: (id) => `/api/chat/conversations/${id}/messages?limit=200&since=2026-01-01T10%3A00%3A00Z`,
    body: undefined,
    ok: { messages: [], latestCursor: null },
  },
];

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

describe.each(cases)('$name', (c) => {
  it('answers 401 and never reaches the backend without a valid session', async () => {
    authorize.mockResolvedValue({ ok: false, response: NextResponse.json({ error: 'No autorizado.' }, { status: 401 }) });
    const res = await c.call();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'No autorizado.' });
    expect(stub.requests).toHaveLength(0);
  });

  it('forwards Host, the session cookie, the exact backend path, method and body, and relays the answer', async () => {
    backendReply = { body: JSON.stringify(c.ok) };
    const res = await c.call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(c.ok);
    const seen = stub.requests[0];
    expect(seen.method).toBe(c.method);
    expect(seen.url).toBe(c.backendPath(ID));
    expect(seen.headers.host).toBe('sapsa.localhost:3000');
    expect(seen.headers.cookie).toBe('vantegrate_session=tok');
    if (c.body !== undefined) expect(seen.body).toBe(c.body);
  });

  it('keeps the id as one path segment', async () => {
    await c.call('../../v1/users');
    expect(stub.requests[0].url.startsWith(c.backendPath('..%2F..%2Fv1%2Fusers').split('?')[0])).toBe(true);
  });

  it('relays a problem+json keeping status, code and message', async () => {
    backendReply = {
      status: 409,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ title: 'Conflict', status: 409, detail: 'Conversation is not live for intervention (>24h since last activity)', code: 'CONVERSATION_NOT_LIVE', traceId: 't1' }),
    };
    const res = await c.call();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: 'CONVERSATION_NOT_LIVE',
      message: 'Conversation is not live for intervention (>24h since last activity)',
      traceId: 't1',
    });
  });
});

describe('send relays the created message', () => {
  it('keeps the 201', async () => {
    backendReply = { status: 201, body: JSON.stringify({ id: 'm1' }) };
    const res = await cases[0].call();
    expect(res.status).toBe(201);
  });
});
