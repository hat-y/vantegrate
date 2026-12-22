import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MutingSet } from '@vantegrate/api-types';
import * as client from '../permissions/client';

type Call = { url: string; init?: RequestInit };
let calls: Call[];
let reply: () => Response;

beforeEach(() => {
  calls = [];
  reply = () => new Response('{}', { status: 200 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return reply();
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const aMuting: MutingSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a13',
  key: 'team-muting',
  label: 'Team muting',
  permissionSetGroupId: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a12',
  permissionSetGroupKey: 'team',
  mutes: ['orders:delete'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('muting client paths and bodies', () => {
  it('builds the muting paths with encoded keys and the typeshare bodies', async () => {
    reply = () => json(aMuting);
    await client.createMutingSet({
      key: 'team-muting',
      label: 'Team muting',
      permissionSetGroupKey: 'team',
      mutes: ['orders:delete'],
    });
    await client.updateMutingSet('a b', { label: 'L', description: null, mutes: [] });
    await client.deleteMutingSet('a b');
    expect(calls.map((c) => [c.init?.method ?? 'GET', c.url, c.init?.body])).toEqual([
      [
        'POST',
        '/api/setup/muting-permission-sets',
        '{"key":"team-muting","label":"Team muting","permissionSetGroupKey":"team","mutes":["orders:delete"]}',
      ],
      ['PUT', '/api/setup/muting-permission-sets/a%20b', '{"label":"L","description":null,"mutes":[]}'],
      ['DELETE', '/api/setup/muting-permission-sets/a%20b', undefined],
    ]);
  });

  it('reads one muting set and renders an empty description as null', async () => {
    reply = () => json({ ...aMuting, description: null });
    const got = await client.getMutingSet('team-muting');
    expect(calls[0].url).toBe('/api/setup/muting-permission-sets/team-muting');
    expect(got).toEqual({ ...aMuting, description: null });
    reply = () => json(aMuting);
    expect((await client.getMutingSet('team-muting')).description).toBeNull();
  });

  it('surfaces the problem message and status of a failed write', async () => {
    reply = () => json({ message: 'Group already has one', code: 'GROUP_HAS_MUTING_SET' }, 409);
    await expect(
      client.createMutingSet({ key: 'k', label: 'L', permissionSetGroupKey: 'team', mutes: [] }),
    ).rejects.toMatchObject({ message: 'El grupo ya tiene un conjunto de silenciado.', code: 'GROUP_HAS_MUTING_SET', status: 409 });
  });
});
