// @vitest-environment jsdom
// Platform-only grants (S26) in the permission set editor: `tool.vantios-models:execute` is never
// listed, never copied into a clone, and a set that holds it says it is managed by Vantegrate.
// Saving something else of that set sends the key back untouched (the API refuses a PUT that
// drops it, so the editor must not lose it).
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PermissionSet, VantiosActionDto } from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import {
  PLATFORM_ONLY_GRANTS,
  holdsPlatformGrant,
  isPlatformGrant,
  withoutPlatformGrants,
} from '../../permissions/platformGrants';

import { PermissionSetDetail } from '../PermissionSetDetail';

const AT = '2026-01-01T00:00:00.000Z';
const MODELS = 'tool.vantios-models:execute';
const team: PermissionSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a12',
  key: 'vantegrate_team',
  label: 'Equipo Vantegrate',
  grants: ['orders:edit', 'setup:manage', MODELS, 'tool.vantios:execute', 'tool.vantios-orders-confirm:execute'],
  createdAt: AT,
  updatedAt: AT,
};
const plain: PermissionSet = { ...team, id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a13', key: 'ventas', label: 'Ventas', grants: ['orders:edit'] };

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
        return json({ ...team, grants: body.grants });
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

function renderDetail(set: PermissionSet, pane: React.ComponentProps<typeof PermissionSetDetail>['pane']) {
  render(
    <QueryTestWrapper>
      <PermissionSetDetail
        set={{ ...set, description: null }}
        pending={false}
        onPending={(fn) => void fn()}
        onSetUpdated={() => {}}
        onClone={() => {}}
        onDelete={() => {}}
        onError={() => {}}
        onStatus={() => {}}
        pane={pane}
        onPaneChange={() => {}}
      />
    </QueryTestWrapper>,
  );
}

describe('platform-only grants in the permission set editor', () => {
  it('knows which grants are platform-only and strips them', () => {
    expect(PLATFORM_ONLY_GRANTS).toEqual([MODELS]);
    expect(isPlatformGrant(MODELS)).toBe(true);
    expect(isPlatformGrant('tool.vantios:execute')).toBe(false);
    expect(holdsPlatformGrant(team.grants)).toBe(true);
    expect(holdsPlatformGrant(plain.grants)).toBe(false);
    expect(withoutPlatformGrants(team.grants)).toEqual([
      'orders:edit',
      'setup:manage',
      'tool.vantios:execute',
      'tool.vantios-orders-confirm:execute',
    ]);
  });

  it('never lists the grant: not in the overview, not in the VantiOS pane', async () => {
    renderDetail(team, { id: 'overview' });
    await screen.findByText('Configuración de objetos');
    expect(document.body.textContent).not.toContain('vantios-models');
    expect(document.body.textContent).not.toMatch(/Modelos/);
    cleanup();

    renderDetail(team, { id: 'vantios' });
    await screen.findByRole('checkbox', { name: 'Confirmar pedido · VantiOS' });
    expect(document.body.textContent).not.toContain('vantios-models');
    expect(screen.queryByRole('checkbox', { name: /modelos/i })).toBeNull();
  });

  it('marks a set that holds it as managed by Vantegrate, and an ordinary one is not marked', async () => {
    renderDetail(team, { id: 'overview' });
    const note = await screen.findByRole('note');
    expect(note.textContent).toContain('lo gestiona Vantegrate');
    cleanup();
    renderDetail(plain, { id: 'overview' });
    await screen.findByText('Configuración de objetos');
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('saving other grants of that set sends the platform grant back untouched', async () => {
    renderDetail(team, { id: 'vantios' });
    await screen.findByRole('checkbox', { name: 'Confirmar pedido · VantiOS' });
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Confirmar pedido · VantiOS' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].grants).toContain(MODELS);
    expect(puts[0].grants).not.toContain('tool.vantios-orders-confirm:execute');
    expect(puts[0].grants).toContain('setup:manage');
  });
});
