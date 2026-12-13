// @vitest-environment jsdom
// The VantiOS group of the permission set editor (S13): each write action of the assistant is its
// own grant `tool.vantios-<app>-<action>:execute`, assigned here and nowhere else.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PermissionSet, VantiosActionDto } from '@vantegrate/api-types';
import { QueryTestWrapper } from '@/core/lib/query/testUtils';
import { PermissionSetDetail } from '../PermissionSetDetail';
import type { DetailPane } from '../../permissions/detailPane';
import { parseDetailPane, detailPaneSearchParams } from '../../permissions/detailPane';

const AT = '2026-01-01T00:00:00.000Z';
const aSet: PermissionSet = {
  id: '0190d8a0-7c1e-7a55-9f5b-3d6f4f1c2a11',
  key: 'ventas',
  label: 'Ventas',
  grants: ['orders:edit', 'tool.vantios:execute', 'tool.vantios-orders-confirm:execute'],
  createdAt: AT,
  updatedAt: AT,
};

const action = (
  key: string,
  app: string,
  label: string,
  grantKey: string,
  over: Partial<VantiosActionDto> = {},
): VantiosActionDto =>
  ({
    key,
    app,
    label,
    description: `Descripción de ${label}`,
    group: 'A',
    grantKey,
    requiredCapability: 'orders:edit',
    reversible: true,
    riskNote: 'Nota.',
    permissionSets: [],
    ...over,
  }) as VantiosActionDto;

const ACTIONS: VantiosActionDto[] = [
  action('arconte.approve_doc', 'arconte', 'Aprobar documento', 'tool.vantios-arconte-approve:execute', {
    requiredCapability: 'tool.arconte_approve:execute',
    reversible: false,
  }),
  action('orders.confirm', 'orders', 'Confirmar pedido', 'tool.vantios-orders-confirm:execute'),
  action('orders.ship', 'orders', 'Marcar pedido como enviado', 'tool.vantios-orders-ship:execute', {
    reversible: false,
  }),
];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Put = { url: string; body: { grants: string[] } };
let puts: Put[];
let actionsReply: () => Response;

beforeEach(() => {
  puts = [];
  actionsReply = () => json(ACTIONS);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/setup/vantios/actions') return actionsReply();
      if (url === '/api/setup/permission-sets/ventas' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { grants: string[] };
        puts.push({ url, body });
        return json({ ...aSet, grants: body.grants });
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

function renderDetail(pane: DetailPane, onPaneChange = vi.fn(), onSetUpdated = vi.fn()) {
  render(
    <QueryTestWrapper>
      <PermissionSetDetail
        set={{ ...aSet, description: null }}
        pending={false}
        onPending={(fn) => void fn()}
        onSetUpdated={onSetUpdated}
        onClone={() => {}}
        onDelete={() => {}}
        onError={() => {}}
        onStatus={() => {}}
        pane={pane}
        onPaneChange={onPaneChange}
      />
    </QueryTestWrapper>,
  );
  return { onPaneChange, onSetUpdated };
}

describe('PermissionSetDetail VantiOS group', () => {
  it('lists the VantiOS actions by app with label, description, grant and the screen permission, checked from the set', async () => {
    renderDetail({ id: 'vantios' });
    expect(await screen.findByRole('heading', { name: 'VantiOS · Acciones' })).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Arconte' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Pedidos de Sellium' })).toBeTruthy();
    expect(screen.getByText('Descripción de Confirmar pedido')).toBeTruthy();
    expect(screen.getByText('tool.vantios-orders-ship:execute')).toBeTruthy();
    expect(screen.getByText('tool.arconte_approve:execute')).toBeTruthy();
    const box = (label: string) => screen.getByRole('checkbox', { name: `${label} · VantiOS` }) as HTMLInputElement;
    expect(box('Confirmar pedido').checked).toBe(true);
    expect(box('Marcar pedido como enviado').checked).toBe(false);
    expect(box('Aprobar documento').checked).toBe(false);
    // Read-only until Editar.
    expect(box('Confirmar pedido').disabled).toBe(true);
  });

  it('saves only the VantiOS action grants, keeping every other grant of the set', async () => {
    const { onSetUpdated } = renderDetail({ id: 'vantios' });
    await screen.findByRole('checkbox', { name: 'Confirmar pedido · VantiOS' });
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Marcar pedido como enviado · VantiOS' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Confirmar pedido · VantiOS' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].body.grants).toEqual([
      'orders:edit',
      'tool.vantios-orders-ship:execute',
      'tool.vantios:execute',
    ]);
    await waitFor(() => expect(onSetUpdated).toHaveBeenCalled());
  });

  it('cancelling an edit sends nothing and restores the checkboxes', async () => {
    renderDetail({ id: 'vantios' });
    await screen.findByRole('checkbox', { name: 'Confirmar pedido · VantiOS' });
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    const ship = screen.getByRole('checkbox', { name: 'Marcar pedido como enviado · VantiOS' }) as HTMLInputElement;
    fireEvent.click(ship);
    expect(ship.checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(ship.checked).toBe(false);
    expect(puts).toHaveLength(0);
  });

  it('offers the VantiOS group from the overview only where the organization has it', async () => {
    const { onPaneChange } = renderDetail({ id: 'overview' });
    const link = await screen.findByRole('button', { name: /VantiOS/ });
    fireEvent.click(link);
    expect(onPaneChange).toHaveBeenCalledWith({ id: 'vantios' });
    cleanup();

    actionsReply = () => json({ message: 'module not licensed', code: 'MODULE_NOT_LICENSED' }, 403);
    renderDetail({ id: 'overview' });
    await screen.findByText('Configuración de objetos');
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1));
    expect(screen.queryByRole('button', { name: /VantiOS/ })).toBeNull();
  });

  it('shows a notice instead of the list when the actions are not available', async () => {
    actionsReply = () => json({ message: 'module not licensed' }, 403);
    renderDetail({ id: 'vantios' });
    const alert = await screen.findByRole('alert');
    expect(within(alert.parentElement as HTMLElement).queryAllByRole('checkbox')).toHaveLength(0);
    expect(alert.textContent).toContain('no están disponibles');
  });

  it('keeps the vantios pane in the URL', () => {
    expect(parseDetailPane({ pane: 'vantios' })).toEqual({ id: 'vantios' });
    expect(detailPaneSearchParams({ id: 'vantios' })).toEqual({ pane: 'vantios' });
  });
});
