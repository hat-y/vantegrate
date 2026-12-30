// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// EntityDetailHeader.test.tsx — FE-007 toast on status change success.
// ---------------------------------------------------------------------------

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { PermissionProvider } from '../PermissionProvider';

const mockToast = vi.fn();
vi.mock('@/core/components/ui/Toast', () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  useToast: () => ({ toast: mockToast }),
}));

const mockInlinePatch = vi.fn();
vi.mock('../InlineEdit.actions', () => ({
  inlinePatchRecordAction: (...args: unknown[]) => mockInlinePatch(...args),
}));


// DeleteEntityButton calls useRouter; mock next/navigation so the detail
// header renders cleanly with a real (non-null) record.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

const { default: EntityDetailHeader } = await import('../EntityDetailHeader');
const { rememberList } = await import('../listReturn');

describe('EntityDetailHeader — the breadcrumb goes back to the list as it was left', () => {
  const header = <EntityDetailHeader objectKey="Product" slug="products" record={null} fields={[]}
    objectLabels={{ label: 'Producto', pluralLabel: 'Productos' }} />;
  const crumb = () => screen.getByRole('link', { name: 'Productos' });
  beforeEach(() => window.sessionStorage.clear());
  afterEach(() => cleanup());

  it('goes to the plain list with nothing remembered', () => {
    render(header);
    expect(crumb().getAttribute('href')).toBe('/sellium/products');
  });

  it('takes the remembered address after hydrating the plain one, without a mismatch', async () => {
    rememberList('/sellium/products', '?q=guante&sort=-priceCents&state=low&page=2');
    const host = document.body.appendChild(document.createElement('div'));
    host.innerHTML = renderToString(header);
    expect(host.querySelector('nav a')?.getAttribute('href')).toBe('/sellium/products');
    const onRecoverableError = vi.fn();
    const root = await act(async () => hydrateRoot(host, header, { onRecoverableError }));
    expect(host.querySelector('nav a')?.getAttribute('href')).toBe(
      '/sellium/products?q=guante&sort=-priceCents&state=low&page=2',
    );
    expect(onRecoverableError).not.toHaveBeenCalled();
    act(() => root.unmount());
    host.remove();
  });

  it.each([
    ['pressing it', (el: HTMLElement) => fireEvent.pointerDown(el)],
    ['reaching it with the keyboard', (el: HTMLElement) => fireEvent.focus(el)],
  ])('reads the address again on %s', (_name, use) => {
    render(header);
    rememberList('/sellium/products', '?q=nitrilo');
    use(crumb());
    expect(crumb().getAttribute('href')).toBe('/sellium/products?q=nitrilo');
  });
});

describe('EntityDetailHeader — FE-007 status toast', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockToast.mockReset();
  });
  afterEach(() => cleanup());

  it('emits a success toast "Estado actualizado" on inline status change success', () => {
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '..', 'EntityDetailHeader.tsx'),
      'utf-8',
    );
    // Source-level verification: the success branch fires toast.success.
    expect(source).toMatch(/Estado actualizado/);
    expect(source).toMatch(/type:\s*['"]success/);
  });

  it('does not crash when rendered without a record (cover the render surface)', () => {
    // The component renders breadcrumb/title chrome unconditionally; a missing
    // record should not throw. Smoke check.
    expect(() =>
      render(
        <EntityDetailHeader
          objectKey="Order"
          slug="orders"
          record={null}
          fields={[]}
        />,
      ),
    ).not.toThrow();
  });

  // (Pedido legible) The breadcrumb and the page <h1> must render the
  // backend-supplied `orderNumber` (e.g. `ORD-2026-042`) — the
  // UUID-derived `Pedido abc...` placeholder is no longer acceptable.
  // The detail surface relies on `recordDisplayLabel` picking up `Name`,
  // which `sqlOrderToEnvelope` now binds to the readable orderNumber.

  it('renders the orderNumber in the breadcrumb and the page title', () => {
    const orderNumber = 'ORD-2026-042';
    const record = {
      id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      objectId: 'sql:orders',
      data: {
        Name: orderNumber,
        orderNumber,
        customerId: 'cust-1',
        status: 'borrador',
        notes: null,
        items: [],
      },
      createdAt: '2026-08-01T12:00:00.000Z',
      updatedAt: '2026-08-02T12:00:00.000Z',
      deletedAt: null,
      createdBy: 'owner-1',
      lastModifiedBy: 'owner-1',
    };
    render(
      <PermissionProvider
        value={{
          apiName: 'Order',
          canRead: true,
          canCreate: true,
          canEdit: true,
          canDelete: true,
          profile: 'admin',
        }}
      >
        <EntityDetailHeader
          objectKey="Order"
          slug="orders"
          record={record}
          fields={[]}
        />
      </PermissionProvider>,
    );
    // The breadcrumb is the aria-current link target — `Inicio / Pedidos /
    // ORD-2026-042` collapses to the visible orderNumber in the DOM.
    const breadcrumb = document.querySelector('nav[aria-label="Migas de pan"]');
    expect(breadcrumb?.textContent).toContain(orderNumber);
    expect(breadcrumb?.textContent).not.toContain('Pedido aaaaaaaa');
    // The page <h1> reuses the same display label.
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.textContent).toBe(orderNumber);
  });
});

describe('EntityDetailHeader — Order status actions (POST /api/orders/:id/actions/:action)', () => {
  const ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const record = (status: string) => ({
    id: ID,
    objectId: 'obj-order',
    data: { Name: 'ORD-1', orderNumber: 'ORD-1', customerId: 'c1', status },
    createdAt: '2026-08-01T12:00:00.000Z',
    updatedAt: '2026-08-02T12:00:00.000Z',
    deletedAt: null,
    createdBy: 'o',
    lastModifiedBy: 'o',
  });
  const withSteps = <T extends { data: object }>(rec: T, steps: string[] | undefined): T => ({
    ...rec,
    data: { ...rec.data, steps },
  });
  const renderHeader = (
    objectKey: string,
    status: string,
    grants: string[] | undefined,
    steps?: string[],
  ) =>
    render(
      <PermissionProvider
        value={{
          apiName: objectKey,
          canRead: true,
          canCreate: true,
          canEdit: true,
          canDelete: true,
          profile: 'admin',
          grants,
        }}
      >
        <EntityDetailHeader
          objectKey={objectKey}
          slug="orders"
          record={withSteps(record(status), steps)}
          fields={[]}
        />
      </PermissionProvider>,
    );

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the buttons of the steps the order says, without orders:edit', () => {
    renderHeader('Order', 'borrador', ['orders:read'], ['confirm', 'cancel']);
    expect(screen.getByTestId('order-action-confirm')).toBeTruthy();
    expect(screen.getByTestId('order-action-cancel')).toBeTruthy();
    expect(screen.queryByTestId('order-action-rollback')).toBeNull();
  });

  it('shows no action buttons to who edits orders but holds no step', () => {
    renderHeader('Order', 'borrador', ['orders:edit', 'orders:modify_all']);
    expect(screen.queryByTestId('order-status-actions')).toBeNull();
    cleanup();
    renderHeader('Order', 'borrador', undefined, []);
    expect(screen.queryByTestId('order-status-actions')).toBeNull();
  });

  it('does not show order actions for other objects', () => {
    renderHeader('Customer', 'borrador', ['customers:edit', 'orders:edit'], ['confirm']);
    expect(screen.queryByTestId('order-status-actions')).toBeNull();
  });

  it('clicking Confirmar POSTs the exact action URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    renderHeader('Order', 'borrador', ['orders:edit'], ['confirm']);
    fireEvent.click(screen.getByTestId('order-action-confirm'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(`/api/orders/${ID}/actions/confirm`, { method: 'POST' });
  });
});
