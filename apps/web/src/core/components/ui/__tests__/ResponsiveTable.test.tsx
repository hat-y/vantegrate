// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import ResponsiveTable from '@/core/components/ui/ResponsiveTable';

interface Row {
  id: string;
  name: string;
  status: string;
}

const columns = [
  { key: 'name', header: 'Nombre', cell: (r: Row) => r.name },
  { key: 'status', header: 'Estado', cell: (r: Row) => r.status },
];

const rows: Row[] = [
  { id: '1', name: 'Alice', status: 'active' },
  { id: '2', name: 'Bob', status: 'inactive' },
  { id: '3', name: 'Carol', status: 'active' },
];

afterEach(() => cleanup());

describe('ResponsiveTable mobile branch ARIA semantics (P1.12)', () => {
  // Contract: the mobile stacked-card branch renders a listbox container
  // (role="listbox" + aria-label) and each card as an option
  // (role="option"). The existing aria-selected attribute becomes
  // semantically valid once role="option" is in place.

  it('mobile container has role="listbox" with aria-label', () => {
    render(
      <ResponsiveTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        ariaLabel="Listado de prueba"
        emptyLabel="Sin datos"
      />,
    );

    // jsdom does not compute CSS layout, so the sm:hidden container is
    // present in the DOM regardless of viewport. getByRole finds it.
    const listbox = screen.getByRole('listbox', { name: 'Listado de prueba' });
    expect(listbox).toBeTruthy();
  });

  it('mobile cards have role="option"', () => {
    render(
      <ResponsiveTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        ariaLabel="Listado de prueba"
        emptyLabel="Sin datos"
      />,
    );

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    // Cards are <div> elements (we don't change the DOM tag, just add the
    // semantic role).
    options.forEach((opt) => {
      expect(opt.tagName.toLowerCase()).toBe('div');
    });
  });

  it('aria-selected follows selectedRowKey on the mobile branch', () => {
    render(
      <ResponsiveTable
        rows={rows}
        columns={columns}
        rowKey={(r) => r.id}
        ariaLabel="Listado de prueba"
        emptyLabel="Sin datos"
        selectedRowKey="2"
      />,
    );

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(options[0].getAttribute('aria-selected')).toBe('false');
    expect(options[1].getAttribute('aria-selected')).toBe('true');
    expect(options[2].getAttribute('aria-selected')).toBe('false');
  });
});