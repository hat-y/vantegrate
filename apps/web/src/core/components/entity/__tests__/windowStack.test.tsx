// @vitest-environment jsdom
// modal-no-description: the windows under test set their own
/** A window over another: keys, Enter and saving belong only to the one on top (S25c). */

import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/core/lib/customObjectsClient', () => ({
  createRecord: vi.fn(),
  patchRecord: vi.fn(),
  listFields: vi.fn(),
  getRecord: vi.fn(),
  listRecords: vi.fn(),
}));
const GRANTS = [
  'products:read',
  'products:edit',
  'products.Name:edit',
  'products.stock:edit',
  'tool.sellium-stock-adjust:execute',
];
vi.mock('@/core/lib/permissions/requireCapability', () => ({
  requireCapability: vi.fn(async () => ({ profile: 'admin', grants: GRANTS })),
}));
vi.mock('@/core/modules/stock/actions', () => ({
  adjustStockAction: vi.fn(async () => ({ kind: 'ok', quantity: 7 })),
  stockMovementsAction: vi.fn(),
}));
vi.mock('@/core/components/ui/Toast', () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
  useToast: () => ({ toast: vi.fn() }),
}));

import EntityFormModal from '../EntityFormModal';
import { PermissionProvider } from '../PermissionProvider';
import Modal from '@/core/components/ui/Modal';
import { patchRecord } from '@/core/lib/customObjectsClient';
import { adjustStockAction } from '@/core/modules/stock/actions';

const field = (apiName: string, label: string, over: Partial<FieldDefinition> = {}) =>
  ({
    id: apiName,
    objectId: 'o',
    apiName,
    label,
    kind: 'text',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: {},
    displayOrder: 1,
    ...over,
  }) as FieldDefinition;

const FIELDS = [
  field('Name', 'Nombre', { required: true }),
  field('stock', 'Stock', { kind: 'number', systemFilled: 'afterCreate', displayOrder: 2 }),
];
const RECORD = { id: 'p1', data: { Name: 'Taladro', stock: 5 } } as unknown as RecordEnvelope;

const onClose = vi.fn();
function openEdit() {
  return renderWithQuery(
    <PermissionProvider
      value={{ apiName: 'Product', canRead: true, canCreate: true, canEdit: true, canDelete: false, profile: 'admin', grants: GRANTS }}
    >
      <EntityFormModal
        open
        onClose={onClose}
        mode="edit"
        objectKey="Product"
        slug="products"
        recordId="p1"
        fields={FIELDS}
        record={RECORD}
        objectLabels={{ label: 'Producto' }}
      />
    </PermissionProvider>,
  );
}

const input = (name: RegExp | string) => screen.getByLabelText(name) as HTMLInputElement;
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const windowNamed = (name: string) => screen.getByRole('dialog', { name });

async function openAdjust() {
  openEdit();
  fireEvent.change(input(/Nombre/), { target: { value: 'Taladro nuevo' } });
  const opener = screen.getByTestId('adjust-stock');
  opener.focus();
  fireEvent.click(opener);
  await tick();
  return windowNamed('Ajustar stock');
}
const quantity = () => within(windowNamed('Ajustar stock')).getByLabelText('Cantidad') as HTMLInputElement;

beforeEach(() => {
  vi.mocked(patchRecord).mockReset().mockResolvedValue({ id: 'p1' } as never);
  vi.mocked(adjustStockAction).mockClear();
  onClose.mockReset();
});
afterEach(cleanup);

describe('a window over the edit window', () => {
  it('«Guardar ajuste» saves the adjustment only, and the edit window stays with what was typed', async () => {
    const adjust = await openAdjust();
    fireEvent.change(quantity(), { target: { value: '7' } });
    await act(async () => {
      fireEvent.click(within(adjust).getByRole('button', { name: 'Guardar ajuste' }));
    });
    await tick();
    expect(adjustStockAction).toHaveBeenCalledTimes(1);
    expect(patchRecord).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Ajustar stock' })).toBeNull();
    expect(input(/Nombre/).value).toBe('Taladro nuevo');
  });

  it('Enter in «Cantidad» is left to its own form and moves nothing behind', async () => {
    await openAdjust();
    quantity().focus();
    const enter = createEvent.keyDown(quantity(), { key: 'Enter' });
    fireEvent(quantity(), enter);
    // Not prevented: the browser submits the form of the window on top.
    expect(enter.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(quantity());
  });

  it.each([['ctrlKey'], ['metaKey']])('%s+Enter saves the adjustment, never the record behind', async (modifier) => {
    await openAdjust();
    fireEvent.change(quantity(), { target: { value: '7' } });
    await act(async () => {
      fireEvent.keyDown(quantity(), { key: 'Enter', [modifier]: true });
    });
    await tick();
    expect(adjustStockAction).toHaveBeenCalledTimes(1);
    expect(patchRecord).not.toHaveBeenCalled();
  });

  it('a submit in a window inside a form never submits that form', async () => {
    const outer = vi.fn();
    const keys = vi.fn();
    const clicks = vi.fn();
    function Inside() {
      const [open] = useState(true);
      return (
        <div onClick={clicks}>
          <form onSubmit={(e) => { e.preventDefault(); outer(); }} onKeyDown={keys}>
            <Modal open={open} onClose={() => {}} title="Arriba" description="Una ventana.">
              <form onSubmit={(e) => e.preventDefault()}>
                <input aria-label="Dato" />
                <button type="submit">Guardar</button>
              </form>
            </Modal>
          </form>
        </div>
      );
    }
    renderWithQuery(<Inside />);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    fireEvent.keyDown(screen.getByLabelText('Dato'), { key: 'Enter' });
    fireEvent.click(screen.getByTestId('modal-shell-backdrop'));
    expect(outer).not.toHaveBeenCalled();
    expect(keys).not.toHaveBeenCalled();
    expect(clicks).not.toHaveBeenCalled();
  });

  it('⌘ or Ctrl+Enter over «¿Salir sin guardar?» saves nothing', async () => {
    openEdit();
    fireEvent.change(input(/Nombre/), { target: { value: 'Otro' } });
    fireEvent.click(screen.getByTestId('entity-form-cancel'));
    await tick();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Seguir editando' }), { key: 'Enter', ctrlKey: true });
    await tick();
    expect(patchRecord).not.toHaveBeenCalled();
  });
});

describe('the focus of a window', () => {
  it.each([
    ['the button «Cancelar»', () => {
      const cancel = screen.getByTestId('entity-form-cancel');
      cancel.focus();
      fireEvent.click(cancel);
    }],
    ['Escape', () => fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })],
  ])('goes back to the field after «Seguir editando», asked by %s', async (_, ask) => {
    openEdit();
    await tick();
    const name = input(/Nombre/);
    name.focus();
    fireEvent.change(name, { target: { value: 'Otro' } });
    ask();
    await tick();
    const keep = screen.getByRole('button', { name: 'Seguir editando' });
    keep.focus();
    fireEvent.click(keep);
    await tick();
    expect(document.activeElement).toBe(name);
  });

  it('Tab from nowhere stays in the window', async () => {
    openEdit();
    await tick();
    (document.activeElement as HTMLElement).blur();
    const tab = createEvent.keyDown(document.body, { key: 'Tab' });
    fireEvent(document.body, tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(windowNamed('Editar producto').contains(document.activeElement)).toBe(true);
  });
});
