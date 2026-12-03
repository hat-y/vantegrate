// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// FilterDropdown.test.tsx — exercises the toolbar picklist/boolean filter
// (PR3b WU-5 + PR3b layout fix).
//
// The regression we're guarding against: the dropdown used to render with
// `position: absolute` under its trigger, which clipped the menu when the
// trigger was at the right edge of the card. The fix uses `position: fixed`
// with coordinates computed from the trigger's bounding rect.
// ---------------------------------------------------------------------------

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import React from 'react';
import { FilterDropdown, type FilterOption } from '../FilterDropdown';

const OPTIONS: FilterOption[] = [
  { key: 'all', label: 'Todos' },
  { key: 'active', label: 'Activo' },
  { key: 'draft', label: 'Borrador' },
];

function renderDropdown(
  props: Partial<React.ComponentProps<typeof FilterDropdown>> = {},
) {
  const onChange = vi.fn();
  const utils = render(
    <FilterDropdown
      label="Estado"
      options={OPTIONS}
      activeValue={props.activeValue ?? 'all'}
      onChange={onChange}
      {...props}
    />,
  );
  return { onChange, ...utils };
}

describe('FilterDropdown', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
  });

  it('renders the trigger with the label when no filter is active', () => {
    renderDropdown({ activeValue: 'all' });
    expect(screen.getByRole('button', { name: 'Estado' })).toBeDefined();
  });

  it('renders the active value inline when a filter is active', () => {
    renderDropdown({ activeValue: 'active' });
    expect(screen.getByRole('button', { name: 'Estado: Activo' })).toBeDefined();
  });

  it('opens a fixed-position panel when the trigger is clicked', () => {
    renderDropdown();
    const trigger = screen.getByRole('button', { name: 'Estado' });
    fireEvent.click(trigger);
    const listbox = screen.getByRole('listbox');
    // The panel is rendered with `position: fixed` (not `position: absolute`).
    // jsdom returns an empty bounding rect, so the panel sits at 0,0, but the
    // inline style attribute is the contract we care about.
    expect((listbox as HTMLElement).style.position).toBe('fixed');
  });

  it('closes when the user clicks Escape', () => {
    renderDropdown();
    const trigger = screen.getByRole('button', { name: 'Estado' });
    fireEvent.click(trigger);
    expect(screen.getByRole('listbox')).toBeDefined();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('calls onChange with the selected key when an option is clicked', () => {
    const { onChange } = renderDropdown();
    fireEvent.click(screen.getByRole('button', { name: 'Estado' }));
    fireEvent.click(screen.getByRole('option', { name: 'Activo' }));
    expect(onChange).toHaveBeenCalledWith('active');
  });

  it('closes after an option is clicked', () => {
    renderDropdown();
    fireEvent.click(screen.getByRole('button', { name: 'Estado' }));
    fireEvent.click(screen.getByRole('option', { name: 'Activo' }));
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
