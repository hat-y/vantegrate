// @vitest-environment jsdom
/** On the computer a state that is no process is a label beside the name (sellium-excel T6a). */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PermissionProvider } from '../PermissionProvider';
import type { FieldDefinition, RecordEnvelope } from '@/core/types/customObjects';

const patch = vi.fn();
vi.mock('../InlineEdit.actions', () => ({ inlinePatchRecordAction: (...args: unknown[]) => patch(...args) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/core/components/ui/Toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import EntityDetailHeader from '../EntityDetailHeader';

const status = (options: string[]) =>
  ({ id: 's', apiName: 'status', label: 'Estado', kind: 'picklist', config: { options }, displayOrder: 1, isActive: true }) as unknown as FieldDefinition;
const record = (value: string) =>
  ({ id: 'r1', data: { Name: 'Lijadora', status: value }, createdAt: '2026-12-24T00:00:00Z' }) as unknown as RecordEnvelope;

function show(objectKey: string, options: string[], value: string, canEdit = true) {
  const saved = vi.fn();
  render(
    <PermissionProvider value={{ apiName: objectKey, canRead: true, canCreate: true, canEdit, canDelete: false, profile: 'admin', grants: ['products', 'customers', 'ticket', 'tickets'].flatMap((r) => [`${r}:read`, `${r}:edit`, `${r}.status:read`, ...(canEdit ? [`${r}.status:edit`] : [])]) }}>
      <EntityDetailHeader
        objectKey={objectKey}
        slug="x"
        record={record(value)}
        fields={[status(options)]}
        onFieldSaved={saved}
        canEdit={canEdit}
      />
    </PermissionProvider>,
  );
  return saved;
}

beforeEach(() => patch.mockReset().mockResolvedValue({ kind: 'ok', nextValue: 'inactivo' }));
afterEach(cleanup);

describe.each(['Product', 'Customer'])('%s: active or not', (objectKey) => {
  it('is a label beside the name, without the band', () => {
    show(objectKey, ['activo', 'inactivo'], 'activo');
    const label = screen.getByTestId('record-state');
    expect(label.textContent).toBe('Activo');
    expect(label.parentElement!.querySelector('h1')).not.toBeNull();
    // The band stays for the phone only.
    expect(screen.getByTestId('record-path').className).toContain('@min-[640px]:hidden');
  });

  it('is changed from «⋮», with the confirmation of always', async () => {
    const saved = show(objectKey, ['activo', 'inactivo'], 'activo');
    fireEvent.click(screen.getByRole('button', { name: 'Acciones' }));
    const item = screen.getByRole('menuitem', { name: 'Cambiar a Inactivo' });
    expect(item.className).toContain('max-sm:hidden');
    fireEvent.click(item);
    const dialog = await screen.findByRole('dialog');
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Marcar como estado actual' }));
    await waitFor(() => expect(saved).toHaveBeenCalledWith('status', 'inactivo'));
    expect(patch.mock.calls[0][0]).toMatchObject({ apiName: objectKey, fieldApiName: 'status', value: 'inactivo' });
  });

  it('is only read by who may not change it', () => {
    show(objectKey, ['activo', 'inactivo'], 'activo', false);
    expect(screen.getByTestId('record-state').textContent).toBe('Activo');
    expect(screen.queryByRole('button', { name: 'Acciones' })).toBeNull();
  });
});

describe('a process', () => {
  it('keeps its band and says nothing beside the name', () => {
    show('Ticket', ['nuevo', 'en curso', 'cerrado'], 'nuevo');
    expect(screen.queryByTestId('record-state')).toBeNull();
    expect(screen.getByTestId('record-path').className).not.toContain('@min-[640px]:hidden');
    expect(screen.queryByRole('button', { name: 'Acciones' })).toBeNull();
  });
});
