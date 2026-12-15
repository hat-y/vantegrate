// @vitest-environment jsdom
// `tool.vantios-models:execute` in the permission set editor (S26): a normal grant, listed with
// the VantiOS actions as «VantiOS · Modelos», assignable and removable like any other.
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

const AT = '2026-01-01T00:00:00.000Z';
const MODELS = 'tool.vantios-models:execute';
const admins: PermissionSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a12',
  key: 'administrators',
  label: 'Administradores',
  grants: ['orders:edit', 'setup:manage', MODELS, 'tool.vantios:execute', 'tool.vantios-orders-confirm:execute'],
  createdAt: AT,
  updatedAt: AT,
};
const plain: PermissionSet = { ...admins, id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a13', key: 'ventas', label: 'Ventas', grants: ['orders:edit'] };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ACTIONS = [
  {
    key: 'orders.confirm',
    app: 'orders',
    label: 'Confirmar pedido',
    description: 'd',
    group: 'A',
    grantKey: 'tool.vantios-orders-confirm:execute',
    requiredCapability: 'orders:edit',
    reversible: true,
    riskNote: '',
    permissionSets: [],
  },
] as unknown as VantiosActionDto[];

let puts: { url: string; grants: string[] }[];

beforeEach(() => {
  puts = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/setup/vantios/actions') return json(ACTIONS);
      if (url.startsWith('/api/setup/permission-sets/') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { grants: string[] };
        puts.push({ url, grants: body.grants });
        return json({ ...admins, grants: body.grants });
      }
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

function Host({ initial }: { initial: PermissionSet }) {
  const [set, setSet] = useState<PermissionSetDto>({ ...initial, description: null });
  return <PermissionSetDetail set={set} onSetUpdated={setSet} onClone={() => {}} onDelete={() => {}} pane={{ id: 'apps' }} />;
}
function renderDetail(set: PermissionSet) {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <Host initial={set} />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}
const models = async () =>
  within(await screen.findByRole('region', { name: 'Lo que VantiOS puede hacer por esta persona' })).getByRole('switch', {
    name: 'VantiOS · Modelos',
  });

describe('the models grant in the permission set editor', () => {
  it('is listed with its label and description, on for a set that holds it and off for one that does not', async () => {
    renderDetail(admins);
    expect((await models()).getAttribute('aria-checked')).toBe('true');
    expect(document.body.textContent).toContain('Ver y cambiar los modelos de VantiOS');
    cleanup();
    renderDetail(plain);
    expect((await models()).getAttribute('aria-checked')).toBe('false');
  });

  it('is not marked as managed by anyone', async () => {
    renderDetail(admins);
    await models();
    expect(screen.queryByRole('note')).toBeNull();
    expect(document.body.textContent).not.toContain('lo gestiona Vantegrate');
  });

  it('can be removed from a set and saved, keeping every other grant', async () => {
    renderDetail(admins);
    fireEvent.click(await models());
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].grants).not.toContain(MODELS);
    expect(puts[0].grants).toEqual(['orders:edit', 'setup:manage', 'tool.vantios-orders-confirm:execute', 'tool.vantios:execute']);
  });

  it('can be added to a set and saved, keeping every other grant', async () => {
    renderDetail(plain);
    fireEvent.click(await models());
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].grants).toEqual(['orders:edit', MODELS]);
  });
});

describe('the conversations grant in the permission set editor (S27)', () => {
  const CONVERSATIONS = 'tool.vantios-conversations:execute';
  const withIt: PermissionSet = { ...admins, grants: [...admins.grants, CONVERSATIONS] };

  it('is listed in the VantiOS pane as «VantiOS · Conversaciones», checked only for a set that holds it', async () => {
    renderDetail(withIt, { id: 'vantios' });
    const box = await screen.findByRole('checkbox', { name: 'VantiOS · Conversaciones' });
    expect((box as HTMLInputElement).checked).toBe(true);
    expect(document.body.textContent).toContain('cada apertura queda auditada');
    expect(document.body.textContent).toContain(CONVERSATIONS);
    cleanup();
    renderDetail(admins, { id: 'vantios' });
    const unchecked = await screen.findByRole('checkbox', { name: 'VantiOS · Conversaciones' });
    expect((unchecked as HTMLInputElement).checked).toBe(false);
  });

  it('is added to a set and saved without touching the models grant or anything else', async () => {
    renderDetail(admins, { id: 'vantios' });
    await screen.findByRole('checkbox', { name: 'VantiOS · Conversaciones' });
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'VantiOS · Conversaciones' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].grants).toEqual([
      'orders:edit',
      'setup:manage',
      CONVERSATIONS,
      MODELS,
      'tool.vantios-orders-confirm:execute',
      'tool.vantios:execute',
    ]);
  });

  it('is removed from a set and saved, keeping the models grant', async () => {
    renderDetail(withIt, { id: 'vantios' });
    await screen.findByRole('checkbox', { name: 'VantiOS · Conversaciones' });
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'VantiOS · Conversaciones' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].grants).toContain(MODELS);
    expect(puts[0].grants).not.toContain(CONVERSATIONS);
  });
});
