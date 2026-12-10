// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  AssignmentsResponse,
  Group,
  MutingSet,
  PermissionSet,
  UsersResponse,
} from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { PermissionSetGroupDetail } from '../PermissionSetGroupDetail';
import type { PermissionSetGroupDto } from '../../permissions/types';

const AT = '2026-01-01T00:00:00.000Z';
const ANA = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a10';
const aSet: PermissionSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a11',
  key: 'sales',
  label: 'Sales',
  grants: ['orders:read', 'orders:delete', 'customers:read'],
  createdAt: AT,
  updatedAt: AT,
};
// A permission set that exists in the tenant but is NOT a component of the group.
const outsideSet: PermissionSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a15',
  key: 'billing',
  label: 'Billing',
  grants: ['invoices:read', 'invoices:delete', 'orders:read'],
  createdAt: AT,
  updatedAt: AT,
};
const baseGroup: Group = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a12',
  key: 'team',
  label: 'Team',
  componentSets: [{ id: aSet.id, key: 'sales', label: 'Sales' }],
  createdAt: AT,
  updatedAt: AT,
};
const aMuting: MutingSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a13',
  key: 'team-muting',
  label: 'Team muting',
  permissionSetGroupId: baseGroup.id,
  permissionSetGroupKey: 'team',
  mutes: ['orders:delete'],
  createdAt: AT,
  updatedAt: AT,
};
const users: UsersResponse = {
  users: [
    { id: ANA, email: 'ana@acme.test', displayName: 'Ana', isActive: true, createdAt: AT },
  ],
};

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let muting: MutingSet | null;
let assigned: boolean;
let putReply: (() => Response) | null;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  muting = aMuting;
  assigned = false;
  putReply = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      if (url === '/api/setup/navigation') {
        return json({
          apps: [
            { slug: 'sellium', label: 'Sellium', sortOrder: 1, isActive: true, tabs: [] },
            { slug: 'arconte', label: 'Arconte', sortOrder: 2, isActive: true, tabs: [] },
          ],
        });
      }
      if (url === '/api/setup/permission-set-groups/team' && method === 'PUT') {
        if (putReply) return putReply();
        const b = body as { label?: string; defaultAppSlug?: string | null };
        return json({ ...baseGroup, label: b.label ?? baseGroup.label, defaultAppSlug: b.defaultAppSlug ?? null });
      }
      if (url === '/api/setup/permission-sets') return json([aSet, outsideSet]);
      if (url === '/api/setup/users') return json(users);
      if (url === '/api/setup/permission-set-groups/team/assignments') {
        const out: AssignmentsResponse = {
          assignments: assigned
            ? [{ userId: ANA, email: 'ana@acme.test', displayName: 'Ana', grantedAt: AT }]
            : [],
        };
        return json(out);
      }
      if (url === `/api/setup/users/${ANA}/permission-set-groups/team` && method === 'POST') {
        assigned = true;
        return new Response(null, { status: 204 });
      }
      if (url === '/api/setup/muting-permission-sets' && method === 'POST') {
        const b = body as { key: string; label: string; mutes: string[] };
        muting = { ...aMuting, key: b.key, label: b.label, mutes: b.mutes };
        return json(muting, 201);
      }
      if (url.startsWith('/api/setup/muting-permission-sets/')) {
        if (!muting) return json({ message: 'nope', code: 'MUTING_SET_NOT_FOUND' }, 404);
        if (method === 'PUT') {
          const b = body as { label?: string; mutes?: string[] };
          muting = { ...muting, label: b.label ?? muting.label, mutes: b.mutes ?? muting.mutes };
          return json(muting);
        }
        if (method === 'DELETE') {
          muting = null;
          return new Response(null, { status: 204 });
        }
        return json(muting);
      }
      return json({ message: `unexpected ${method} ${url}` }, 500);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderDetail(
  group: PermissionSetGroupDto,
  extra: Partial<React.ComponentProps<typeof PermissionSetGroupDetail>> = {},
) {
  const onGroupUpdated = vi.fn();
  const onError = vi.fn();
  const onStatus = vi.fn();
  render(
    <QueryTestWrapper>
      <PermissionSetGroupDetail
        group={group}
        pending={false}
        onPending={(fn) => void fn()}
        onGroupUpdated={onGroupUpdated}
        onClone={() => {}}
        onDelete={() => {}}
        onError={onError}
        onStatus={onStatus}
        {...extra}
      />
    </QueryTestWrapper>,
  );
  return { onGroupUpdated, onError, onStatus };
}

const withMuting = { ...baseGroup, mutingSetKey: 'team-muting' } as PermissionSetGroupDto;
const withoutMuting = { ...baseGroup, description: null } as PermissionSetGroupDto;
const writes = () => calls.filter((c) => c.method !== 'GET');

describe('PermissionSetGroupDetail muting', () => {
  it('shows the group muting set and what it mutes', async () => {
    renderDetail(withMuting);
    expect(await screen.findByText('Team muting')).toBeTruthy();
    const list = await screen.findByRole('list', { name: 'Permisos silenciados' });
    expect(within(list).getByText('orders:delete')).toBeTruthy();
    expect(calls.some((c) => c.url === '/api/setup/muting-permission-sets/team-muting')).toBe(true);
  });

  it('edits the mutes (picked from what the group components grant) and saves with PUT', async () => {
    const { onStatus } = renderDetail(withMuting);
    fireEvent.click(await screen.findByRole('button', { name: 'Editar silenciado' }));
    const orderRead = await screen.findByLabelText('Silenciar orders:read');
    // Only what the group's components grant can be muted.
    expect(screen.queryByLabelText('Silenciar invoices:read')).toBeNull();
    expect(screen.queryByLabelText('Silenciar invoices:delete')).toBeNull();
    expect((screen.getByLabelText('Silenciar orders:delete') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(orderRead);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar silenciado' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: 'PUT',
      url: '/api/setup/muting-permission-sets/team-muting',
      body: { label: 'Team muting', description: null, mutes: ['orders:delete', 'orders:read'] },
    });
    await waitFor(() => expect(onStatus).toHaveBeenCalledWith('Silenciado guardado.'));
  });

  it('offers exactly the grants of the group component sets, not those of other sets', async () => {
    muting = null;
    renderDetail(withoutMuting);
    fireEvent.click(await screen.findByRole('button', { name: 'Crear silenciado' }));
    await screen.findByLabelText('Silenciar customers:read');
    const offered = screen
      .getAllByRole('checkbox')
      .map((c) => c.getAttribute('aria-label'))
      .filter((l): l is string => !!l && l.startsWith('Silenciar '))
      .sort();
    expect(offered).toEqual([
      'Silenciar customers:read',
      'Silenciar orders:delete',
      'Silenciar orders:read',
    ]);
  });

  it('creates the muting set of a group without one and links it to the group', async () => {
    muting = null;
    const { onGroupUpdated } = renderDetail(withoutMuting);
    fireEvent.click(await screen.findByRole('button', { name: 'Crear silenciado' }));
    fireEvent.change(await screen.findByLabelText('Etiqueta del silenciado'), {
      target: { value: 'Team muting' },
    });
    fireEvent.click(await screen.findByLabelText('Silenciar customers:read'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar silenciado' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: 'POST',
      url: '/api/setup/muting-permission-sets',
      body: {
        key: 'team-muting',
        label: 'Team muting',
        permissionSetGroupKey: 'team',
        mutes: ['customers:read'],
      },
    });
    await waitFor(() =>
      expect(onGroupUpdated).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'team', mutingSetKey: 'team-muting' }),
      ),
    );
  });

  it('deletes the muting set after confirming and clears the link', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true));
    const { onGroupUpdated } = renderDetail(withMuting);
    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar silenciado' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: 'DELETE',
      url: '/api/setup/muting-permission-sets/team-muting',
      body: undefined,
    });
    await waitFor(() =>
      expect(onGroupUpdated).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'team', mutingSetKey: null }),
      ),
    );
  });

  it('does not delete when the confirmation is declined', async () => {
    vi.stubGlobal('confirm', vi.fn(() => false));
    renderDetail(withMuting);
    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar silenciado' }));
    expect(writes()).toHaveLength(0);
  });

  it('reports the backend error when saving fails and keeps the editor open', async () => {
    const { onError } = renderDetail(withMuting);
    fireEvent.click(await screen.findByRole('button', { name: 'Editar silenciado' }));
    const original = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) =>
        init?.method === 'PUT'
          ? json({ message: 'Mute not in group', code: 'MUTED_KEY_NOT_IN_GROUP' }, 400)
          : original(url, init),
      ),
    );
    fireEvent.click(await screen.findByLabelText('Silenciar orders:read'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar silenciado' }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith('Mute not in group'));
    expect(screen.getByRole('button', { name: 'Guardar silenciado' })).toBeTruthy();
  });
});

describe('PermissionSetGroupDetail assignments by email', () => {
  it('lists users by email without the Perfil column and assigns through the user route', async () => {
    const { onStatus } = renderDetail(withMuting, { pane: { id: 'assignments' } });
    expect(await screen.findByText('ana@acme.test')).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Perfil' })).toBeNull();
    expect(screen.getByRole('columnheader', { name: 'Correo' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Asignar' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: 'POST',
      url: `/api/setup/users/${ANA}/permission-set-groups/team`,
      body: {},
    });
    await waitFor(() => expect(onStatus).toHaveBeenCalledWith('Grupo asignado.'));
  });

  it('finds a user by email', async () => {
    renderDetail(withMuting, { pane: { id: 'assignments' } });
    await screen.findByText('ana@acme.test');
    fireEvent.change(screen.getByPlaceholderText('Buscar en registros…'), {
      target: { value: 'nobody@' },
    });
    expect(screen.queryByText('ana@acme.test')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('Buscar en registros…'), {
      target: { value: 'ANA@acme' },
    });
    expect(screen.getByText('ana@acme.test')).toBeTruthy();
  });
});

describe('PermissionSetGroupDetail "Aplicación inicial" (S10)', () => {
  const HELP =
    'Al entrar, cada persona va a la última aplicación que usó; la primera vez, a la aplicación inicial de su grupo (si está en varios, el primero por orden alfabético).';
  const withApp = { ...baseGroup, description: null, defaultAppSlug: 'arconte' } as PermissionSetGroupDto;
  const editApp = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    const select = (await screen.findByLabelText('Aplicación inicial')) as HTMLSelectElement;
    await screen.findByRole('option', { name: 'Arconte' });
    return select;
  };

  it('shows the saved app by its label with the help text', async () => {
    renderDetail(withApp);
    expect(await screen.findByText('Arconte')).toBeTruthy();
    expect(screen.getByText(HELP)).toBeTruthy();
  });

  it('shows "Ninguna" for a group without an initial app', () => {
    renderDetail({ ...withApp, defaultAppSlug: null });
    expect(screen.getByText('Ninguna')).toBeTruthy();
  });

  it('offers the tenant apps plus "Ninguna" and saves the chosen app with the metadata', async () => {
    const { onGroupUpdated } = renderDetail(withoutMuting);
    const select = await editApp();
    expect([...select.options].map((o) => o.text)).toEqual(['Ninguna', 'Sellium', 'Arconte']);
    expect(screen.getByText(HELP)).toBeTruthy();
    fireEvent.change(select, { target: { value: 'sellium' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      method: 'PUT',
      url: '/api/setup/permission-set-groups/team',
      body: { label: 'Team', description: null, defaultAppSlug: 'sellium' },
    });
    await waitFor(() =>
      expect(onGroupUpdated).toHaveBeenCalledWith(expect.objectContaining({ defaultAppSlug: 'sellium' })),
    );
  });

  it('choosing "Ninguna" clears the app with an explicit null', async () => {
    renderDetail(withApp);
    const select = await editApp();
    expect(select.value).toBe('arconte');
    fireEvent.change(select, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toEqual({ label: 'Team', description: null, defaultAppSlug: null });
  });

  it('leaves the app out of the PUT when it did not change (absent = unchanged)', async () => {
    renderDetail(withApp);
    await editApp();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toEqual({ label: 'Team', description: null });
  });

  it('shows the 400 pointer error under the field, not as a generic message', async () => {
    putReply = () =>
      json(
        {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'La solicitud no es válida.',
          errors: [
            { pointer: '/defaultAppSlug', detail: 'La aplicación «no-existe» no existe en esta empresa' },
          ],
        },
        400,
      );
    const { onError, onStatus } = renderDetail(withoutMuting);
    const select = await editApp();
    fireEvent.change(select, { target: { value: 'arconte' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('La aplicación «no-existe» no existe en esta empresa');
    expect(select.getAttribute('aria-describedby')).toContain(alert.id);
    expect(onError).not.toHaveBeenCalledWith(expect.stringMatching(/\S/));
    expect(onStatus).not.toHaveBeenCalledWith('Cambios guardados.');
  });
});
