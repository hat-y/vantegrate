// @vitest-environment jsdom
// The "Administrar asignaciones" pane of a conjunto de permisos identifies users by
// email (Rust has no username, and profiles no longer exist).
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AssignmentsResponse, PermissionSet, UsersResponse } from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { PermissionSetDetail } from '../PermissionSetDetail';

const AT = '2026-01-01T00:00:00.000Z';
const ANA = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a10';
const BETO = '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a14';
const aSet: PermissionSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a11',
  key: 'sales',
  label: 'Sales',
  grants: ['customers:read'],
  createdAt: AT,
  updatedAt: AT,
};
const users: UsersResponse = {
  users: [
    { id: ANA, email: 'ana@acme.test', displayName: 'Ana', isActive: true, createdAt: AT },
    { id: BETO, email: 'beto@acme.test', displayName: 'Beto', isActive: true, roleKey: 'manager', roleLabel: 'Gerente', createdAt: AT },
  ],
};
const assignments: AssignmentsResponse = { assignments: [] };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/setup/users') return json(users);
      if (url === '/api/setup/permission-sets/sales/assignments') return json(assignments);
      if (url === '/api/setup/object-catalog') return json({ objects: [], fields: [] });
      if (url === '/api/setup/tab-catalog') return json({ tabs: [] });
      return json({ message: `unexpected ${url}` }, 500);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPane() {
  render(
    <QueryTestWrapper>
      <PermissionSetDetail
        set={{ ...aSet, description: null }}
        pending={false}
        onPending={(fn) => void fn()}
        onSetUpdated={() => {}}
        onClone={() => {}}
        onDelete={() => {}}
        onError={() => {}}
        onStatus={() => {}}
        pane={{ id: 'assignments' }}
      />
    </QueryTestWrapper>,
  );
}

describe('PermissionSetDetail assignments pane', () => {
  it('shows each user by email under a Correo column, without the removed Perfil column', async () => {
    renderPane();
    expect(await screen.findByText('ana@acme.test')).toBeTruthy();
    expect(screen.getByText('beto@acme.test')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Correo' })).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Perfil' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Usuario' })).toBeNull();
  });

  it('finds users by email or name', async () => {
    renderPane();
    await screen.findByText('ana@acme.test');
    const search = screen.getByPlaceholderText('Buscar en registros…');
    fireEvent.change(search, { target: { value: 'BETO@acme' } });
    await waitFor(() => expect(screen.queryByText('ana@acme.test')).toBeNull());
    expect(screen.getByText('beto@acme.test')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'nobody@' } });
    expect(screen.queryByText('beto@acme.test')).toBeNull();
  });
});
