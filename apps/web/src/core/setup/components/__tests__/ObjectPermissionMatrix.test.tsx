// @vitest-environment jsdom
import React, { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ObjectPermissionMatrix } from '../ObjectPermissionMatrix';
import { grantsToMatrix, matrixToGrants } from '../../permissions/grantsMatrix';
import { FALLBACK_OBJECT_CATALOG } from '../../permissions/objectCatalog';

afterEach(cleanup);

/** Holds the matrix like PermissionSetDetail does and exposes the grants a save would send. */
function Harness({ initial }: { initial: string[] }) {
  const [rows, setRows] = useState(() =>
    grantsToMatrix(initial, FALLBACK_OBJECT_CATALOG),
  );
  return (
    <>
      <ObjectPermissionMatrix rows={rows} onChange={setRows} />
      <output data-testid="saved">
        {JSON.stringify(matrixToGrants(rows, initial, FALLBACK_OBJECT_CATALOG))}
      </output>
    </>
  );
}

const box = (action: string) =>
  screen.getByRole('checkbox', { name: `${action} en Customer` }) as HTMLInputElement;
const saved = () =>
  JSON.parse(screen.getByTestId('saved').textContent ?? '[]') as string[];

describe('ObjectPermissionMatrix', () => {
  it('shows the six columns in Salesforce order', () => {
    render(<Harness initial={[]} />);
    const headers = screen
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(headers).toEqual([
      'Objeto',
      'Leer',
      'Crear',
      'Editar',
      'Eliminar',
      'Ver todo',
      'Modificar todo',
    ]);
  });

  it('loads create + edit as both checked and saves create/edit, never write', () => {
    render(<Harness initial={['customers:read', 'customers:create', 'customers:edit']} />);
    expect(box('Crear').checked).toBe(true);
    expect(box('Editar').checked).toBe(true);
    expect(saved()).toEqual(['customers:create', 'customers:edit', 'customers:read']);
  });

  it('keeps Crear and Editar independent', () => {
    render(<Harness initial={['customers:read']} />);
    fireEvent.click(box('Crear'));
    expect(box('Crear').checked).toBe(true);
    expect(box('Editar').checked).toBe(false);
    expect(saved()).toEqual(['customers:create', 'customers:read']);
  });

  it('round-trips view_all / modify_all and preserves untouched grants', () => {
    const initial = [
      'chat:send',
      'customers.name:read',
      'customers:modify_all',
      'customers:view_all',
    ];
    render(<Harness initial={initial} />);
    expect(box('Ver todo').checked).toBe(true);
    expect(box('Modificar todo').checked).toBe(true);
    expect(saved()).toEqual(initial);
  });

  it('ticking Modificar todo also checks Ver todo, Leer, Editar and Eliminar', () => {
    render(<Harness initial={[]} />);
    fireEvent.click(box('Modificar todo'));
    for (const a of ['Modificar todo', 'Ver todo', 'Leer', 'Editar', 'Eliminar']) {
      expect(box(a).checked).toBe(true);
    }
    expect(box('Crear').checked).toBe(false);
    expect(saved()).toEqual([
      'customers:delete',
      'customers:edit',
      'customers:modify_all',
      'customers:read',
      'customers:view_all',
    ]);
  });

  it('ticking Ver todo or Editar also checks Leer', () => {
    render(<Harness initial={[]} />);
    fireEvent.click(box('Ver todo'));
    expect(box('Leer').checked).toBe(true);
    fireEvent.click(box('Ver todo'));
    fireEvent.click(box('Leer'));
    fireEvent.click(box('Editar'));
    expect(box('Leer').checked).toBe(true);
    expect(box('Editar').checked).toBe(true);
  });

  it('unticking Leer clears what depends on it', () => {
    render(<Harness initial={['customers:modify_all', 'customers:view_all', 'customers:read', 'customers:edit', 'customers:delete']} />);
    fireEvent.click(box('Leer'));
    expect(saved()).toEqual(['customers:delete']);
  });

  it('unticking Ver todo clears Modificar todo', () => {
    render(<Harness initial={['customers:modify_all', 'customers:view_all', 'customers:read']} />);
    fireEvent.click(box('Ver todo'));
    expect(box('Modificar todo').checked).toBe(false);
    expect(saved()).toEqual(['customers:read']);
  });
});
