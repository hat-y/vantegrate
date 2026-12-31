// @vitest-environment jsdom

/** The list of checkboxes is opt-in: the entity lists keep their single select (S17). */

import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { FieldDefinition } from '@/core/types/customObjects';
import FilterPanel, { type FilterPanelProps } from '../FilterPanel';

const field = {
  id: 'f1',
  objectId: 'o1',
  apiName: 'color',
  label: 'Color',
  kind: 'picklist',
  config: { options: [{ value: 'r', label: 'Rojo' }, { value: 'a', label: 'Azul' }, { value: 'v', label: 'Verde' }] },
} as unknown as FieldDefinition;

function panel(value: string, props: Partial<FilterPanelProps> = {}) {
  const onChange = vi.fn();
  // The panel shows itself once it has a button to sit under.
  const triggerRef = { current: document.createElement('button') };
  render(
    <FilterPanel
      fields={[field]}
      criteria={[{ id: 'c1', field: 'color', operator: '__in', value }]}
      onChange={onChange}
      logicMode="and"
      onLogicModeChange={() => {}}
      customLogic=""
      onCustomLogicChange={() => {}}
      logicEditorOpen={false}
      onLogicEditorOpen={() => {}}
      onLogicEditorClose={() => {}}
      onApply={() => {}}
      onClearAll={() => {}}
      onClose={() => {}}
      triggerRef={triggerRef}
      {...props}
    />,
  );
  return onChange;
}

afterEach(cleanup);

describe('«es alguno de» in FilterPanel', () => {
  it('without the prop is the single select of always', () => {
    const onChange = panel('a');
    const select = screen.getByRole('combobox', { name: 'Valor de Color' }) as HTMLSelectElement;
    expect(select.multiple).toBe(false);
    expect(select.value).toBe('a');
    expect([...select.options].map((o) => [o.value, o.text])).toEqual([
      ['', 'Elegí un valor'],
      ['r', 'Rojo'],
      ['a', 'Azul'],
      ['v', 'Verde'],
    ]);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('group')).toBeNull();
    fireEvent.change(select, { target: { value: 'v' } });
    expect(onChange).toHaveBeenCalledWith([{ id: 'c1', field: 'color', operator: '__in', value: 'v' }]);
  });

  it('with it, stops at the limit of the server and says so', () => {
    const onChange = panel('r,a', { multipleChoice: { color: 2 } });
    const group = within(screen.getByRole('group', { name: 'Valor de Color' }));
    const green = group.getByRole('checkbox', { name: 'Verde' }) as HTMLInputElement;
    expect(green.disabled).toBe(true);
    expect(screen.getByText('Podés elegir hasta 2.')).toBeTruthy();
    fireEvent.click(group.getByRole('checkbox', { name: 'Rojo' }));
    expect(onChange).toHaveBeenCalledWith([{ id: 'c1', field: 'color', operator: '__in', value: 'a' }]);
  });
});
