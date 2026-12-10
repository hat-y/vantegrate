// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import React from 'react';
import FilterPanel from '@/core/components/entity/FilterPanel';
import type { FieldDefinition } from '@/custom/types/customObjects';

afterEach(cleanup);

const familyField = {
  id: 'f-1',
  objectId: 'o-1',
  apiName: 'familyId',
  label: 'Categoría',
  kind: 'text',
  required: false,
  isUnique: false,
  defaultValue: null,
  config: {},
  isIndexed: false,
  isActive: true,
  displayOrder: 1,
  version: 1,
  createdAt: '',
  updatedAt: '',
} as FieldDefinition;

function setup(onChange = vi.fn()) {
  const triggerRef = { current: document.createElement('button') };
  render(
    <FilterPanel
      fields={[familyField]}
      lookupOptions={{
        familyId: [
          { value: 'id-a', label: 'Categoria A' },
          { value: 'id-b', label: 'Categoria B' },
        ],
      }}
      criteria={[{ id: 'c1', field: 'familyId', operator: '__eq', value: '' }]}
      onChange={onChange}
      logicMode="and"
      onLogicModeChange={vi.fn()}
      customLogic=""
      onCustomLogicChange={vi.fn()}
      logicEditorOpen={false}
      onLogicEditorOpen={vi.fn()}
      onLogicEditorClose={vi.fn()}
      onApply={vi.fn()}
      onClearAll={vi.fn()}
      onClose={vi.fn()}
      triggerRef={triggerRef}
    />,
  );
  return onChange;
}

describe('FilterPanel lookupOptions on a non-lookup kind', () => {
  it('renders a select with option labels and sends the id as the value', () => {
    const onChange = setup();
    const select = screen.getByLabelText('Valor de Categoría') as HTMLSelectElement;
    expect(select.tagName).toBe('SELECT');
    expect(Array.from(select.options).map((o) => o.text)).toEqual([
      'Elegí un valor',
      'Categoria A',
      'Categoria B',
    ]);
    fireEvent.change(select, { target: { value: 'id-b' } });
    expect(onChange).toHaveBeenCalledWith([
      expect.objectContaining({ field: 'familyId', value: 'id-b' }),
    ]);
  });
});
