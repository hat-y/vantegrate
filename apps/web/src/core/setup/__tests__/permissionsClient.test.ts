import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AssignmentsResponse,
  Group,
  GroupsResponse,
  PermissionSet,
  UsersResponse,
} from '@vantegrate/api-types';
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

const aSet: PermissionSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a11',
  key: 'sales',
  label: 'Sales',
  grants: ['orders:read'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const aGroup: Group = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a12',
  key: 'team',
  label: 'Team',
  componentSets: [{ id: aSet.id, key: 'sales', label: 'Sales' }],
  createdAt: aSet.createdAt,
  updatedAt: aSet.updatedAt,
};

describe('permissions client paths and bodies', () => {
  it('builds the permission set paths with encoded keys and the typeshare bodies', async () => {
    reply = () => json(aSet);
    await client.createPermissionSet({ key: 'sales', label: 'Sales', grants: ['orders:read'] });
    await client.updatePermissionSet('a b', { label: 'L', description: null });
    await client.deletePermissionSet('a b');
    expect(calls.map((c) => [c.init?.method ?? 'GET', c.url, c.init?.body])).toEqual([
      ['POST', '/api/setup/permission-sets', '{"key":"sales","label":"Sales","grants":["orders:read"]}'],
      ['PUT', '/api/setup/permission-sets/a%20b', '{"label":"L","description":null}'],
      ['DELETE', '/api/setup/permission-sets/a%20b', undefined],
    ]);
  });

  it('lists users exactly as the backend sends them (email, optional role) and assignments by key', async () => {
    const usersPayload: UsersResponse = {
      users: [
        { id: 'u1', email: 'ana@acme.test', displayName: 'Ana', isActive: true, createdAt: aSet.createdAt },
      ],
    };
    reply = () => json(usersPayload);
    const [u] = await client.listAssignableUsers();
    expect(u).toEqual(usersPayload.users[0]);
    expect(Object.keys(u).sort()).toEqual(['createdAt', 'displayName', 'email', 'id', 'isActive']);

    const assignments: AssignmentsResponse = {
      assignments: [{ userId: 'u1', email: 'ana@acme.test', displayName: 'Ana', grantedAt: aSet.createdAt }],
    };
    reply = () => json(assignments);
    expect(await client.listPermissionSetAssignments('a b')).toEqual(assignments.assignments);
    expect(await client.listPermissionSetGroupAssignments('a b')).toEqual(assignments.assignments);
    expect(calls.map((c) => c.url)).toEqual([
      '/api/setup/users',
      '/api/setup/permission-sets/a%20b/assignments',
      '/api/setup/permission-set-groups/a%20b/assignments',
    ]);
  });

  it('grants, re-dates and revokes sets and groups by user id and key', async () => {
    const id = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a10';
    const exp = '2099-01-01T00:00:00Z';
    await client.grantPermissionSetToUser(id, 'a b');
    await client.grantPermissionSetToUser(id, 'a b', exp);
    await client.setPermissionSetExpiration(id, 'a b', null);
    await client.revokePermissionSetFromUser(id, 'a b');
    await client.grantPermissionSetGroupToUser(id, 'team', exp);
    await client.setPermissionSetGroupExpiration(id, 'team', exp);
    await client.revokePermissionSetGroupFromUser(id, 'team');
    const set = `/api/setup/users/${id}/permission-sets/a%20b`;
    const grp = `/api/setup/users/${id}/permission-set-groups/team`;
    expect(calls.map((c) => [c.init?.method, c.url, c.init?.body])).toEqual([
      ['POST', set, '{}'],
      ['POST', set, `{"expirationDate":"${exp}"}`],
      ['PATCH', set, '{"expirationDate":null}'],
      ['DELETE', set, undefined],
      ['POST', grp, `{"expirationDate":"${exp}"}`],
      ['PATCH', grp, `{"expirationDate":"${exp}"}`],
      ['DELETE', grp, undefined],
    ]);
  });

  it('builds the group paths and bodies (key based, components by setKey)', async () => {
    reply = () => json(aGroup);
    await client.createPermissionSetGroup({ key: 'team', label: 'Team', description: null, initialSets: ['sales'] });
    await client.updatePermissionSetGroup('team', { label: 'T' });
    await client.addPermissionSetToGroup('team', 'sales');
    await client.removePermissionSetFromGroup('team', 'sales');
    await client.deletePermissionSetGroup('team');
    expect(calls.map((c) => [c.init?.method ?? 'GET', c.url, c.init?.body])).toEqual([
      ['POST', '/api/setup/permission-set-groups', '{"key":"team","label":"Team","description":null,"initialSets":["sales"]}'],
      ['PUT', '/api/setup/permission-set-groups/team', '{"label":"T"}'],
      ['POST', '/api/setup/permission-set-groups/team/components', '{"setKey":"sales"}'],
      ['DELETE', '/api/setup/permission-set-groups/team/components', '{"setKey":"sales"}'],
      ['DELETE', '/api/setup/permission-set-groups/team', undefined],
    ]);
  });

  it('reads the groups envelope and normalizes missing description', async () => {
    const payload: GroupsResponse = { groups: [aGroup] };
    reply = () => json(payload);
    const [g] = await client.listPermissionSetGroups();
    expect(g).toMatchObject({ key: 'team', description: null, componentSets: aGroup.componentSets });
  });

  it('surfaces a Rust problem+json error as SetupApiError', async () => {
    reply = () => json({ message: 'ya existe', code: 'DUPLICATE_KEY', status: 409 }, 409);
    await expect(client.deletePermissionSet('x')).rejects.toEqual({
      message: 'ya existe',
      code: 'DUPLICATE_KEY',
      status: 409,
    });
  });

  it('no longer exposes role-grant calls', () => {
    expect('getRolePermissions' in client).toBe(false);
    expect('replaceRolePermissions' in client).toBe(false);
  });
});
