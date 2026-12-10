// @vitest-environment node
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatFolderAdminDto, ChatFolderRuleDto } from '@vantegrate/api-types';
import { startStubBackend } from '@/core/lib/backend/__tests__/stubServer';

vi.mock('server-only', () => ({}));

const jar = vi.hoisted(() => ({ session: undefined as string | undefined }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) =>
      name === 'vantegrate_session' && jar.session ? { value: jar.session } : undefined,
  })),
  headers: vi.fn(async () => new Headers({ host: 'acme.localhost:3000' })),
}));

import { chatClient } from '../chatClient';

type Stub = Awaited<ReturnType<typeof startStubBackend>>;
let stub: Stub;

const folder: ChatFolderAdminDto = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a20',
  key: 'ventas',
  label: 'Ventas',
  sortOrder: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const rule: ChatFolderRuleDto = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a21',
  folderId: folder.id,
  name: 'WA',
  matchChannel: 'Whatsapp',
  enabled: true,
  priority: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

beforeEach(async () => {
  process.env.JWT_SECRET = 'test-secret';
  jar.session = jwt.sign({ sub: 'u', tenant_id: 't' }, 'test-secret', { expiresIn: 60 });
  stub = await startStubBackend((r) =>
    r.url === '/api/chat/folders/admin'
      ? { body: JSON.stringify({ folders: [folder], unfiledCount: 3 }) }
      : { body: JSON.stringify([rule]) },
  );
  process.env.BACK_URL = stub.url;
});

afterEach(async () => {
  delete process.env.BACK_URL;
  delete process.env.JWT_SECRET;
  jar.session = undefined;
  await stub.close();
});

describe('chatClient folder reads (Rust legacy chat paths)', () => {
  it('listFoldersAdmin GETs /api/chat/folders/admin with the session cookie', async () => {
    const out = await chatClient.listFoldersAdmin();
    expect(out).toEqual({ folders: [folder], unfiledCount: 3 });
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]!.method).toBe('GET');
    expect(stub.requests[0]!.url).toBe('/api/chat/folders/admin');
    expect(stub.requests[0]!.headers.cookie).toContain(`vantegrate_session=${jar.session}`);
  });

  it('listFolderRules GETs /api/chat/folder-rules', async () => {
    const out = await chatClient.listFolderRules();
    expect(out).toEqual([rule]);
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]!.method).toBe('GET');
    expect(stub.requests[0]!.url).toBe('/api/chat/folder-rules');
  });
});
