// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// EntityListToolbar.test.tsx — client-side toolbar that hosts the search
// input, the funnel filter panel, chip UX, and clear-all.
//
// The per-field widget strip was replaced by FilterPanel: criteria are
// composed as `campo · operador · valor` rows and committed in one URL write.
// These tests pin the wire encoding the backend requires (bare `eq`, `%…%`
// for `like`, `true`/`false` for `null`) plus the chip and badge behaviour.
// ---------------------------------------------------------------------------

import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import type { FieldDefinition } from '@/custom/types/customObjects';

// ---------------------------------------------------------------------------
// next/navigation mock
// ---------------------------------------------------------------------------

const { mockSearchParams, mockPathname, mockReplace } = vi.hoisted(() => ({
  mockSearchParams: { current: new URLSearchParams('') },
  mockPathname: { current: '/sellium/customers' },
  mockReplace: { fn: vi.fn() },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: vi.fn(),
    push: vi.fn(),
    replace: mockReplace.fn,
  }),
  useSearchParams: () => mockSearchParams.current,
  usePathname: () => mockPathname.current,
}));

const { default: EntityListToolbar } = await import('../EntityListToolbar');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeField(overrides: Partial<FieldDefinition> = {}): FieldDefinition {
  const apiName = overrides.apiName ?? 'name';
  return {
    id: overrides.id ?? 'f-1',
    objectId: overrides.objectId ?? 'obj-1',
    apiName,
    label: overrides.label ?? apiName,
    kind: overrides.kind ?? 'text',
    required: false,
    isUnique: false,
    defaultValue: null,
    config: overrides.config ?? null,
    isIndexed: false,
    isActive: true,
    displayOrder: overrides.displayOrder ?? 1,
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

const statusField = makeField({
  id: 'f2',
  apiName: 'status',
  label: 'Estado',
  kind: 'picklist',
  displayOrder: 1,
  config: {
    options: [
      { value: 'active', label: 'Activo' },
      { value: 'draft', label: 'Borrador' },
    ],
  },
});

const amountField = makeField({
  id: 'f4',
  apiName: 'amount',
  label: 'Importe',
  kind: 'number',
  displayOrder: 2,
});

function decodedUrl(call: unknown): string {
  return decodeURIComponent(String(call));
}

function lastUrl(): string {
  return decodedUrl(mockReplace.fn.mock.calls.at(-1)![0]);
}

/** Open the funnel panel and add one empty criterion row. */
function openPanelWithRow(): void {
  fireEvent.click(screen.getByTestId('filter-panel-trigger'));
  fireEvent.click(screen.getByTestId('filter-panel-add'));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('EntityListToolbar (filter panel)', () => {
  beforeEach(() => {
    mockSearchParams.current = new URLSearchParams('');
    mockPathname.current = '/sellium/customers';
    mockReplace.fn.mockReset();
    cleanup();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('(a) renders search and the funnel trigger, with no per-field widgets in the strip', () => {
    render(<EntityListToolbar objectKey="Customer" fields={[statusField, amountField]} />);

    expect(screen.getAllByRole('searchbox').length).toBe(1);
    expect(screen.getByTestId('filter-panel-trigger')).toBeTruthy();
    // The strip itself carries no filter controls until the panel is opened.
    expect(screen.queryByTestId('filter-panel')).toBeNull();
    expect(document.querySelectorAll('input[type="number"]').length).toBe(0);
  });

  it('(b) typing in search calls router.replace with ?q=... after the debounce', () => {
    render(<EntityListToolbar objectKey="Customer" fields={[statusField]} />);

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'acme' } });
    expect(mockReplace.fn).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(300));

    expect(mockReplace.fn).toHaveBeenCalledTimes(1);
    expect(lastUrl()).toContain('q=acme');
  });

  it('(c) the panel opens empty and teaches what to do', () => {
    render(<EntityListToolbar objectKey="Customer" fields={[statusField]} />);

    fireEvent.click(screen.getByTestId('filter-panel-trigger'));

    expect(screen.getByTestId('filter-panel')).toBeTruthy();
    expect(screen.getByTestId('filter-panel-empty')).toBeTruthy();
  });

  it('(d) a picklist criterion applies as a bare `filter[field]` (eq is implicit)', () => {
    render(<EntityListToolbar objectKey="Customer" fields={[statusField]} />);

    openPanelWithRow();
    fireEvent.change(screen.getByLabelText('Valor de Estado'), {
      target: { value: 'active' },
    });
    fireEvent.click(screen.getByTestId('filter-panel-apply'));

    const url = lastUrl();
    expect(url).toContain('filter[status]=active');
    expect(url).not.toContain('filter[status__eq]');
  });

  it('(e) a text criterion wraps the value in wildcards so `contiene` really contains', () => {
    const email = makeField({ id: 'f1', apiName: 'email', label: 'Email', kind: 'text' });
    render(<EntityListToolbar objectKey="Customer" fields={[email]} />);

    openPanelWithRow();
    fireEvent.change(screen.getByLabelText('Valor de Email'), { target: { value: 'acme' } });
    fireEvent.click(screen.getByTestId('filter-panel-apply'));

    expect(lastUrl()).toContain('filter[email__like]=%acme%');
  });

  it('(f) two criteria on the same field survive one apply (AND range)', () => {
    render(<EntityListToolbar objectKey="Customer" fields={[amountField]} />);

    fireEvent.click(screen.getByTestId('filter-panel-trigger'));
    fireEvent.click(screen.getByTestId('filter-panel-add'));
    fireEvent.click(screen.getByTestId('filter-panel-add'));

    const operators = screen.getAllByLabelText('Operador de Importe');
    fireEvent.change(operators[0]!, { target: { value: '__gt' } });
    fireEvent.change(operators[1]!, { target: { value: '__lt' } });

    const values = screen.getAllByLabelText('Valor de Importe');
    fireEvent.change(values[0]!, { target: { value: '100' } });
    fireEvent.change(values[1]!, { target: { value: '500' } });

    fireEvent.click(screen.getByTestId('filter-panel-apply'));

    const url = lastUrl();
    expect(url).toContain('filter[amount__gt]=100');
    expect(url).toContain('filter[amount__lt]=500');
  });

  it('(g) an incomplete criterion is announced and never reaches the URL', () => {
    render(<EntityListToolbar objectKey="Customer" fields={[statusField]} />);

    openPanelWithRow();

    expect(screen.getByRole('status').textContent).toMatch(/sin completar/i);

    fireEvent.click(screen.getByTestId('filter-panel-apply'));
    // Empty commit is a no-op when the URL already has no filters.
    expect(mockReplace.fn).not.toHaveBeenCalled();
  });

  it('(h) the empty-value operators encode as `__null` true / false', () => {
    render(<EntityListToolbar objectKey="Customer" fields={[statusField]} />);

    openPanelWithRow();
    fireEvent.change(screen.getByLabelText('Operador de Estado'), {
      target: { value: '__notnull' },
    });
    fireEvent.click(screen.getByTestId('filter-panel-apply'));

    expect(lastUrl()).toContain('filter[status__null]=false');
  });

  it('(i) applying a filter drops `page` so the list returns to page 1', () => {
    mockSearchParams.current = new URLSearchParams('page=3');
    render(<EntityListToolbar objectKey="Customer" fields={[statusField]} />);

    openPanelWithRow();
    fireEvent.change(screen.getByLabelText('Valor de Estado'), {
      target: { value: 'active' },
    });
    fireEvent.click(screen.getByTestId('filter-panel-apply'));

    const url = lastUrl();
    expect(url).toContain('filter[status]=active');
    expect(url).not.toContain('page=');
  });

  it('(j) unfilterable kinds are not offered as criteria fields', () => {
    const fields: FieldDefinition[] = [
      makeField({ id: 'f1', apiName: 'photo', kind: 'image' as FieldDefinition['kind'] }),
      makeField({ id: 'f2', apiName: 'tags', kind: 'array' as FieldDefinition['kind'] }),
    ];

    render(<EntityListToolbar objectKey="Customer" fields={fields} />);

    fireEvent.click(screen.getByTestId('filter-panel-trigger'));
    // No filterable field means the panel cannot add a row.
    expect(screen.getByTestId('filter-panel-add')).toHaveProperty('disabled', true);
  });

  it('(k) shows removable chips for active filters and search, plus Limpiar todo', () => {
    mockSearchParams.current = new URLSearchParams('filter[status]=active&q=acme');

    render(<EntityListToolbar objectKey="Customer" fields={[statusField]} />);

    expect(screen.getByTestId('entity-list-active-filters')).toBeTruthy();
    expect(screen.getByLabelText('Quitar Estado = active')).toBeTruthy();
    expect(screen.getByLabelText('Quitar Búsqueda “acme”')).toBeTruthy();

    fireEvent.click(screen.getByTestId('entity-list-clear-filters'));
    const url = lastUrl();
    expect(url).not.toContain('filter[status');
    expect(url).not.toContain('q=');
  });

  it('(l) removing one chip keeps the other filters', () => {
    mockSearchParams.current = new URLSearchParams(
      'filter[status]=active&filter[amount__gt]=100',
    );

    render(<EntityListToolbar objectKey="Customer" fields={[statusField, amountField]} />);

    fireEvent.click(screen.getByLabelText('Quitar Estado = active'));

    const url = lastUrl();
    expect(url).not.toContain('filter[status]');
    expect(url).toContain('filter[amount__gt]=100');
  });

  it('(m) the funnel badge counts the applied criteria', () => {
    mockSearchParams.current = new URLSearchParams(
      'filter[status]=active&filter[amount__gt]=100',
    );

    render(<EntityListToolbar objectKey="Customer" fields={[statusField, amountField]} />);

    expect(screen.getByTestId('filter-panel-badge').textContent).toBe('2');
  });

  it('(n) renders column trigger and view indicator when supplied via props', () => {
    render(
      <EntityListToolbar
        objectKey="Customer"
        fields={[]}
        renderColumnTrigger={() => <button data-testid="column-trigger-stub">Columns</button>}
        renderViewIndicator={() => <span data-testid="view-indicator-stub">Guardado</span>}
      />,
    );

    expect(screen.getByTestId('column-trigger-stub')).toBeTruthy();
    expect(screen.getByTestId('view-indicator-stub')).toBeTruthy();
  });

  it('(o) date between encodes as filter[field__between]=from,to', () => {
    const closeDate = makeField({
      id: 'f5',
      apiName: 'closeDate',
      label: 'Cierre',
      kind: 'date',
      displayOrder: 1,
    });
    render(<EntityListToolbar objectKey="Customer" fields={[closeDate]} />);

    openPanelWithRow();
    fireEvent.change(screen.getByLabelText('Operador de Cierre'), {
      target: { value: '__between' },
    });
    fireEvent.change(screen.getByLabelText('Cierre desde'), {
      target: { value: '2026-01-01' },
    });
    fireEvent.change(screen.getByLabelText('Cierre hasta'), {
      target: { value: '2026-12-31' },
    });
    fireEvent.click(screen.getByTestId('filter-panel-apply'));

    expect(lastUrl()).toContain('filter[closeDate__between]=2026-01-01,2026-12-31');
  });

  it('(p) closing the panel without Aplicar discards the draft', () => {
    render(<EntityListToolbar objectKey="Customer" fields={[statusField]} />);

    openPanelWithRow();
    fireEvent.change(screen.getByLabelText('Valor de Estado'), {
      target: { value: 'active' },
    });
    // Escape closes without apply
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(mockReplace.fn).not.toHaveBeenCalled();
    expect(screen.queryByTestId('filter-panel')).toBeNull();
  });

  it('(q) "está vacío" encodes as filter[field__null]=true', () => {
    render(<EntityListToolbar objectKey="Customer" fields={[statusField]} />);

    openPanelWithRow();
    fireEvent.change(screen.getByLabelText('Operador de Estado'), {
      target: { value: '__null' },
    });
    fireEvent.click(screen.getByTestId('filter-panel-apply'));

    expect(lastUrl()).toContain('filter[status__null]=true');
  });

  it('(r) panel clear removes every criterion and commits an empty filter set', () => {
    mockSearchParams.current = new URLSearchParams('filter[status]=active');
    render(<EntityListToolbar objectKey="Customer" fields={[statusField]} />);

    fireEvent.click(screen.getByTestId('filter-panel-trigger'));
    fireEvent.click(screen.getByTestId('filter-panel-clear'));

    expect(lastUrl()).not.toContain('filter[status');
  });

  it('(s) OR mode writes filterLogic=OR(1,2)', () => {
    render(<EntityListToolbar objectKey="Customer" fields={[statusField, amountField]} />);

    fireEvent.click(screen.getByTestId('filter-panel-trigger'));
    fireEvent.click(screen.getByTestId('filter-panel-add'));
    fireEvent.click(screen.getByTestId('filter-panel-add'));

    const fieldSelects = screen.getAllByLabelText(/^Campo de la condición/);
    fireEvent.change(fieldSelects[0]!, { target: { value: 'status' } });
    fireEvent.change(fieldSelects[1]!, { target: { value: 'amount' } });

    fireEvent.change(screen.getByLabelText('Valor de Estado'), {
      target: { value: 'active' },
    });
    fireEvent.change(screen.getByLabelText('Operador de Importe'), {
      target: { value: '__gt' },
    });
    fireEvent.change(screen.getByLabelText('Valor de Importe'), {
      target: { value: '10' },
    });

    expect(screen.getByTestId('filter-logic-add')).toBeTruthy();
    expect(screen.queryByTestId('filter-logic-controls')).toBeNull();
    fireEvent.click(screen.getByTestId('filter-logic-add'));
    expect(screen.getByTestId('filter-logic-controls')).toBeTruthy();
    fireEvent.change(screen.getByTestId('filter-logic-mode'), {
      target: { value: 'or' },
    });
    fireEvent.click(screen.getByTestId('filter-panel-apply'));

    const url = lastUrl();
    expect(url).toContain('filterLogic=OR');
    expect(url).toMatch(/OR\(1%2C2\)|OR\(1,2\)/);
  });

  it('(s2) custom mode with an incomplete row blocks Aplicar (no silent AND)', () => {
    render(<EntityListToolbar objectKey="Customer" fields={[statusField, amountField]} />);

    fireEvent.click(screen.getByTestId('filter-panel-trigger'));
    fireEvent.click(screen.getByTestId('filter-panel-add'));
    fireEvent.click(screen.getByTestId('filter-panel-add'));

    const fieldSelects = screen.getAllByLabelText(/^Campo de la condición/);
    fireEvent.change(fieldSelects[0]!, { target: { value: 'status' } });
    fireEvent.change(fieldSelects[1]!, { target: { value: 'amount' } });

    fireEvent.change(screen.getByLabelText('Valor de Estado'), {
      target: { value: 'active' },
    });
    // amount value left empty → incomplete

    fireEvent.click(screen.getByTestId('filter-logic-add'));
    fireEvent.change(screen.getByTestId('filter-logic-mode'), {
      target: { value: 'custom' },
    });
    fireEvent.change(screen.getByTestId('filter-logic-custom'), {
      target: { value: 'AND(1,2)' },
    });

    expect(screen.getByTestId('filter-logic-error').textContent).toMatch(
      /Completá todas las condiciones/i,
    );
    expect(
      (screen.getByTestId('filter-panel-apply') as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(screen.getByTestId('filter-panel-apply'));
    expect(mockReplace.fn).not.toHaveBeenCalled();
    expect(screen.getByTestId('filter-panel')).toBeTruthy();
  });

  it('(s3) invalid custom expression shows Spanish recovery copy', () => {
    render(<EntityListToolbar objectKey="Customer" fields={[statusField, amountField]} />);

    fireEvent.click(screen.getByTestId('filter-panel-trigger'));
    fireEvent.click(screen.getByTestId('filter-panel-add'));
    fireEvent.click(screen.getByTestId('filter-panel-add'));

    const fieldSelects = screen.getAllByLabelText(/^Campo de la condición/);
    fireEvent.change(fieldSelects[0]!, { target: { value: 'status' } });
    fireEvent.change(fieldSelects[1]!, { target: { value: 'amount' } });

    fireEvent.change(screen.getByLabelText('Valor de Estado'), {
      target: { value: 'active' },
    });
    fireEvent.change(screen.getByLabelText('Operador de Importe'), {
      target: { value: '__gt' },
    });
    fireEvent.change(screen.getByLabelText('Valor de Importe'), {
      target: { value: '10' },
    });

    fireEvent.click(screen.getByTestId('filter-logic-add'));
    fireEvent.change(screen.getByTestId('filter-logic-mode'), {
      target: { value: 'custom' },
    });
    fireEvent.change(screen.getByTestId('filter-logic-custom'), {
      target: { value: 'AND(1,9)' },
    });

    expect(screen.getByTestId('filter-logic-error').textContent).toMatch(/no coincide/i);
    expect(screen.getByTestId('filter-logic-error').textContent).not.toMatch(/OUT_OF_RANGE/);
  });

  it('(t) BDD: Enter in the value field applies like Aplicar', () => {
    // Enter is intentionally ignored on SELECT (picklist); use a text value input.
    const email = makeField({ id: 'f1', apiName: 'email', label: 'Email', kind: 'text' });
    render(<EntityListToolbar objectKey="Customer" fields={[email]} />);

    openPanelWithRow();
    const value = screen.getByLabelText('Valor de Email');
    fireEvent.change(value, { target: { value: 'acme' } });
    fireEvent.keyDown(value, { key: 'Enter' });

    expect(lastUrl()).toContain('filter[email__like]=%acme%');
    expect(screen.queryByTestId('filter-panel')).toBeNull();
  });

  it('(u) BDD: Aplicar commits the typed value without needing a blur', () => {
    const email = makeField({ id: 'f1', apiName: 'email', label: 'Email', kind: 'text' });
    render(<EntityListToolbar objectKey="Customer" fields={[email]} />);

    openPanelWithRow();
    const input = screen.getByLabelText('Valor de Email');
    fireEvent.change(input, { target: { value: 'Sur' } });
    fireEvent.mouseDown(screen.getByTestId('filter-panel-apply'));
    fireEvent.click(screen.getByTestId('filter-panel-apply'));

    expect(lastUrl()).toContain('filter[email__like]=%Sur%');
  });
});
