// @vitest-environment jsdom
// Editing a reference in place: the option the person presses is the one saved, by id.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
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
});
