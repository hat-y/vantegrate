// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatFolderAdminDto, ChatFolderRuleDto, MeResponse } from '@vantegrate/api-types';
import {
  startStubBackend,
  type StubReply,
  type StubRequest,
} from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));

const jar = vi.hoisted(() => ({ session: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined,
  })),
  headers: vi.fn(async () => new Headers({ host: 'acme.localhost:3000' })),
}));

import * as folders from '../chat-folders/route';
import * as folderById from '../chat-folders/[id]/route';
import * as rules from '../chat-folder-rules/route';
import * as ruleById from '../chat-folder-rules/[id]/route';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;

const ME_URL = '/api/v1/auth/me';
const meBody = (permissions: string[]): MeResponse => ({
  // The Rust JWT/me carries no admin role: capability only.
  user: { email: 'ana@acme.test', role_key: 'agent', displayName: 'Ana', permissions, mustChangePassword: false },
  modules: [],
});
const me = { reply: undefined as undefined | { status: number; body: string } };
const asAdmin = () => ({ status: 200, body: JSON.stringify(meBody(['setup:manage'])) });

const startStub = (inner: StubReply | ((r: StubRequest) => StubReply)) =>
  startStubBackend((r) => {
    if (r.url === ME_URL) return me.reply ?? asAdmin();
    return typeof inner === 'function' ? inner(r) : inner;
  });
const upstream = () => stub.requests.filter((r) => r.url !== ME_URL);

const USER_ID = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a10';
const FOLDER_ID = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a20';
const RULE_ID = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a21';
const aFolder: ChatFolderAdminDto = {
  id: FOLDER_ID,
  key: 'ventas',
  label: 'Ventas',
  sortOrder: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const aRule: ChatFolderRuleDto = {
  id: RULE_ID,
  folderId: FOLDER_ID,
  name: 'WA',
  matchChannel: 'Whatsapp',
  enabled: true,
  priority: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const req = (method: string, body?: string) =>
  new Request('http://localhost:3000/api/setup/chat-folders', { method, body }) as never;
const ctx = <T extends object>(params: T) => ({ params: Promise.resolve(params) });

beforeEach(async () => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: USER_ID, tenant_id: 't' }, 'test-secret', { expiresIn: 60 });
  stub = await startStub((r) => (r.method === 'DELETE' ? { status: 204 } : { body: '{}' }));
  process.env.BACK_URL = stub.url;
});

afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  jar.session = undefined;
  me.reply = undefined;
  await stub.close();
});

const folderBody = JSON.stringify({ key: 'ventas', label: 'Ventas' });
const folderPatch = JSON.stringify({ label: 'V2', sortOrder: 2 });
const ruleBody = JSON.stringify({ folderId: FOLDER_ID, name: 'WA', matchChannel: 'Whatsapp' });
const rulePatch = JSON.stringify({ enabled: false });
const id = ctx({ id: FOLDER_ID });
const rid = ctx({ id: RULE_ID });

const CASES = [
  { name: 'GET folders', call: () => folders.GET(), method: 'GET', url: '/api/chat/folders/admin', body: '' },
  { name: 'POST folder', call: () => folders.POST(req('POST', folderBody)), method: 'POST', url: '/api/chat/folders/admin', body: folderBody },
  { name: 'PATCH folder', call: () => folderById.PATCH(req('PATCH', folderPatch), id), method: 'PATCH', url: `/api/chat/folders/${FOLDER_ID}`, body: folderPatch },
  { name: 'GET rules', call: () => rules.GET(), method: 'GET', url: '/api/chat/folder-rules', body: '' },
  { name: 'POST rule', call: () => rules.POST(req('POST', ruleBody)), method: 'POST', url: '/api/chat/folder-rules', body: ruleBody },
  { name: 'PATCH rule', call: () => ruleById.PATCH(req('PATCH', rulePatch), rid), method: 'PATCH', url: `/api/chat/folder-rules/${RULE_ID}`, body: rulePatch },
  { name: 'DELETE rule', call: () => ruleById.DELETE(req('DELETE'), rid), method: 'DELETE', url: `/api/chat/folder-rules/${RULE_ID}`, body: '' },
];

describe('chat folders setup BFF -> Rust /api/chat/folders*, /api/chat/folder-rules*', () => {
  it.each(CASES)('$name hits the exact Rust path, method, body, Host and cookie', async (c) => {
    const res = await c.call();
    expect(res.status).toBeLessThan(300);
    expect(upstream()).toHaveLength(1);
    const seen = upstream()[0];
    expect(seen.method).toBe(c.method);
    expect(seen.url).toBe(c.url);
    expect(seen.body).toBe(c.body);
    expect(seen.headers.cookie).toBe(`vantegrate_session=${jar.session}`);
    expect(seen.headers.host).toBe('acme.localhost:3000');
  });

  it.each(CASES)('$name answers 401 without a session and never calls the backend', async (c) => {
    jar.session = undefined;
    expect((await c.call()).status).toBe(401);
    expect(stub.requests).toHaveLength(0);
  });

  it.each(CASES)('$name answers 401 when /me rejects the session', async (c) => {
    me.reply = { status: 401, body: '{}' };
    expect((await c.call()).status).toBe(401);
    expect(upstream()).toHaveLength(0);
  });

  it.each(CASES)('$name answers 503 when /me fails and never calls the route', async (c) => {
    me.reply = { status: 500, body: '{}' };
    expect((await c.call()).status).toBe(503);
    expect(upstream()).toHaveLength(0);
  });

  it.each(CASES)('$name answers 403 without setup:manage and never calls the route', async (c) => {
    me.reply = { status: 200, body: JSON.stringify(meBody(['tool.chat-console-read:execute'])) };
    expect((await c.call()).status).toBe(403);
    expect(upstream()).toHaveLength(0);
  });

  it('relays typeshare payloads and Rust problems (licence, duplicate key) untouched', async () => {
    await stub.close();
    stub = await startStub((r) =>
      r.method === 'POST'
        ? { status: 409, body: JSON.stringify({ code: 'DUPLICATE_FOLDER_KEY', status: 409 }) }
        : { body: JSON.stringify(r.url.includes('rules') ? aRule : aFolder) },
    );
    process.env.BACK_URL = stub.url;
    expect(await (await folderById.PATCH(req('PATCH', folderPatch), id)).json()).toEqual(aFolder);
    expect(await (await rules.GET()).json()).toEqual(aRule);
    const dup = await folders.POST(req('POST', folderBody));
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ code: 'DUPLICATE_FOLDER_KEY', status: 409 });
  });
});
