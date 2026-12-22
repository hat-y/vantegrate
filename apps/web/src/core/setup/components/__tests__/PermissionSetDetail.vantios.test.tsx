// @vitest-environment jsdom
// What VantiOS can do, in «Apps y acciones» (S13): each write action of the assistant is its own
// grant `tool.vantios-<app>-<action>:execute`, assigned in the set editor and nowhere else.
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
import { detailPaneSearchParams, parseDetailPane, tabOfPane } from '../../permissions/detailPane';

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

let puts: { grants: string[] }[];

beforeEach(() => {
  puts = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/setup/vantios/actions') return json(ACTIONS);
      if (url === '/api/setup/permission-sets/ventas' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { grants: string[] };
        puts.push(body);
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

function Host() {
  const [set, setSet] = useState<PermissionSetDto>({ ...aSet, description: null });
  return <PermissionSetDetail set={set} onSetUpdated={setSet} onClone={() => {}} onDelete={() => {}} pane={{ id: 'vantios' }} />;
}
function renderApps() {
  render(
    <QueryTestWrapper>
      <ToastProvider>
        <Host />
      </ToastProvider>
    </QueryTestWrapper>,
  );
}
/** Opens a collapsible section of the VantiOS block. */
const openSection = (block: ReturnType<typeof within>, name: RegExp) => {
  const header = block.getByRole('button', { name });
  if (header.getAttribute('aria-expanded') === 'false') fireEvent.click(header);
};
const block = async () => {
  const vantios = within(await screen.findByRole('region', { name: 'Lo que VantiOS puede hacer por esta persona' }));
  openSection(vantios, /^Acciones en Pedidos de Sellium/);
  openSection(vantios, /^Acciones en Arconte/);
  return vantios;
};

describe('VantiOS actions in «Apps y acciones»', () => {
  it('opens the old VantiOS deep link on that tab and lists the actions by app, checked from the set', async () => {
    renderApps();
    const vantios = await block();
    expect(screen.getByRole('tab', { name: 'Apps y acciones', selected: true })).toBeTruthy();
    // Each section says how much of it is allowed.
    expect(vantios.getByRole('button', { name: 'Acciones en Arconte, 0 de 1 permitidas' })).toBeTruthy();
    expect(vantios.getByRole('button', { name: 'Acciones en Pedidos de Sellium, 1 de 2 permitidas' })).toBeTruthy();
    expect(vantios.getByText('Descripción de Confirmar pedido')).toBeTruthy();
    expect(vantios.getByRole('switch', { name: 'Confirmar pedido' }).getAttribute('aria-checked')).toBe('true');
    expect(vantios.getByRole('switch', { name: /^Marcar pedido como enviado/ }).getAttribute('aria-checked')).toBe('false');
    expect(vantios.getByRole('switch', { name: /^Aprobar documento/ }).getAttribute('aria-checked')).toBe('false');
  });

  it('starts with only the first section open; closing one hides its switches', async () => {
    renderApps();
    const vantios = within(await screen.findByRole('region', { name: 'Lo que VantiOS puede hacer por esta persona' }));
    expect(vantios.getAllByRole('button').map((b) => b.getAttribute('aria-expanded'))).toEqual(['true', 'false', 'false', 'false']);
    expect(vantios.getByRole('switch', { name: 'Modelos' })).toBeTruthy();
    fireEvent.keyDown(vantios.getByRole('button', { name: /^Funciones/ }), { key: 'Enter' });
    expect(vantios.queryByRole('switch', { name: 'Modelos' })).toBeNull();
  });

  it('says once, in the section, that VantiOS only reads what the person can already see', async () => {
    renderApps();
    const vantios = await block();
    openSection(vantios, /^Qué puede consultar/);
    expect(vantios.getAllByText('VantiOS solo lee lo que la persona ya puede ver en cada pantalla.')).toHaveLength(1);
    expect(vantios.getByRole('switch', { name: 'Consultar Arconte' })).toBeTruthy();
  });

  it('never shows the grant key nor the screen permission, not even as a tooltip', async () => {
    renderApps();
    await block();
    expect(screen.queryByTitle(/tool\.|orders:edit/)).toBeNull();
    expect(document.querySelector('[title*="tool."]')).toBeNull();
    expect(document.body.textContent).not.toContain('tool.vantios-orders-ship');
  });

  it('saves only the VantiOS action grants it changed, keeping every other grant', async () => {
    renderApps();
    const vantios = await block();
    fireEvent.click(vantios.getByRole('switch', { name: /^Marcar pedido como enviado/ }));
    fireEvent.click(vantios.getByRole('switch', { name: 'Confirmar pedido' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0].grants).toEqual(['orders:edit', 'tool.vantios-orders-ship:execute', 'tool.vantios:execute']);
  });

  it('discarding sends nothing and restores the switches', async () => {
    renderApps();
    const vantios = await block();
    const ship = vantios.getByRole('switch', { name: /^Marcar pedido como enviado/ });
    fireEvent.click(ship);
    expect(ship.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(ship.getAttribute('aria-checked')).toBe('false');
    expect(puts).toHaveLength(0);
  });

  it('keeps the old panes mapped to the four tabs in the URL', () => {
    expect(parseDetailPane({ pane: 'vantios' })).toEqual({ id: 'vantios' });
    expect(detailPaneSearchParams({ id: 'vantios' })).toEqual({ pane: 'vantios' });
    expect(parseDetailPane({ pane: 'apps' })).toEqual({ id: 'apps' });
    expect(tabOfPane({ id: 'object', resource: 'orders' })).toBe('datos');
    expect(tabOfPane({ id: 'tab', tabId: 'x' })).toBe('apps');
    expect(tabOfPane({ id: 'assignments' })).toBe('personas');
    expect(tabOfPane({ id: 'overview' })).toBe('resumen');
  });
});
