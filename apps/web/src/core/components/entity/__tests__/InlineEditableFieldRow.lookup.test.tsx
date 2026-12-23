// @vitest-environment jsdom
// Editing a reference in place: the option the person presses is the one saved, by id.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithQuery } from '@/core/lib/query/testUtils';
import InlineEditableFieldRow from '@/core/components/entity/InlineEditableFieldRow';
import type { FieldDefinition } from '@/core/types/customObjects';

const patch = vi.fn(async (input: { value: unknown }) => ({ kind: 'ok' as const, nextValue: input.value }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/core/components/entity/InlineEdit.actions', () => ({
  inlinePatchRecordAction: (input: { value: unknown }) => patch(input),
}));

const field = {
  apiName: 'customerId',
  label: 'Cliente',
  kind: 'lookup',
  config: { objectApiName: 'Customer' },
} as unknown as FieldDefinition;

afterEach(cleanup);

describe('referencia editada en el lugar', () => {
  it('guarda el registro que se toca entre dos con el mismo nombre', async () => {
    renderWithQuery(
      <InlineEditableFieldRow
        field={field}
        value="id-B"
        recordId="r1"
        apiName="Contact"
        lookupOptions={[
          { value: 'id-A', label: 'Ana' },
          { value: 'id-B', label: 'Ana' },
        ]}
        onSaved={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId('inline-field-customerId-trigger'));
    fireEvent.focus(screen.getByRole('combobox'));
    const first = screen.getAllByRole('option')[0]!;
    fireEvent.pointerDown(first);
    fireEvent.mouseDown(first);
    fireEvent.click(screen.getByTestId('inline-field-save'));
    await waitFor(() => expect(patch).toHaveBeenCalledWith(expect.objectContaining({ value: 'id-A' })));
  });

  it('elegir con el teclado y guardar con Enter guarda lo elegido, no lo anterior', async () => {
    patch.mockClear();
    renderWithQuery(
      <InlineEditableFieldRow
        field={field}
        value="id-A"
        recordId="r1"
        apiName="Contact"
        lookupOptions={[
          { value: 'id-A', label: 'Alfa' },
          { value: 'id-B', label: 'Beta' },
        ]}
        onSaved={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId('inline-field-customerId-trigger'));
    const box = screen.getByRole('combobox');
    act(() => box.focus());
    fireEvent.change(box, { target: { value: 'Bet' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(patch).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith(expect.objectContaining({ value: 'id-B' }));
  });

  it('un registro hallado buscando en el servidor se ve con su nombre al guardarlo', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ items: [{ id: 'far', data: { Name: 'Zeta SA' } }], nextCursor: null }),
      })),
    );
    function Row() {
      const [value, setValue] = React.useState<unknown>('id-0');
      return (
        <InlineEditableFieldRow
          field={field}
          value={value}
          recordId="r1"
          apiName="Contact"
          lookupOptions={Array.from({ length: 100 }, (_, i) => ({ value: `id-${i}`, label: `Cliente ${i}` }))}
          onSaved={setValue}
        />
      );
    }
    renderWithQuery(<Row />);
    fireEvent.click(screen.getByTestId('inline-field-customerId-trigger'));
    const box = screen.getByRole('combobox');
    act(() => box.focus());
    fireEvent.change(box, { target: { value: 'Zeta' } });
    fireEvent.mouseDown(await screen.findByRole('option', { name: 'Zeta SA' }));
    fireEvent.click(screen.getByTestId('inline-field-save'));
    await waitFor(() => expect(screen.getByTestId('inline-field-customerId').textContent).toContain('Zeta SA'));
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
    expect(screen.getByTestId('inline-field-customerId').textContent).toContain('Zeta SA');
    vi.unstubAllGlobals();
  });
});
