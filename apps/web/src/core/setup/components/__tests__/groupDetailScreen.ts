// How the tests read the screen of a group: it has the tabs of a set, so asking for a section opens the
// tab that holds it, as a person would.
import { fireEvent, screen, within } from '@testing-library/react';

const TAB_OF: Record<string, RegExp> = {
  'Qué puede hacer': /^Resumen/,
  'Datos del grupo': /^Resumen/,
  'Al entrar se abre': /^Resumen/,
  'Conjuntos incluidos': /^Conjuntos y excepciones/,
  Excepciones: /^Conjuntos y excepciones/,
  Personas: /^Personas/,
};

export const section = (name: string): HTMLElement => {
  if (!screen.queryByRole('region', { name })) fireEvent.click(screen.getByRole('tab', { name: TAB_OF[name] }));
  return screen.getByRole('region', { name });
};

/** The grid «Permisos sobre los datos» as sentences: «Pedidos · ver, eliminar», only what is allowed. */
export function gridLines(root: HTMLElement): string[] {
  const table = within(root).queryByRole('table', { name: 'Permisos sobre los datos' });
  if (!table) return [];
  const [head, ...rows] = within(table).getAllByRole('row');
  const names = within(head).getAllByRole('columnheader').slice(1).map((h) => (h.textContent ?? '').toLowerCase());
  return rows.flatMap((row) => {
    const allowed = within(row)
      .getAllByRole('cell')
      .flatMap((cell, i) => (cell.textContent === 'Sí' ? [names[i]] : []));
    return allowed.length > 0 ? [`${within(row).getByRole('rowheader').textContent} · ${allowed.join(', ')}`] : [];
  });
}

/** What the group can do, and what its exceptions take away. */
export const resultItems = (): string[] => {
  const root = section('Qué puede hacer');
  return [...gridLines(root), ...within(root).queryAllByRole('listitem').map((li) => li.textContent ?? '')];
};
