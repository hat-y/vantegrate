// @vitest-environment jsdom
// Sets managed from the repository (tenant-permissions-sync S3): the detail says so, the grants
// cannot be edited (the API answers 409 PERMISSION_SET_MANAGED) and the assignments still can.
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { PermissionSet, VantiosActionDto } from '@vantegrate/api-types';
import { ToastProvider } from '@/core/components/ui/Toast';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...p }, children),
}));

import { PermissionSetDetail } from '../PermissionSetDetail';
import type { PermissionSetDto } from '../../permissions/types';
import type { DetailPane } from '../../permissions/detailPane';

const AT = '2026-01-01T00:00:00.000Z';
const BADGE = 'Estándar';
const aSet: PermissionSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a11',
  key: 'ventas',
  label: 'Ventas',
  grants: ['orders:edit', 'tool.vantios:execute', 'tool.vantios-orders-confirm:execute'],
  createdAt: AT,
  updatedAt: AT,
};
const ACTIONS = [
  {
    key: 'orders.confirm',
    app: 'orders',
    label: 'Confirmar pedido',
    description: 'Descripción',
    group: 'A',
    grantKey: 'tool.vantios-orders-confirm:execute',
    requiredCapability: 'orders:edit',
    reversible: true,
    riskNote: 'Nota.',
    permissionSets: [],
  },
] as unknown as VantiosActionDto[];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let writes: string[];
beforeEach(() => {
  writes = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method && init.method !== 'GET') writes.push(`${init.method} ${url}`);
      if (url === '/api/setup/vantios/actions') return json(ACTIONS);
      if (url === '/api/setup/object-catalog') return json({ objects: [], fields: [] });
      if (url === '/api/setup/tab-catalog') return json({ tabs: [] });
      if (url === '/api/setup/permission-sets/ventas/assignments') return json({ assignments: [] });
      if (url === '/api/setup/users')
        return json({
          users: [{ id: 'u1', email: 'ana@acme.test', displayName: 'Ana', isActive: true, createdAt: AT }],
        });
      return json({ message: `unexpected ${url}` }, 500);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Host({ managed, pane }: { managed: boolean; pane: DetailPane }) {
  const [set, setSet] = useState<PermissionSetDto>({
    ...aSet,
    description: null,
    ...(managed ? { managedByRepo: true } : {}),
  });
  return (
    <PermissionSetDetail
      set={set}
      onSetUpdated={setSet}
      onClone={() => {}}
      onDelete={() => {}}
      pane={pane}
    />
  );
}
function renderDetail(managed: boolean, pane: DetailPane) {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <Host managed={managed} pane={pane} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}
const disabled = (el: Element) => el.matches(':disabled');

describe('a permission set managed from the repository', () => {
  it('shows the badge and why the grants cannot be edited here', async () => {
    renderDetail(true, { id: 'vantios' });
    await screen.findByRole('region', { name: 'Lo que VantiOS puede hacer por esta persona' });
    expect(screen.getAllByText(BADGE).length).toBeGreaterThan(0);
    const note = screen.getByRole('note');
    expect(note.textContent).toContain('solo lectura');
    expect(note.textContent).not.toContain('deploy/tenants');
    expect(note.textContent).not.toContain('repositorio');
  });

  it('disables every grant control: a click changes nothing and no save bar appears', async () => {
    renderDetail(true, { id: 'vantios' });
    const pane = within(
      await screen.findByRole('region', { name: 'Lo que VantiOS puede hacer por esta persona' }),
    );
    // A locked set can still be read: its sections open.
    fireEvent.click(pane.getByRole('button', { name: /^Acciones en Pedidos de Sellium/ }));
    const confirm = pane.getByRole('switch', { name: 'Confirmar pedido' });
    expect(disabled(confirm)).toBe(true);
    expect(confirm.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(confirm);
    expect(confirm.getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
    expect(writes).toEqual([]);
  });

  it('locks every grant control but still lets each app and object be opened, and leaves the assignments free', async () => {
    renderDetail(true, { id: 'vantios' });
    const apps = await screen.findByRole('tabpanel');
    const switches = await within(apps).findAllByRole('switch');
    expect(switches.every(disabled)).toBe(true);
    const picks = within(within(apps).getByRole('list', { name: 'Apps' })).getAllByRole('button');
    expect(picks.length).toBeGreaterThan(0);
    expect(picks.some(disabled)).toBe(false);
    cleanup();
    renderDetail(true, { id: 'assignments' });
    const people = await screen.findByRole('tabpanel');
    expect(people.closest('fieldset[disabled]')).toBeNull();
    const assign = await within(people).findByRole('button', { name: 'Asignar' });
    expect(disabled(assign)).toBe(false);
  });

  it('cannot be deleted from here, but can still be cloned', async () => {
    renderDetail(true, { id: 'overview' });
    await screen.findByRole('tabpanel');
    expect(disabled(screen.getByRole('button', { name: 'Eliminar' }))).toBe(true);
    expect(disabled(screen.getByRole('button', { name: 'Clonar' }))).toBe(false);
  });

  it('an unmanaged set looks and edits as before', async () => {
    renderDetail(false, { id: 'vantios' });
    const pane = within(
      await screen.findByRole('region', { name: 'Lo que VantiOS puede hacer por esta persona' }),
    );
    expect(screen.queryByText(BADGE)).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
    // A locked set can still be read: its sections open.
    fireEvent.click(pane.getByRole('button', { name: /^Acciones en Pedidos de Sellium/ }));
    const confirm = pane.getByRole('switch', { name: 'Confirmar pedido' });
    expect(disabled(confirm)).toBe(false);
    fireEvent.click(confirm);
    expect(confirm.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('button', { name: 'Guardar cambios' })).toBeTruthy();
    expect(disabled(screen.getByRole('button', { name: 'Eliminar' }))).toBe(false);
  });
});
